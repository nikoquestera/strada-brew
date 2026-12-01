-- CEO dashboard · step 1d · anomaly rules + review queue
-- `abnormal_transactions` (finance, used daily) is NOT migrated or altered. It will be
-- unioned into the queue by a view in step 4, so there is still only one queue to read.

CREATE TABLE IF NOT EXISTS anomaly_rules (
  rule_code    text PRIMARY KEY,
  description  text NOT NULL,
  severity     text NOT NULL CHECK (severity IN ('high','med','low')),
  params       jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_enabled   boolean NOT NULL DEFAULT true,
  updated_by   text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

INSERT INTO anomaly_rules (rule_code, description, severity, params) VALUES
  ('V1','Void/cancel setelah pembayaran atau setelah bill dicetak','high','{}'),
  ('V2','Void % kasir > rata-rata outlet 28 hari + 2σ (min 3 void)','high','{"window_days":28,"sigma":2,"min_voids":3}'),
  ('V3','Void tanpa alasan / alasan generik > 3× per kasir per hari','med','{"max_per_day":3,"generic_reasons":["salah input"]}'),
  ('V4','Item sama di-void lalu di-input ulang ≤10 menit dengan harga lebih rendah/diskon','high','{"window_min":10}'),
  ('D1','Diskon bill > batas kebijakan atau kode diskon tidak diizinkan','high','{"cap_pct":20,"allowed_codes":[]}'),
  ('D2','Item open-price manual','med','{}'),
  ('R1','Refund atau bill negatif','high','{}'),
  ('B1','Bill buka→tutup > 3× median outlet, atau ditutup setelah jam tutup','low','{"multiplier":3}'),
  ('B2','Porsi cash kasir > rata-rata outlet + 2σ','med','{"sigma":2}'),
  ('S1','Net sales < 75% rata-rata hari yang sama 4 minggu (cek setelah 15:00 & saat tutup)','med','{"threshold_pct":75,"check_after":"15:00"}'),
  ('S2','0 bill selama 90 menit pada jam buka','high','{"gap_min":90}'),
  ('M1','Qty 7 hari item top-20 turun > 30% vs 4 minggu sebelumnya','med','{"top_n":20,"drop_pct":30}'),
  ('F1','Selisih net POS vs revenue Accurate > 0.5% (T+3)','med','{"variance_pct":0.5,"lag_days":3}'),
  ('Q1','Review Google ≤ 3★ atau tema keamanan/kebersihan/perilaku staf','high','{"max_rating":3}'),
  ('N1','Mention negatif atau reach di atas ambang','med','{"min_reach":10000}'),
  ('X1','Sync gagal, data basi > 2 jam saat jam buka, atau rekonsiliasi tidak cocok','high','{"stale_hours":2}')
ON CONFLICT (rule_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS review_queue (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  rule_code        text NOT NULL REFERENCES anomaly_rules(rule_code),
  severity         text NOT NULL CHECK (severity IN ('high','med','low')),
  store_code       text,
  business_date    date,
  subject_type     text NOT NULL CHECK (subject_type IN ('bill','cashier','store','item','review','mention','sync')),
  subject_id       text NOT NULL,
  title            text NOT NULL,
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_url     text,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved','dismissed')),
  assignee         text,
  due_date         date,
  resolution_note  text,
  resolved_by      text,
  resolved_at      timestamptz
);
-- Dedupe key from spec §5. NULLS NOT DISTINCT so store-less / date-less items also dedupe (PG15+).
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_queue_subject
  ON review_queue (rule_code, subject_type, subject_id, business_date) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS idx_review_queue_open ON review_queue (status, severity, created_at DESC);

ALTER TABLE anomaly_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_queue  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ceo_read  ON anomaly_rules; CREATE POLICY ceo_read  ON anomaly_rules FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_write ON anomaly_rules; CREATE POLICY ceo_write ON anomaly_rules FOR UPDATE USING (public.is_ceo_viewer()) WITH CHECK (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read  ON review_queue;  CREATE POLICY ceo_read  ON review_queue  FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_write ON review_queue;  CREATE POLICY ceo_write ON review_queue  FOR UPDATE USING (public.is_ceo_viewer()) WITH CHECK (public.is_ceo_viewer());
