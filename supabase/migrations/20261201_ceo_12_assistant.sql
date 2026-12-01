-- CEO dashboard · step 8 · Tanya Strada assistant log. Additive only.
CREATE TABLE IF NOT EXISTS assistant_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at  timestamptz NOT NULL DEFAULT now(),
  user_email  text,
  page        text,              -- page + filter context the question was asked from
  question    text NOT NULL,
  answer      text,
  tool_calls  jsonb,             -- [{name, input, rows, error}]
  model       text,
  input_tokens  int,
  output_tokens int,
  duration_ms int,
  error       text,
  rating      smallint,          -- quality review: 1 correct, 0 wrong (set by Niko/Evani)
  review_note text
);
CREATE INDEX IF NOT EXISTS idx_assistant_log_created ON assistant_log (created_at DESC);
ALTER TABLE assistant_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ceo_read ON assistant_log;
CREATE POLICY ceo_read ON assistant_log FOR SELECT USING (public.is_ceo_viewer());
DROP POLICY IF EXISTS ceo_insert ON assistant_log;
CREATE POLICY ceo_insert ON assistant_log FOR INSERT WITH CHECK (public.is_ceo_viewer());
