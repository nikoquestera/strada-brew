-- CEO dashboard · step 1e · task list (spec §6)

CREATE TABLE IF NOT EXISTS ceo_tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  detail       text,
  source       text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','review_queue','assistant')),
  source_id    text,
  store_code   text,
  owner        text,           -- brew_users.email or employees.employee_id
  due_date     date,
  priority     text NOT NULL DEFAULT 'med' CHECK (priority IN ('high','med','low')),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  done_at      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_ceo_tasks_owner_status ON ceo_tasks (owner, status);
CREATE INDEX IF NOT EXISTS idx_ceo_tasks_status_due   ON ceo_tasks (status, due_date);

ALTER TABLE ceo_tasks ENABLE ROW LEVEL SECURITY;
-- CEO/admin: full access. Task owners: read + update their own ("Tugas saya").
DROP POLICY IF EXISTS ceo_all     ON ceo_tasks; CREATE POLICY ceo_all ON ceo_tasks FOR ALL USING (public.is_ceo_viewer()) WITH CHECK (public.is_ceo_viewer());
DROP POLICY IF EXISTS owner_read  ON ceo_tasks; CREATE POLICY owner_read  ON ceo_tasks FOR SELECT USING (lower(owner) = lower(auth.jwt() ->> 'email'));
DROP POLICY IF EXISTS owner_write ON ceo_tasks; CREATE POLICY owner_write ON ceo_tasks FOR UPDATE USING (lower(owner) = lower(auth.jwt() ->> 'email')) WITH CHECK (lower(owner) = lower(auth.jwt() ->> 'email'));
