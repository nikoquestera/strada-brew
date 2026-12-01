-- CEO dashboard · step 4a · unified views (read-only; nothing existing is altered)
-- All views use security_invoker so the base tables' RLS (ceo/admin only) applies to whoever queries them.

CREATE OR REPLACE FUNCTION public.ceo_rp(n numeric)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN n < 0 THEN '-' ELSE '' END || 'Rp ' || replace(to_char(abs(round(coalesce(n, 0))), 'FM999,999,999,990'), ',', '.');
$$;

-- One row per bill with derived fields. bill_value: Quinos = net sales; Solis = amount paid (incl. tax/service),
-- used only for shares (daypart, mix, cash %) because Solis has no per-bill net.
CREATE OR REPLACE VIEW ceo_bill_facts WITH (security_invoker = true) AS
SELECT
  b.pos, b.store_code, b.bill_id, b.business_date, b.cashier_code, b.is_void, b.void_reason,
  b.open_at, b.close_at, (b.close_at AT TIME ZONE 'Asia/Jakarta') AS close_local,
  b.net, b.gross, b.discount, b.pax, b.sales_type,
  CASE WHEN b.pos = 'solis' THEN (b.raw ->> 'paid_total')::numeric ELSE b.net END AS bill_value,
  COALESCE((SELECT sum((p ->> 'amount')::numeric) FROM jsonb_array_elements(b.payment_summary -> 'payments') p
            WHERE upper(p ->> 'code') = 'CASH'), 0) AS cash_amount,
  COALESCE((SELECT sum((p ->> 'amount')::numeric) FROM jsonb_array_elements(b.payment_summary -> 'payments') p), 0) AS paid_amount,
  COALESCE((SELECT array_agg(d ->> 'code') FROM jsonb_array_elements(b.payment_summary -> 'discounts') d), '{}') AS discount_codes
FROM pos_bills b;

CREATE OR REPLACE VIEW ceo_sales_daily WITH (security_invoker = true) AS
WITH b AS (
  SELECT store_code, business_date,
    count(*) FILTER (WHERE NOT is_void)                                   AS bills,
    sum(pax) FILTER (WHERE NOT is_void)                                   AS pax,
    sum(net) FILTER (WHERE NOT is_void)                                   AS bill_net,
    sum(gross) FILTER (WHERE NOT is_void)                                 AS bill_gross,
    sum(discount) FILTER (WHERE NOT is_void)                              AS bill_discount,
    sum(bill_value) FILTER (WHERE NOT is_void)                            AS v_total,
    sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) < 11)             AS v_lt11,
    sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) BETWEEN 11 AND 13) AS v_11_14,
    sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) BETWEEN 14 AND 16) AS v_14_17,
    sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) >= 17)             AS v_17,
    sum(bill_value) FILTER (WHERE NOT is_void AND sales_type ILIKE '%dine%')                        AS v_dine,
    sum(bill_value) FILTER (WHERE NOT is_void AND sales_type ILIKE '%take%')                        AS v_take,
    max(close_at)                                                                                    AS last_bill_at
  FROM ceo_bill_facts GROUP BY 1, 2
),
m AS (SELECT store_code, business_date, sum(net) AS net, sum(gross) AS gross, sum(discount) AS discount
      FROM pos_menu_daily GROUP BY 1, 2),
v AS (SELECT store_code, business_date, count(*) AS n, sum(amount) AS amt FROM pos_voids GROUP BY 1, 2),
k AS (SELECT store_code, business_date FROM b UNION SELECT store_code, business_date FROM m),
base AS (
  SELECT s.code AS store_code, s.entity, s.pos, k.business_date,
    CASE WHEN s.pos = 'solis' THEN m.net      ELSE b.bill_net      END AS net_sales,
    CASE WHEN s.pos = 'solis' THEN m.gross    ELSE b.bill_gross    END AS gross_sales,
    CASE WHEN s.pos = 'solis' THEN m.discount ELSE b.bill_discount END AS discount,
    b.bills, b.pax, COALESCE(v.n, 0) AS void_count, COALESCE(v.amt, 0) AS void_amount,
    b.v_total, b.v_lt11, b.v_11_14, b.v_14_17, b.v_17, b.v_dine, b.v_take, b.last_bill_at, s.daily_target
  FROM k
  JOIN stores s ON s.code = k.store_code AND s.include_in_ceo
  LEFT JOIN b ON b.store_code = k.store_code AND b.business_date = k.business_date
  LEFT JOIN m ON m.store_code = k.store_code AND m.business_date = k.business_date
  LEFT JOIN v ON v.store_code = k.store_code AND v.business_date = k.business_date
)
SELECT
  base.store_code, base.entity, base.pos, base.business_date,
  base.net_sales, base.gross_sales, base.discount,
  round(100 * base.discount / NULLIF(base.gross_sales, 0), 2)                       AS discount_pct,
  base.bills, base.pax,
  round(base.net_sales / NULLIF(base.bills, 0))                                     AS atv,
  round(base.net_sales / NULLIF(base.pax, 0))                                       AS apc,
  base.void_count, base.void_amount,
  round(100 * base.void_amount / NULLIF(base.net_sales + base.void_amount, 0), 2)   AS void_pct,
  -- dayparts: net sales allocated by each daypart's share of bill value (works for Solis too)
  round(base.net_sales * base.v_lt11  / NULLIF(base.v_total, 0))                    AS net_before_11,
  round(base.net_sales * base.v_11_14 / NULLIF(base.v_total, 0))                    AS net_11_14,
  round(base.net_sales * base.v_14_17 / NULLIF(base.v_total, 0))                    AS net_14_17,
  round(base.net_sales * base.v_17    / NULLIF(base.v_total, 0))                    AS net_17_close,
  round(100 * base.v_dine / NULLIF(base.v_total, 0), 1)                             AS dine_in_pct,
  round(100 * base.v_take / NULLIF(base.v_total, 0), 1)                             AS takeaway_pct,
  base.daily_target,
  round(100 * base.net_sales / NULLIF(base.daily_target, 0), 1)                     AS achievement_pct,
  round(sss.avg_net)                                                                 AS sss4_avg_net,
  sss.n                                                                              AS sss4_days,
  round(100 * (base.net_sales / NULLIF(sss.avg_net, 0) - 1), 1)                     AS vs_sss4_pct,
  base.last_bill_at
