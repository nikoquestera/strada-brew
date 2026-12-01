-- CEO dashboard · step 1c · sync run log (one row per job run per store)

CREATE TABLE IF NOT EXISTS sync_runs (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source           text NOT NULL CHECK (source IN ('quinos','solis','accurate','reviews','mentions','anomalies')),
  store_code       text,                 -- null = all stores / not store-scoped
  mode             text NOT NULL DEFAULT 'incremental' CHECK (mode IN ('incremental','backfill','manual')),
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  status           text NOT NULL DEFAULT 'running' CHECK (status IN ('running','ok','error','mismatch')),
  date_from        date,
  date_to          date,
  max_source_date  date,                 -- next incremental run starts from here minus 2 days
  rows_upserted    integer NOT NULL DEFAULT 0,
  source_total     numeric(16,2),        -- report's own grand total (reconciliation)
  parsed_total     numeric(16,2),        -- sum of parsed rows
  error            text
);
CREATE INDEX IF NOT EXISTS idx_sync_runs_source_store ON sync_runs (source, store_code, started_at DESC);

ALTER TABLE sync_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ceo_read ON sync_runs;
CREATE POLICY ceo_read ON sync_runs FOR SELECT USING (public.is_ceo_viewer());
