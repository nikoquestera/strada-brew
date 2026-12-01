-- CEO dashboard · step 7 · Menu & Produk.
-- Quinos sends no menu category, so groups come from the item-code prefix (Quinos) or the Solis category.
-- Mapping is a table so Niko / Ops can correct it without a deploy. Additive only.

CREATE TABLE IF NOT EXISTS ceo_menu_groups (
  pos        text NOT NULL CHECK (pos IN ('quinos','solis')),
  match_key  text NOT NULL,            -- quinos: item_code prefix (letters before first digit); solis: category name
  menu_group text NOT NULL CHECK (menu_group IN ('Minuman','Makanan','Kue','Retail','Paket','Add-on','Kemasan','Staff','Lainnya')),
  PRIMARY KEY (pos, match_key)
);
ALTER TABLE ceo_menu_groups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ceo_read ON ceo_menu_groups;
CREATE POLICY ceo_read ON ceo_menu_groups FOR SELECT USING (public.is_ceo_viewer());

INSERT INTO ceo_menu_groups (pos, match_key, menu_group) VALUES
  ('quinos','EB','Minuman'),('quinos','TC','Minuman'),('quinos','FL','Minuman'),('quinos','ST','Minuman'),
  ('quinos','CM','Minuman'),('quinos','SB','Minuman'),('quinos','FB','Minuman'),('quinos','KB','Minuman'),
  ('quinos','COLDBREW','Minuman'),('quinos','CB','Minuman'),
  ('quinos','LB','Makanan'),('quinos','MC','Makanan'),('quinos','BF','Makanan'),('quinos','PA','Makanan'),
  ('quinos','WF','Makanan'),('quinos','NG','Makanan'),('quinos','SOP','Makanan'),('quinos','KEM','Makanan'),
  ('quinos','PASTA','Makanan'),
  ('quinos','CK','Kue'),('quinos','BNB','Kue'),('quinos','CHC','Kue'),('quinos','CJ','Kue'),('quinos','BS','Kue'),
  ('quinos','BEANS','Retail'),('quinos','Beans','Retail'),('quinos','MERCH','Retail'),
  ('quinos','BLD','Paket'),('quinos','PM','Paket'),('quinos','LD','Paket'),('quinos','Bundling','Paket'),('quinos','STEIN','Paket'),
  ('quinos','OF','Add-on'),('quinos','MOD','Add-on'),('quinos','MD','Add-on'),('quinos','add','Add-on'),('quinos','SWAO','Add-on'),
  ('quinos','OT','Kemasan'),('quinos','TA','Kemasan'),
  ('quinos','MS','Staff'),
  ('solis','Drinks','Minuman'),('solis','Food','Makanan'),('solis','Breakfast','Makanan'),
  ('solis','Coffee Beans','Retail'),('solis','Coffee Tools','Retail'),('solis','Merchandise','Retail'),
  ('solis','Menu Karyawan','Staff'),('solis','EVENT','Paket'),('solis','Strada Collaboration','Minuman'),('solis','Others','Lainnya')
ON CONFLICT (pos, match_key) DO NOTHING;

CREATE OR REPLACE FUNCTION ceo_menu_group(p_pos text, p_code text, p_cat text)
RETURNS text LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT COALESCE(
    (SELECT g.menu_group FROM ceo_menu_groups g
      WHERE g.pos = p_pos AND g.match_key = CASE WHEN p_pos = 'solis' THEN p_cat ELSE regexp_replace(COALESCE(p_code,''), '[0-9].*$', '') END),
    'Lainnya')
$$;

-- Per item for a period, plus the previous period of equal length (movers) and last sale (dormant items).
CREATE OR REPLACE FUNCTION ceo_menu_items(p_from date, p_to date, p_stores text[])
RETURNS TABLE (item_key text, item_name text, menu_group text, stores int,
               qty numeric, net numeric, prev_qty numeric, prev_net numeric, last_sold date)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH len AS (SELECT (p_to - p_from + 1) AS d),
  base AS (
    SELECT m.pos, m.store_code, m.business_date, m.item_code, m.item_name, m.qty, m.net,
           ceo_menu_group(m.pos, m.item_code, m.category) AS grp,
           -- one key across stores of the same POS: Quinos item_code is shared across outlets
           m.pos || ':' || m.item_code AS k
    FROM pos_menu_daily m
    WHERE m.store_code = ANY (p_stores)
      AND m.business_date BETWEEN p_from - (SELECT d FROM len) - 90 AND p_to
  )
  SELECT k, (array_agg(item_name ORDER BY business_date DESC))[1], (array_agg(grp))[1],
         count(DISTINCT store_code) FILTER (WHERE business_date BETWEEN p_from AND p_to)::int,
         COALESCE(sum(qty) FILTER (WHERE business_date BETWEEN p_from AND p_to), 0),
         COALESCE(sum(net) FILTER (WHERE business_date BETWEEN p_from AND p_to), 0),
         COALESCE(sum(qty) FILTER (WHERE business_date BETWEEN p_from - (SELECT d FROM len) AND p_from - 1), 0),
         COALESCE(sum(net) FILTER (WHERE business_date BETWEEN p_from - (SELECT d FROM len) AND p_from - 1), 0),
         max(business_date) FILTER (WHERE qty > 0 AND business_date <= p_to)
  FROM base GROUP BY k
$$;

