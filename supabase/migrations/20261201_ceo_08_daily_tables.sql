-- CEO dashboard · step 4c · daily summary tables (the "materialized" layer from spec §4)
-- Postgres materialized views can only be refreshed in full, which times out over the API once history is loaded.
-- Instead: two tables rebuilt per date range by ceo_rebuild_daily(from, to), called by each sync for the days it touched.
-- ceo_sales_daily / ceo_cashier_daily keep their columns but now read from these tables.

CREATE TABLE IF NOT EXISTS ceo_store_day (
  store_code    text NOT NULL,
  business_date date NOT NULL,
  net_sales     numeric(16,2),
  gross_sales   numeric(16,2),
  discount      numeric(16,2),
  bills         integer,
  pax           integer,
  void_count    integer NOT NULL DEFAULT 0,
  void_amount   numeric(16,2) NOT NULL DEFAULT 0,
  v_total       numeric(16,2),
  v_lt11        numeric(16,2),
  v_11_14       numeric(16,2),
  v_14_17       numeric(16,2),
  v_17          numeric(16,2),
  v_dine        numeric(16,2),
  v_take        numeric(16,2),
  last_bill_at  timestamptz,
  refreshed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_code, business_date)
);

CREATE TABLE IF NOT EXISTS ceo_cashier_day (
  store_code       text NOT NULL,
  business_date    date NOT NULL,
  cashier_code     text NOT NULL,
  bills            integer NOT NULL DEFAULT 0,
  net              numeric(16,2),
  bill_value       numeric(16,2),
  discount         numeric(16,2),
  discounted_bills integer,
  refunds          integer,
  cash_amount      numeric(16,2),
  paid_amount      numeric(16,2),
  avg_open_minutes numeric(10,1),
  voids            integer NOT NULL DEFAULT 0,
  void_amount      numeric(16,2) NOT NULL DEFAULT 0,
  voids_no_reason  integer NOT NULL DEFAULT 0,
  refreshed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_code, business_date, cashier_code)
);

ALTER TABLE ceo_store_day   ENABLE ROW LEVEL SECURITY;
ALTER TABLE ceo_cashier_day ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ceo_read ON ceo_store_day;   CREATE POLICY ceo_read ON ceo_store_day   FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read ON ceo_cashier_day; CREATE POLICY ceo_read ON ceo_cashier_day FOR SELECT USING (public.is_ceo_viewer());

CREATE OR REPLACE FUNCTION public.ceo_rebuild_daily(p_from date, p_to date)
RETURNS TABLE (store_days integer, cashier_days integer)
LANGUAGE plpgsql
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE a integer; b integer;
BEGIN
  DELETE FROM ceo_store_day   WHERE business_date BETWEEN p_from AND p_to;
  DELETE FROM ceo_cashier_day WHERE business_date BETWEEN p_from AND p_to;

  INSERT INTO ceo_store_day (store_code, business_date, net_sales, gross_sales, discount, bills, pax, void_count, void_amount,
                             v_total, v_lt11, v_11_14, v_14_17, v_17, v_dine, v_take, last_bill_at)
  WITH f AS (SELECT * FROM ceo_bill_facts WHERE business_date BETWEEN p_from AND p_to),
  bb AS (
    SELECT store_code, business_date,
      count(*) FILTER (WHERE NOT is_void) AS bills, sum(pax) FILTER (WHERE NOT is_void) AS pax,
      sum(net) FILTER (WHERE NOT is_void) AS net, sum(gross) FILTER (WHERE NOT is_void) AS gross,
      sum(discount) FILTER (WHERE NOT is_void) AS discount,
      sum(bill_value) FILTER (WHERE NOT is_void) AS v_total,
      sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) < 11)             AS v_lt11,
      sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) BETWEEN 11 AND 13) AS v_11_14,
      sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) BETWEEN 14 AND 16) AS v_14_17,
      sum(bill_value) FILTER (WHERE NOT is_void AND extract(hour FROM close_local) >= 17)             AS v_17,
      sum(bill_value) FILTER (WHERE NOT is_void AND sales_type ILIKE '%dine%')                        AS v_dine,
      sum(bill_value) FILTER (WHERE NOT is_void AND sales_type ILIKE '%take%')                        AS v_take,
      max(close_at) AS last_bill_at
    FROM f GROUP BY 1, 2),
  mm AS (SELECT store_code, business_date, sum(net) AS net, sum(gross) AS gross, sum(discount) AS discount
         FROM pos_menu_daily WHERE business_date BETWEEN p_from AND p_to GROUP BY 1, 2),
  vv AS (SELECT store_code, business_date, count(*) AS n, sum(amount) AS amt
         FROM pos_voids WHERE business_date BETWEEN p_from AND p_to GROUP BY 1, 2),
  k AS (SELECT store_code, business_date FROM bb UNION SELECT store_code, business_date FROM mm)
  SELECT k.store_code, k.business_date,
    CASE WHEN s.pos = 'solis' THEN mm.net      ELSE bb.net      END,
    CASE WHEN s.pos = 'solis' THEN mm.gross    ELSE bb.gross    END,
    CASE WHEN s.pos = 'solis' THEN mm.discount ELSE bb.discount END,
    bb.bills, bb.pax, COALESCE(vv.n, 0), COALESCE(vv.amt, 0),
    bb.v_total, bb.v_lt11, bb.v_11_14, bb.v_14_17, bb.v_17, bb.v_dine, bb.v_take, bb.last_bill_at
  FROM k
  JOIN stores s ON s.code = k.store_code
  LEFT JOIN bb ON bb.store_code = k.store_code AND bb.business_date = k.business_date
  LEFT JOIN mm ON mm.store_code = k.store_code AND mm.business_date = k.business_date
  LEFT JOIN vv ON vv.store_code = k.store_code AND vv.business_date = k.business_date;
  GET DIAGNOSTICS a = ROW_COUNT;

  INSERT INTO ceo_cashier_day (store_code, business_date, cashier_code, bills, net, bill_value, discount, discounted_bills, refunds,
                               cash_amount, paid_amount, avg_open_minutes, voids, void_amount, voids_no_reason)
  SELECT store_code, business_date, cashier_code,
    sum(bills), sum(net), sum(bill_value), sum(discount), sum(discounted_bills), sum(refunds),
    sum(cash_amount), sum(paid_amount), round(max(avg_open_minutes)::numeric, 1),
    sum(voids), sum(void_amount), sum(voids_no_reason)
  FROM (
    SELECT store_code, business_date, COALESCE(cashier_code, '(unknown)') AS cashier_code,
      count(*) FILTER (WHERE NOT is_void) AS bills,
      sum(net) FILTER (WHERE NOT is_void) AS net,
      sum(bill_value) FILTER (WHERE NOT is_void) AS bill_value,
      sum(discount) FILTER (WHERE NOT is_void) AS discount,
      count(*) FILTER (WHERE NOT is_void AND COALESCE(discount, 0) > 0) AS discounted_bills,
      count(*) FILTER (WHERE NOT is_void AND bill_value < 0) AS refunds,
      sum(cash_amount) FILTER (WHERE NOT is_void) AS cash_amount,
      sum(paid_amount) FILTER (WHERE NOT is_void) AS paid_amount,
      avg(extract(epoch FROM close_at - open_at) / 60) FILTER (WHERE NOT is_void AND open_at IS NOT NULL) AS avg_open_minutes,
      0 AS voids, 0::numeric AS void_amount, 0 AS voids_no_reason
    FROM ceo_bill_facts WHERE business_date BETWEEN p_from AND p_to GROUP BY 1, 2, 3
    UNION ALL
    SELECT store_code, business_date, COALESCE(cashier_code, '(unknown)'),
      0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
      count(*), sum(amount), count(*) FILTER (WHERE reason IS NULL OR btrim(reason) = '')
    FROM pos_voids WHERE business_date BETWEEN p_from AND p_to GROUP BY 1, 2, 3
  ) u
  GROUP BY 1, 2, 3;
  GET DIAGNOSTICS b = ROW_COUNT;

  store_days := a; cashier_days := b; RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.ceo_rebuild_daily(date, date) FROM PUBLIC, anon, authenticated;

