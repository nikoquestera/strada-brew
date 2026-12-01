-- CEO dashboard · customer complaints (reviews, mentions) become tasks automatically. Additive only.
ALTER TABLE ceo_tasks DROP CONSTRAINT IF EXISTS ceo_tasks_source_check;
ALTER TABLE ceo_tasks ADD CONSTRAINT ceo_tasks_source_check CHECK (source IN ('manual','review_queue','assistant','review','mention'));
-- One task per source item (sync re-runs never duplicate).
-- Full (not partial) index so ON CONFLICT works; NULL source_id rows (manual tasks) stay distinct.
DROP INDEX IF EXISTS uq_ceo_tasks_source;
CREATE UNIQUE INDEX uq_ceo_tasks_source ON ceo_tasks (source, source_id);