-- Attach rate: of bills containing a drink, the share that also has food / cake.
CREATE OR REPLACE FUNCTION ceo_attach(p_from date, p_to date, p_stores text[])
RETURNS TABLE (store_code text, drink_bills bigint, with_food bigint, with_cake bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH g AS (
    SELECT b.store_code, b.bill_id,
           bool_or(ceo_menu_group(l.pos, l.item_code, l.category) = 'Minuman') AS d,
           bool_or(ceo_menu_group(l.pos, l.item_code, l.category) = 'Makanan') AS f,
           bool_or(ceo_menu_group(l.pos, l.item_code, l.category) = 'Kue')     AS c
    FROM pos_bills b
    JOIN pos_bill_lines l ON l.pos = b.pos AND l.store_code = b.store_code AND l.bill_id = b.bill_id
    WHERE b.store_code = ANY (p_stores) AND b.business_date BETWEEN p_from AND p_to
      AND NOT l.is_void AND COALESCE(l.qty, 0) > 0
    GROUP BY 1, 2
  )
  SELECT store_code, count(*) FILTER (WHERE d), count(*) FILTER (WHERE d AND f), count(*) FILTER (WHERE d AND c)
  FROM g GROUP BY 1
$$;

GRANT EXECUTE ON FUNCTION ceo_menu_group(text, text, text), ceo_menu_items(date, date, text[]) TO authenticated;

-- ── Performance (API statement timeout is 8 s) ────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_pos_menu_daily_store_date ON pos_menu_daily (store_code, business_date);

-- Item query: resolve the group with a join instead of a per-row function call.
CREATE OR REPLACE FUNCTION ceo_menu_items(p_from date, p_to date, p_stores text[])
RETURNS TABLE (item_key text, item_name text, menu_group text, stores int,
               qty numeric, net numeric, prev_qty numeric, prev_net numeric, last_sold date)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH len AS (SELECT (p_to - p_from + 1) AS d),
  agg AS (
    SELECT m.pos, m.item_code, m.category,
      max(m.item_name) AS item_name,
      count(DISTINCT m.store_code) FILTER (WHERE m.business_date >= p_from)::int AS stores,
      COALESCE(sum(m.qty) FILTER (WHERE m.business_date >= p_from), 0) AS qty,
      COALESCE(sum(m.net) FILTER (WHERE m.business_date >= p_from), 0) AS net,
      COALESCE(sum(m.qty) FILTER (WHERE m.business_date BETWEEN p_from - (SELECT d FROM len) AND p_from - 1), 0) AS prev_qty,
      COALESCE(sum(m.net) FILTER (WHERE m.business_date BETWEEN p_from - (SELECT d FROM len) AND p_from - 1), 0) AS prev_net,
      max(m.business_date) FILTER (WHERE m.qty > 0) AS last_sold
    FROM pos_menu_daily m
    WHERE m.store_code = ANY (p_stores)
      AND m.business_date BETWEEN p_from - GREATEST((SELECT d FROM len), 90) AND p_to
    GROUP BY 1, 2, 3
  )
  SELECT a.pos || ':' || a.item_code, max(a.item_name), COALESCE(max(g.menu_group), 'Lainnya'),
         max(a.stores), sum(a.qty), sum(a.net), sum(a.prev_qty), sum(a.prev_net), max(a.last_sold)
  FROM agg a
  LEFT JOIN ceo_menu_groups g ON g.pos = a.pos
   AND g.match_key = CASE WHEN a.pos = 'solis' THEN a.category ELSE regexp_replace(COALESCE(a.item_code, ''), '[0-9].*$', '') END
  GROUP BY a.pos, a.item_code
$$;

-- Attach rate: pre-computed per store-day (rebuilt by the sync, like ceo_store_day).
CREATE TABLE IF NOT EXISTS ceo_attach_day (
  store_code text NOT NULL, business_date date NOT NULL,
  drink_bills int NOT NULL, with_food int NOT NULL, with_cake int NOT NULL,
  PRIMARY KEY (store_code, business_date)
);
ALTER TABLE ceo_attach_day ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ceo_read ON ceo_attach_day;
CREATE POLICY ceo_read ON ceo_attach_day FOR SELECT USING (public.is_ceo_viewer());

CREATE OR REPLACE FUNCTION ceo_rebuild_attach(p_from date, p_to date)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n int;
BEGIN
  DELETE FROM ceo_attach_day WHERE business_date BETWEEN p_from AND p_to;
  INSERT INTO ceo_attach_day
  SELECT store_code, business_date, count(*) FILTER (WHERE d), count(*) FILTER (WHERE d AND f), count(*) FILTER (WHERE d AND c)
  FROM (
    SELECT b.store_code, b.business_date, b.bill_id,
      bool_or(g.menu_group = 'Minuman') AS d, bool_or(g.menu_group = 'Makanan') AS f, bool_or(g.menu_group = 'Kue') AS c
    FROM pos_bills b
    JOIN pos_bill_lines l ON l.pos = b.pos AND l.store_code = b.store_code AND l.bill_id = b.bill_id
    LEFT JOIN ceo_menu_groups g ON g.pos = l.pos
     AND g.match_key = CASE WHEN l.pos = 'solis' THEN l.category ELSE regexp_replace(COALESCE(l.item_code, ''), '[0-9].*$', '') END
    WHERE b.business_date BETWEEN p_from AND p_to AND NOT l.is_void AND COALESCE(l.qty, 0) > 0
    GROUP BY 1, 2, 3
  ) x GROUP BY 1, 2;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION ceo_rebuild_attach(date, date) FROM PUBLIC, anon, authenticated;

DROP FUNCTION IF EXISTS ceo_attach(date, date, text[]);
