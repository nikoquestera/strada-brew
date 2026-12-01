-- CEO dashboard · step 5a · read-only aggregate functions for pages (PostgREST caps responses at 1,000 rows).
-- SECURITY INVOKER (default): the caller's RLS applies, so only ceo/admin see data.

-- Sales value by store × hour (WIB) for a date range — daypart heatmap.
-- value = bill_value (Quinos net; Solis paid incl. tax) → the page shows each hour as % of the store's total.
CREATE OR REPLACE FUNCTION public.ceo_hourly(p_from date, p_to date)
RETURNS TABLE (store_code text, hr integer, value numeric, bills bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT f.store_code, extract(hour FROM f.close_local)::int, sum(f.bill_value), count(*)
  FROM ceo_bill_facts f
  JOIN stores s ON s.code = f.store_code AND s.include_in_ceo
  WHERE f.business_date BETWEEN p_from AND p_to AND NOT f.is_void AND f.close_local IS NOT NULL
  GROUP BY 1, 2;
$$;

-- Pace: value so far on p_date up to p_cutoff (WIB time) vs the average of the same weekday in the prior 4 weeks
-- up to the same time. Weeks with no data are excluded from the average (weeks_used tells how many counted).
CREATE OR REPLACE FUNCTION public.ceo_pace(p_date date, p_cutoff time)
RETURNS TABLE (store_code text, today_value numeric, today_bills bigint, avg_value numeric, weeks_used integer)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH f AS (
    SELECT f.store_code, f.business_date, f.bill_value
    FROM ceo_bill_facts f
    JOIN stores s ON s.code = f.store_code AND s.include_in_ceo
    WHERE f.business_date IN (p_date, p_date - 7, p_date - 14, p_date - 21, p_date - 28)
      AND NOT f.is_void
      AND f.close_local < f.business_date + p_cutoff
  ),
  hist AS (
    SELECT store_code, business_date, sum(bill_value) AS v FROM f WHERE business_date < p_date GROUP BY 1, 2
  )
  SELECT s.code,
    (SELECT sum(bill_value) FROM f WHERE f.store_code = s.code AND f.business_date = p_date),
    (SELECT count(*) FROM f WHERE f.store_code = s.code AND f.business_date = p_date),
    (SELECT avg(v) FROM hist h WHERE h.store_code = s.code),
    (SELECT count(*)::int FROM hist h WHERE h.store_code = s.code)
  FROM stores s WHERE s.include_in_ceo;
$$;