FROM base
LEFT JOIN LATERAL (
  SELECT avg(p.net_sales) AS avg_net, count(*) AS n
  FROM base p
  WHERE p.store_code = base.store_code
    AND p.business_date IN (base.business_date - 7, base.business_date - 14, base.business_date - 21, base.business_date - 28)
) sss ON true;

CREATE OR REPLACE VIEW ceo_cashier_daily WITH (security_invoker = true) AS
WITH b AS (
  SELECT store_code, business_date, COALESCE(cashier_code, '(unknown)') AS cashier_code,
    count(*) FILTER (WHERE NOT is_void)                                   AS bills,
    sum(net) FILTER (WHERE NOT is_void)                                   AS net,
    sum(bill_value) FILTER (WHERE NOT is_void)                            AS bill_value,
    sum(discount) FILTER (WHERE NOT is_void)                              AS discount,
    count(*) FILTER (WHERE NOT is_void AND COALESCE(discount, 0) > 0)     AS discounted_bills,
    count(*) FILTER (WHERE NOT is_void AND bill_value < 0)                AS refunds,
    sum(cash_amount) FILTER (WHERE NOT is_void)                           AS cash_amount,
    sum(paid_amount) FILTER (WHERE NOT is_void)                           AS paid_amount,
    avg(extract(epoch FROM close_at - open_at) / 60) FILTER (WHERE NOT is_void AND open_at IS NOT NULL) AS avg_open_minutes
  FROM ceo_bill_facts GROUP BY 1, 2, 3
),
v AS (
  SELECT store_code, business_date, COALESCE(cashier_code, '(unknown)') AS cashier_code,
    count(*) AS voids, sum(amount) AS void_amount,
    count(*) FILTER (WHERE reason IS NULL OR btrim(reason) = '') AS voids_no_reason
  FROM pos_voids GROUP BY 1, 2, 3
)
SELECT
  COALESCE(b.store_code, v.store_code)       AS store_code,
  COALESCE(b.business_date, v.business_date) AS business_date,
  COALESCE(b.cashier_code, v.cashier_code)   AS cashier_code,
  COALESCE(b.bills, 0) AS bills, b.net, b.bill_value, b.discount, b.discounted_bills, b.refunds,
  COALESCE(v.voids, 0) AS voids, COALESCE(v.void_amount, 0) AS void_amount, COALESCE(v.voids_no_reason, 0) AS voids_no_reason,
  round(100.0 * COALESCE(v.voids, 0) / NULLIF(COALESCE(b.bills, 0) + COALESCE(v.voids, 0), 0), 2) AS void_pct,
  round(100 * b.cash_amount / NULLIF(b.paid_amount, 0), 2)                                           AS cash_pct,
  round(b.avg_open_minutes::numeric, 1)                                                              AS avg_open_minutes
FROM b
FULL JOIN v ON v.store_code = b.store_code AND v.business_date = b.business_date AND v.cashier_code = b.cashier_code;

CREATE OR REPLACE VIEW ceo_menu_daily WITH (security_invoker = true) AS
SELECT m.*,
  round(100 * m.net / NULLIF(sum(m.net) OVER (PARTITION BY m.store_code, m.business_date, COALESCE(m.category, '')), 0), 2) AS share_of_category_pct
FROM pos_menu_daily m
JOIN stores s ON s.code = m.store_code AND s.include_in_ceo;

-- One queue to read: CEO review_queue + finance's abnormal_transactions (read-only union; finance table untouched).
CREATE OR REPLACE VIEW review_queue_all WITH (security_invoker = true) AS
SELECT
  'brew'::text AS origin, q.id::text AS id, q.created_at, q.rule_code, q.severity, q.store_code, q.business_date,
  q.subject_type, q.subject_id, q.title, q.detail, q.evidence_url, q.status, q.assignee, q.due_date,
  q.resolution_note, q.resolved_by, q.resolved_at
FROM review_queue q
UNION ALL
SELECT
  'finance'::text, a.id::text, a.created_at, 'FIN:' || a.report_type, 'med', a.store_name, a.transaction_date,
  'store', a.store_name || '|' || a.report_type, a.issue_description,
  jsonb_build_object('report_type', a.report_type), NULL,
  CASE upper(a.status) WHEN 'PENDING' THEN 'open' WHEN 'RESOLVED' THEN 'resolved' ELSE lower(a.status) END,
  NULL, NULL, a.resolution_notes, a.resolved_by, a.resolved_at
FROM abnormal_transactions a;