-- Views now read the summary tables (same output columns as before).
DROP VIEW IF EXISTS ceo_sales_daily;
CREATE VIEW ceo_sales_daily WITH (security_invoker = true) AS
SELECT
  d.store_code, s.entity, s.pos, d.business_date,
  d.net_sales, d.gross_sales, d.discount,
  round(100 * d.discount / NULLIF(d.gross_sales, 0), 2)                         AS discount_pct,
  d.bills, d.pax,
  round(d.net_sales / NULLIF(d.bills, 0))                                       AS atv,
  round(d.net_sales / NULLIF(d.pax, 0))                                         AS apc,
  d.void_count, d.void_amount,
  round(100 * d.void_amount / NULLIF(d.net_sales + d.void_amount, 0), 2)        AS void_pct,
  round(d.net_sales * d.v_lt11  / NULLIF(d.v_total, 0))                         AS net_before_11,
  round(d.net_sales * d.v_11_14 / NULLIF(d.v_total, 0))                         AS net_11_14,
  round(d.net_sales * d.v_14_17 / NULLIF(d.v_total, 0))                         AS net_14_17,
  round(d.net_sales * d.v_17    / NULLIF(d.v_total, 0))                         AS net_17_close,
  round(100 * d.v_dine / NULLIF(d.v_total, 0), 1)                               AS dine_in_pct,
  round(100 * d.v_take / NULLIF(d.v_total, 0), 1)                               AS takeaway_pct,
  s.daily_target,
  round(100 * d.net_sales / NULLIF(s.daily_target, 0), 1)                       AS achievement_pct,
  round(sss.avg_net)                                                             AS sss4_avg_net,
  sss.n                                                                          AS sss4_days,
  round(100 * (d.net_sales / NULLIF(sss.avg_net, 0) - 1), 1)                    AS vs_sss4_pct,
  d.last_bill_at
FROM ceo_store_day d
JOIN stores s ON s.code = d.store_code AND s.include_in_ceo
LEFT JOIN LATERAL (
  SELECT avg(p.net_sales) AS avg_net, count(p.net_sales) AS n
  FROM ceo_store_day p
  WHERE p.store_code = d.store_code
    AND p.business_date IN (d.business_date - 7, d.business_date - 14, d.business_date - 21, d.business_date - 28)
) sss ON true;

DROP VIEW IF EXISTS ceo_cashier_daily;
CREATE VIEW ceo_cashier_daily WITH (security_invoker = true) AS
SELECT
  c.store_code, c.business_date, c.cashier_code,
  c.bills, c.net, c.bill_value, c.discount, c.discounted_bills, c.refunds,
  c.voids, c.void_amount, c.voids_no_reason,
  round(100.0 * c.voids / NULLIF(c.bills + c.voids, 0), 2)  AS void_pct,
  round(100 * c.cash_amount / NULLIF(c.paid_amount, 0), 2)  AS cash_pct,
  c.avg_open_minutes
FROM ceo_cashier_day c;
