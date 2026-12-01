-- CEO dashboard · step 4b · anomaly detection
-- ceo_detect_anomalies(from, to) evaluates the enabled rules in anomaly_rules over the date range and inserts
-- into review_queue with ON CONFLICT DO NOTHING (dedupe key: rule_code, subject_type, subject_id, business_date),
-- so re-runs never create duplicates. Thresholds come from anomaly_rules.params (editable in the UI).
--
-- Implemented: V1 V2 V3 D1 R1 B1 B2 S1 S2 M1 X1.
-- Not yet (data not available): V4 + D2 (need line-level void / open-price data), F1 (Accurate, step 6),
-- Q1 (reviews, step 9), N1 (mentions, step 9).

CREATE OR REPLACE FUNCTION public.ceo_detect_anomalies(p_from date, p_to date)
RETURNS TABLE (rule_code text, inserted integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  p jsonb;
  n integer;
  n2 integer;
  v_now_local timestamp := now() AT TIME ZONE 'Asia/Jakarta';
  v_today date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
BEGIN
  -- ── V1: void / cancel after payment ──────────────────────────────
  IF EXISTS (SELECT 1 FROM anomaly_rules r WHERE r.rule_code = 'V1' AND r.is_enabled) THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'V1', 'high', v.store_code, v.business_date, 'bill', v.pos || ':' || v.store_code || ':' || v.bill_id,
      'Void setelah pembayaran — bill ' || v.bill_id || ' (' || ceo_rp(v.amount) || ')',
      jsonb_build_object('cashier', v.cashier_code, 'reason', v.reason, 'amount', v.amount, 'item', v.item_name, 'voided_at', v.voided_at)
    FROM pos_voids v
    WHERE v.stage = 'after_payment' AND v.business_date BETWEEN p_from AND p_to
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'V1'; inserted := n; RETURN NEXT;
  END IF;

  -- ── V2: cashier void % > outlet 28-day mean + kσ (min voids) ─────
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'V2' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'V2', 'high', c.store_code, c.business_date, 'cashier', c.store_code || ':' || c.cashier_code,
      'Void % kasir ' || c.cashier_code || ' ' || c.void_pct || '% (normal outlet ' || round(h.mean, 1) || '%)',
      jsonb_build_object('voids', c.voids, 'bills', c.bills, 'void_pct', c.void_pct, 'outlet_mean', round(h.mean, 2), 'outlet_sd', round(h.sd, 2))
    FROM ceo_cashier_daily c
    CROSS JOIN LATERAL (
      SELECT avg(x.void_pct) AS mean, stddev_samp(x.void_pct) AS sd, count(*) AS days
      FROM ceo_cashier_daily x
      WHERE x.store_code = c.store_code
        AND x.business_date BETWEEN c.business_date - COALESCE((p ->> 'window_days')::int, 28) AND c.business_date - 1
    ) h
    WHERE c.business_date BETWEEN p_from AND p_to
      AND c.voids >= COALESCE((p ->> 'min_voids')::int, 3)
      AND h.days >= 7
      AND c.void_pct > h.mean + COALESCE((p ->> 'sigma')::numeric, 2) * COALESCE(h.sd, 0)
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'V2'; inserted := n; RETURN NEXT;
  END IF;

  -- ── V3: voids without reason / generic reason > N per cashier-day ─
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'V3' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'V3', 'med', v.store_code, v.business_date, 'cashier', v.store_code || ':' || COALESCE(v.cashier_code, '(unknown)'),
      count(*) || '× void tanpa alasan jelas — ' || COALESCE(v.cashier_code, '(unknown)'),
      jsonb_build_object('count', count(*), 'reasons', jsonb_agg(v.reason), 'bills', jsonb_agg(v.bill_id))
    FROM pos_voids v
    WHERE v.business_date BETWEEN p_from AND p_to
      AND (v.reason IS NULL OR btrim(v.reason) = ''
           OR lower(btrim(v.reason)) IN (SELECT lower(jsonb_array_elements_text(COALESCE(p -> 'generic_reasons', '[]')))))
    GROUP BY v.store_code, v.business_date, v.cashier_code
    HAVING count(*) > COALESCE((p ->> 'max_per_day')::int, 3)
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'V3'; inserted := n; RETURN NEXT;
  END IF;

  -- ── D1: discount above cap, or discount code not in allowed list ──
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'D1' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'D1', 'high', f.store_code, f.business_date, 'bill', f.pos || ':' || f.store_code || ':' || f.bill_id,
      'Diskon ' || round(100 * f.discount / f.gross) || '% — bill ' || f.bill_id || ' (' || ceo_rp(f.discount) || ')',
      jsonb_build_object('cashier', f.cashier_code, 'gross', f.gross, 'discount', f.discount, 'codes', f.discount_codes)
    FROM ceo_bill_facts f
    WHERE f.business_date BETWEEN p_from AND p_to AND NOT f.is_void AND f.gross > 0
      AND (
        (100 * f.discount / f.gross > COALESCE((p ->> 'cap_pct')::numeric, 20)
         -- exempt: every discount code on the bill matches an exempt pattern (e.g. %STAFF%)
         AND NOT (cardinality(f.discount_codes) > 0 AND NOT EXISTS (
           SELECT 1 FROM unnest(f.discount_codes) dc
           WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(p -> 'exempt_code_patterns', '[]')) pat
                             WHERE dc ILIKE pat))))
        OR (jsonb_array_length(COALESCE(p -> 'allowed_codes', '[]')) > 0
            AND EXISTS (SELECT 1 FROM unnest(f.discount_codes) dc
                        WHERE NOT (COALESCE(p -> 'allowed_codes', '[]') ? dc)))
      )
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'D1'; inserted := n; RETURN NEXT;
  END IF;

  -- ── R1: refund / negative bill ──────────────────────────────────
  IF EXISTS (SELECT 1 FROM anomaly_rules r WHERE r.rule_code = 'R1' AND r.is_enabled) THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'R1', 'high', f.store_code, f.business_date, 'bill', f.pos || ':' || f.store_code || ':' || f.bill_id,
      'Bill negatif / refund — bill ' || f.bill_id || ' (' || ceo_rp(f.bill_value) || ')',
      jsonb_build_object('cashier', f.cashier_code, 'value', f.bill_value)
    FROM ceo_bill_facts f
    WHERE f.business_date BETWEEN p_from AND p_to AND NOT f.is_void AND f.bill_value < 0
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'R1'; inserted := n; RETURN NEXT;
  END IF;

  -- ── B1: bill open too long (> k × outlet daily median) or closed after store close (+ grace) ──
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'B1' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'B1', 'low', x.store_code, x.business_date, 'bill', x.pos || ':' || x.store_code || ':' || x.bill_id,
      CASE WHEN x.after_close THEN 'Bill ditutup setelah jam tutup — ' ELSE 'Bill terbuka ' || round(x.minutes) || ' menit — ' END || x.bill_id,
      jsonb_build_object('cashier', x.cashier_code, 'minutes', round(x.minutes, 1), 'median_minutes', round(x.median_min, 1),
                         'closed_at', x.close_local, 'store_closes', x.close_time)
    FROM (
      SELECT f.*, extract(epoch FROM f.close_at - f.open_at) / 60 AS minutes,
        med.median_min,
        s.hours -> lower(to_char(f.business_date, 'dy')) -> 0 ->> 1 AS close_time,
        (s.hours -> lower(to_char(f.business_date, 'dy')) -> 0 ->> 1) IS NOT NULL
          AND f.close_local > f.business_date::timestamp
              + (s.hours -> lower(to_char(f.business_date, 'dy')) -> 0 ->> 1)::interval
              + make_interval(mins => COALESCE((p ->> 'grace_min')::int, 30)) AS after_close
      FROM ceo_bill_facts f JOIN stores s ON s.code = f.store_code
      LEFT JOIN (
        SELECT g.store_code, g.business_date,
          (percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM g.close_at - g.open_at) / 60))::numeric AS median_min
        FROM ceo_bill_facts g
        WHERE g.business_date BETWEEN p_from AND p_to AND NOT g.is_void AND g.open_at IS NOT NULL
        GROUP BY 1, 2
      ) med ON med.store_code = f.store_code AND med.business_date = f.business_date
      WHERE f.business_date BETWEEN p_from AND p_to AND NOT f.is_void
    ) x
    WHERE x.after_close
       OR (x.minutes IS NOT NULL AND x.median_min > 0 AND x.minutes > COALESCE((p ->> 'multiplier')::numeric, 3) * x.median_min
           AND x.minutes >= COALESCE((p ->> 'min_minutes')::numeric, 360))
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'B1'; inserted := n; RETURN NEXT;
  END IF;

  -- ── B2: cashier cash share > outlet 28-day mean + kσ (cashier-days with ≥ 10 bills) ──
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'B2' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'B2', 'med', c.store_code, c.business_date, 'cashier', c.store_code || ':' || c.cashier_code,
      'Porsi cash kasir ' || c.cashier_code || ' ' || c.cash_pct || '% (normal outlet ' || round(h.mean, 1) || '%)',
      jsonb_build_object('cash_pct', c.cash_pct, 'bills', c.bills, 'outlet_mean', round(h.mean, 2), 'outlet_sd', round(h.sd, 2))
    FROM ceo_cashier_daily c
    CROSS JOIN LATERAL (
      SELECT avg(x.cash_pct) AS mean, stddev_samp(x.cash_pct) AS sd, count(*) AS days
      FROM ceo_cashier_daily x
      WHERE x.store_code = c.store_code AND x.bills >= 10
        AND x.business_date BETWEEN c.business_date - 28 AND c.business_date - 1
    ) h
    WHERE c.business_date BETWEEN p_from AND p_to AND c.bills >= 10 AND h.days >= 7
      AND c.cash_pct > h.mean + COALESCE((p ->> 'sigma')::numeric, 2) * COALESCE(h.sd, 0)
      AND c.cash_pct >= h.mean + COALESCE((p ->> 'min_gap_pts')::numeric, 10)
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'B2'; inserted := n; RETURN NEXT;
  END IF;

  -- ── S1: closed day net < X% of same-weekday 4-week average ───────
  -- (intraday pace check for today needs same-hour history; added with the Hari Ini page)
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'S1' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'S1', 'med', d.store_code, d.business_date, 'store', d.store_code,
      'Penjualan ' || d.store_code || ' ' || ceo_rp(d.net_sales) || ' — ' || round(100 * d.net_sales / d.sss4_avg_net) || '% dari rata-rata 4 minggu',
      jsonb_build_object('net_sales', d.net_sales, 'sss4_avg_net', d.sss4_avg_net, 'sss4_days', d.sss4_days)
    FROM ceo_sales_daily d
    WHERE d.business_date BETWEEN p_from AND LEAST(p_to, v_today - 1)
      AND d.sss4_days >= 3 AND d.sss4_avg_net > 0
      AND d.net_sales < COALESCE((p ->> 'threshold_pct')::numeric, 75) / 100 * d.sss4_avg_net
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'S1' ; inserted := n; RETURN NEXT;
  END IF;

  -- ── S2: no bills for ≥ N minutes during opening hours (days with sales only) ──
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'S2' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'S2', 'high', g.store_code, g.business_date, 'store', g.store_code || ':' || to_char(g.gap_start, 'HH24:MI'),
      'Tidak ada transaksi ' || round(g.gap_min) || ' menit di ' || g.store_code || ' (' || to_char(g.gap_start, 'HH24:MI') || '–' || to_char(g.gap_end, 'HH24:MI') || ')',
      jsonb_build_object('gap_minutes', round(g.gap_min), 'from', g.gap_start, 'to', g.gap_end)
    FROM (
      SELECT t.store_code, t.business_date, t.ts AS gap_end,
        lag(t.ts) OVER w AS gap_start,
        extract(epoch FROM t.ts - lag(t.ts) OVER w) / 60 AS gap_min
      FROM (
        -- points: store open, every bill close inside opening hours, store close (or now, for today)
        SELECT h.store_code, h.business_date, h.open_ts AS ts FROM ceo_s2_hours h WHERE h.business_date BETWEEN p_from AND p_to
        UNION ALL
        SELECT h.store_code, h.business_date, f.close_local
        FROM ceo_s2_hours h JOIN ceo_bill_facts f ON f.store_code = h.store_code AND f.business_date = h.business_date
        WHERE h.business_date BETWEEN p_from AND p_to AND NOT f.is_void AND f.close_local BETWEEN h.open_ts AND h.close_ts
        UNION ALL
        SELECT h.store_code, h.business_date, GREATEST(h.open_ts, LEAST(h.close_ts, v_now_local)) FROM ceo_s2_hours h WHERE h.business_date BETWEEN p_from AND p_to
      ) t
      WINDOW w AS (PARTITION BY t.store_code, t.business_date ORDER BY t.ts)
    ) g
    WHERE g.business_date BETWEEN p_from AND p_to
      AND g.gap_min >= COALESCE((p ->> 'gap_min')::numeric, 90)
      AND EXISTS (SELECT 1 FROM pos_bills b WHERE b.store_code = g.store_code AND b.business_date = g.business_date AND NOT b.is_void)
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'S2'; inserted := n; RETURN NEXT;
  END IF;

  -- ── M1: top-N item, last 7 days qty down > X% vs prior 4-week weekly average (evaluated once, as of p_to) ──
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'M1' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'M1', 'med', z.store_code, date_trunc('week', p_to)::date, 'item', z.store_code || ':' || z.item_code,
      z.item_name || ' turun ' || round(100 * (1 - z.last7 / z.prior_weekly)) || '% (7 hari ' || round(z.last7) || ' vs rata-rata ' || round(z.prior_weekly) || '/minggu)',
      jsonb_build_object('last7_qty', z.last7, 'prior_weekly_qty', round(z.prior_weekly, 1), 'as_of', p_to)
    FROM (
      SELECT pr.store_code, pr.item_code, pr.item_name, pr.prior_weekly, COALESCE(l.last7, 0) AS last7,
        row_number() OVER (PARTITION BY pr.store_code ORDER BY pr.prior_weekly DESC) AS rnk
      FROM (
        SELECT m.store_code, m.item_code, max(m.item_name) AS item_name, sum(m.qty) / 4.0 AS prior_weekly
        FROM pos_menu_daily m
        WHERE m.business_date BETWEEN p_to - 34 AND p_to - 7
        GROUP BY 1, 2
        HAVING sum(m.net) > 0  -- skip Rp 0 modifier / remark lines (e.g. "Less Sweet", "TA")
      ) pr
      LEFT JOIN (
        SELECT m.store_code, m.item_code, sum(m.qty) AS last7
        FROM pos_menu_daily m WHERE m.business_date BETWEEN p_to - 6 AND p_to GROUP BY 1, 2
      ) l ON l.store_code = pr.store_code AND l.item_code = pr.item_code
      -- only stores that actually have data in the last 7 days (avoids firing on a sync gap)
      WHERE EXISTS (SELECT 1 FROM pos_menu_daily x WHERE x.store_code = pr.store_code AND x.business_date BETWEEN p_to - 6 AND p_to)
    ) z
    WHERE z.rnk <= COALESCE((p ->> 'top_n')::int, 20) AND z.prior_weekly > 0
      AND z.last7 < (1 - COALESCE((p ->> 'drop_pct')::numeric, 30) / 100) * z.prior_weekly
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; rule_code := 'M1'; inserted := n; RETURN NEXT;
  END IF;

  -- ── X1: sync error / reconciliation mismatch / stale source during opening hours ──
  SELECT r.params INTO p FROM anomaly_rules r WHERE r.rule_code = 'X1' AND r.is_enabled;
  IF FOUND THEN
    INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
    SELECT 'X1', 'high', s.store_code, (s.started_at AT TIME ZONE 'Asia/Jakarta')::date, 'sync', s.id::text,
      'Sync ' || s.source || COALESCE(' ' || s.store_code, '') || ' ' || s.status || COALESCE(': ' || left(s.error, 120), ''),
      jsonb_build_object('source', s.source, 'status', s.status, 'error', s.error, 'source_total', s.source_total, 'parsed_total', s.parsed_total,
                         'date_from', s.date_from, 'date_to', s.date_to)
    FROM sync_runs s
    WHERE s.status IN ('error', 'mismatch')
      AND (s.started_at AT TIME ZONE 'Asia/Jakarta')::date BETWEEN p_from AND p_to
    ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;

    -- stale: only evaluated when p_to is today and it is 08:00–22:00 WIB
    IF p_to >= v_today AND extract(hour FROM v_now_local) BETWEEN 8 AND 21 THEN
      INSERT INTO review_queue (rule_code, severity, store_code, business_date, subject_type, subject_id, title, detail)
      SELECT 'X1', 'high', NULL, v_today, 'sync', 'stale:' || src.source,
        'Data ' || src.source || ' basi — sync terakhir berhasil ' || COALESCE(to_char(src.last_ok AT TIME ZONE 'Asia/Jakarta', 'DD Mon HH24:MI'), 'belum pernah'),
        jsonb_build_object('source', src.source, 'last_ok', src.last_ok)
      FROM (
        SELECT x.source, (SELECT max(s.finished_at) FROM sync_runs s WHERE s.source = x.source AND s.status = 'ok') AS last_ok
        FROM (VALUES ('quinos'), ('solis')) AS x(source)
      ) src
      WHERE src.last_ok IS NULL OR src.last_ok < now() - make_interval(hours => COALESCE((p ->> 'stale_hours')::int, 2))
      ON CONFLICT (rule_code, subject_type, subject_id, business_date) DO NOTHING;
      GET DIAGNOSTICS n2 = ROW_COUNT;
      n := n + n2;
    END IF;
    rule_code := 'X1'; inserted := n; RETURN NEXT;
  END IF;
