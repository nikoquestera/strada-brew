-- CEO dashboard · step 1b · raw POS tables (new tables only, nothing existing is touched)
-- Writes come from sync jobs using the service role (bypasses RLS). Reads: ceo/admin only.

CREATE TABLE IF NOT EXISTS pos_bills (
  pos             text NOT NULL CHECK (pos IN ('quinos','solis')),
  store_code      text NOT NULL REFERENCES stores(code) ON UPDATE CASCADE,
  bill_id         text NOT NULL,
  business_date   date NOT NULL,
  open_at         timestamptz,
  close_at        timestamptz,
  sales_type      text,          -- dine_in | takeaway | delivery | raw POS value
  table_name      text,
  pax             integer,
  cashier_code    text,
  gross           numeric(16,2),
  discount        numeric(16,2),
  service_charge  numeric(16,2),
  tax             numeric(16,2),
  rounding        numeric(16,2),
  net             numeric(16,2),
  payment_summary jsonb,         -- [{"code":"QRIS","amount":52000}, ...]
  is_void         boolean NOT NULL DEFAULT false,
  void_reason     text,
  customer_code   text,
  customer_name   text,
  shift           text,
  raw             jsonb,
  synced_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (pos, store_code, bill_id)
);
CREATE INDEX IF NOT EXISTS idx_pos_bills_store_date ON pos_bills (store_code, business_date);
CREATE INDEX IF NOT EXISTS idx_pos_bills_date       ON pos_bills (business_date);
CREATE INDEX IF NOT EXISTS idx_pos_bills_cashier    ON pos_bills (store_code, cashier_code, business_date);

CREATE TABLE IF NOT EXISTS pos_bill_lines (
  pos          text NOT NULL,
  store_code   text NOT NULL,
  bill_id      text NOT NULL,
  line_no      integer NOT NULL,
  item_code    text,
  item_name    text,
  category     text,
  qty          numeric(12,3),
  unit_price   numeric(16,2),
  discount     numeric(16,2),
  amount       numeric(16,2),
  is_void      boolean NOT NULL DEFAULT false,
  void_reason  text,
  remark       text,
  raw          jsonb,
  PRIMARY KEY (pos, store_code, bill_id, line_no),
  FOREIGN KEY (pos, store_code, bill_id) REFERENCES pos_bills (pos, store_code, bill_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pos_bill_lines_item ON pos_bill_lines (store_code, item_code);

CREATE TABLE IF NOT EXISTS pos_voids (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pos            text NOT NULL CHECK (pos IN ('quinos','solis')),
  store_code     text NOT NULL REFERENCES stores(code) ON UPDATE CASCADE,
  business_date  date NOT NULL,
  voided_at      timestamptz,
  cashier_code   text,
  approver_code  text,
  bill_id        text,
  item_code      text,
  item_name      text,
  qty            numeric(12,3),
  amount         numeric(16,2),
  reason         text,
  stage          text CHECK (stage IN ('before_print','after_print','after_payment')),
  source_key     text NOT NULL,  -- stable hash of the source row, for idempotent upserts
  raw            jsonb,
  UNIQUE (pos, store_code, source_key)
);
CREATE INDEX IF NOT EXISTS idx_pos_voids_store_date ON pos_voids (store_code, business_date);

CREATE TABLE IF NOT EXISTS pos_menu_daily (
  pos            text NOT NULL CHECK (pos IN ('quinos','solis')),
  store_code     text NOT NULL REFERENCES stores(code) ON UPDATE CASCADE,
  business_date  date NOT NULL,
  item_code      text NOT NULL,
  item_name      text,
  category       text,
  qty            numeric(12,3),
  gross          numeric(16,2),
  discount       numeric(16,2),
  net            numeric(16,2),
  PRIMARY KEY (pos, store_code, business_date, item_code)
);

ALTER TABLE pos_bills      ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_bill_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_voids      ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_menu_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ceo_read ON pos_bills;      CREATE POLICY ceo_read ON pos_bills      FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read ON pos_bill_lines; CREATE POLICY ceo_read ON pos_bill_lines FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read ON pos_voids;      CREATE POLICY ceo_read ON pos_voids      FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read ON pos_menu_daily; CREATE POLICY ceo_read ON pos_menu_daily FOR SELECT USING (public.is_ceo_viewer());
