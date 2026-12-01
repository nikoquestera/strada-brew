-- CEO dashboard · step 9 · Google reviews + news mentions. Additive only.

-- Google place_id per store (spec §3.4). stores.gbp_location_id holds the Places place_id (no GBP API is used).
UPDATE stores SET gbp_location_id = v.pid FROM (VALUES
  ('BSD','ChIJRy9ZrUT7aS4RBVJPDoFNvp0'), ('LA.PIAZZA','ChIJ_f40yMP1aS4R24WIYW9gax4'), ('SCBD','ChIJgz2MavzxaS4RlOT8xQms--M'),
  ('SMB','ChIJOUIprmaNaS4RllUfdJQSJMI'), ('MKG','ChIJIWMBNgD1aS4Ro3K66TqRWvI'), ('KEM.TOWER','ChIJgZdfkrn1aS4Re2QVcYVpU2A'),
  ('SEMARANG','ChIJTf-ot2-LcC4RpTYELlxYvLo')
) AS v(code, pid)
WHERE stores.code = v.code AND stores.gbp_location_id IS NULL;

CREATE TABLE IF NOT EXISTS reviews (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_code   text NOT NULL REFERENCES stores(code) ON UPDATE CASCADE,
  source       text NOT NULL,                 -- google_places | outscraper | serpapi
  source_review_id text,                      -- provider id when it has one
  dedupe_hash  text NOT NULL UNIQUE,          -- sha256(store|author|time|text)
  author       text,
  rating       smallint CHECK (rating BETWEEN 1 AND 5),
  text         text,
  language     text,
  created_at   timestamptz NOT NULL,
  replied      boolean NOT NULL DEFAULT false,
  reply_text   text,
  reply_draft  text,                          -- Claude-drafted reply for Evani to edit
  sentiment    numeric(3,2),                  -- -1..1
  themes       text[],
  severity     text CHECK (severity IN ('high','med','low')),
  classified_at timestamptz,
  raw          jsonb,
  fetched_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reviews_store_created ON reviews (store_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reviews_unclassified ON reviews (classified_at) WHERE classified_at IS NULL;

CREATE TABLE IF NOT EXISTS review_snapshots (
  store_code    text NOT NULL REFERENCES stores(code) ON UPDATE CASCADE,
  snapshot_date date NOT NULL,
  rating        numeric(2,1),
  ratings_total int,
  PRIMARY KEY (store_code, snapshot_date)
);

CREATE TABLE IF NOT EXISTS mentions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source        text NOT NULL,                -- google_news | gdelt | instagram
  url           text NOT NULL,
  url_hash      text NOT NULL UNIQUE,
  title         text,
  snippet       text,
  publisher     text,
  published_at  timestamptz,
  sentiment     numeric(3,2),
  relevant      boolean,                      -- Claude: actually about Strada Coffee?
  reach_estimate int,
  store_code    text REFERENCES stores(code) ON UPDATE CASCADE,
  needs_response boolean NOT NULL DEFAULT false,
  summary       text,
  classified_at timestamptz,
  fetched_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mentions_published ON mentions (published_at DESC);

ALTER TABLE reviews          ENABLE ROW LEVEL SECURITY;
ALTER TABLE review_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE mentions         ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ceo_read ON reviews;          CREATE POLICY ceo_read ON reviews          FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read ON review_snapshots; CREATE POLICY ceo_read ON review_snapshots FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_read ON mentions;         CREATE POLICY ceo_read ON mentions         FOR SELECT USING (public.is_ceo_viewer());
-- Evani marks a review as replied / edits the draft from the page.
DROP POLICY IF EXISTS ceo_update ON reviews;        CREATE POLICY ceo_update ON reviews        FOR UPDATE USING (public.is_ceo_viewer()) WITH CHECK (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_update ON mentions;       CREATE POLICY ceo_update ON mentions       FOR UPDATE USING (public.is_ceo_viewer()) WITH CHECK (public.is_ceo_viewer());

INSERT INTO anomaly_rules (rule_code, description, severity, params)
VALUES ('RV1', 'Review Google ≤3★ atau menyebut kebersihan / keamanan pangan / perilaku staf', 'high', '{"max_rating": 3}'),
       ('MN1', 'Mention berita/sosial negatif atau perlu tanggapan', 'med', '{}')
ON CONFLICT (rule_code) DO NOTHING;