END;
$$;

-- Opening-hours window per store-day (first shift) for S2. Stores without hours are skipped.
CREATE OR REPLACE VIEW ceo_s2_hours WITH (security_invoker = true) AS
SELECT d.store_code, d.business_date,
  d.business_date::timestamp + (s.hours -> lower(to_char(d.business_date, 'dy')) -> 0 ->> 0)::interval AS open_ts,
  d.business_date::timestamp + (s.hours -> lower(to_char(d.business_date, 'dy')) -> 0 ->> 1)::interval AS close_ts
FROM (SELECT DISTINCT store_code, business_date FROM pos_bills) d
JOIN stores s ON s.code = d.store_code AND s.include_in_ceo
WHERE s.hours -> lower(to_char(d.business_date, 'dy')) -> 0 IS NOT NULL;

-- Only the service role (sync jobs) may run detection.
REVOKE ALL ON FUNCTION public.ceo_detect_anomalies(date, date) FROM PUBLIC, anon, authenticated;

-- Noise floors added after the first real run (Oct 2026: 21% of BSD bills are open ≥ 2 h — normal dine-in; B1 floor = 6 h ≈ top 1%; B2 flagged 1.5% vs 0%).
UPDATE anomaly_rules SET params = params || '{"min_minutes":360,"grace_min":30}'::jsonb, updated_at = now() WHERE rule_code = 'B1' AND NOT params ? 'min_minutes';
UPDATE anomaly_rules SET params = params || '{"min_gap_pts":10}'::jsonb, updated_at = now() WHERE rule_code = 'B2' AND NOT params ? 'min_gap_pts';

-- D1 policy (Niko, 2026-12-01): cap 20%; staff discounts are allowed above the cap.
UPDATE anomaly_rules SET params = params || '{"cap_pct":20,"exempt_code_patterns":["%STAFF%"]}'::jsonb, updated_at = now(), updated_by = 'niko' WHERE rule_code = 'D1';
