-- CEO dashboard · step 1a · extend `stores` (additive only)
--
-- PRODUCTION SAFETY: finance's Revenue Store page lists `stores WHERE is_active`.
-- This migration never changes `is_active` on an existing row. CEO views use
-- `include_in_ceo` instead, so SMS can leave the CEO dashboard without leaving finance.

-- Helper: is the current user allowed to read CEO data? Defined here because every later CEO migration uses it.
CREATE OR REPLACE FUNCTION public.is_ceo_viewer()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM brew_users
    WHERE lower(email) = lower(auth.jwt() ->> 'email')
      AND lower(role) IN ('ceo', 'admin')
  );
$$;

ALTER TABLE stores
  ADD COLUMN IF NOT EXISTS code            text,
  ADD COLUMN IF NOT EXISTS pos             text,
  ADD COLUMN IF NOT EXISTS entity          text,
  ADD COLUMN IF NOT EXISTS city            text,
  ADD COLUMN IF NOT EXISTS opened_on       date,
  ADD COLUMN IF NOT EXISTS seats           integer,
  ADD COLUMN IF NOT EXISTS gbp_location_id text,  -- holds the Google place_id (no GBP API, see spec §3.4)
  ADD COLUMN IF NOT EXISTS daily_target    numeric,
  ADD COLUMN IF NOT EXISTS monthly_target  numeric,
  ADD COLUMN IF NOT EXISTS hours           jsonb,  -- {"mon":[["07:00","20:00"]], ..., "sat":null}  null = closed
  ADD COLUMN IF NOT EXISTS include_in_ceo  boolean NOT NULL DEFAULT false;

DO $$ BEGIN
  ALTER TABLE stores ADD CONSTRAINT stores_code_key UNIQUE (code);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE stores ADD CONSTRAINT stores_pos_check CHECK (pos IS NULL OR pos IN ('quinos','solis'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE stores ADD CONSTRAINT stores_entity_check CHECK (entity IS NULL OR entity IN ('KTN','PRI'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Jakarta outlets (Quinos, CV KTN). `code` = Quinos outlet code = existing `name`.
UPDATE stores s SET
  code = v.code, pos = 'quinos', entity = 'KTN', city = v.city,
  gbp_location_id = v.place_id, hours = v.hours::jsonb, include_in_ceo = v.include_in_ceo,
  updated_at = now()
FROM (VALUES
  ('BSD', 'Tangerang', 'ChIJRy9ZrUT7aS4RBVJPDoFNvp0', true,
   '{"mon":[["07:00","20:00"]],"tue":[["07:00","20:00"]],"wed":[["07:00","20:00"]],"thu":[["07:00","20:00"]],"fri":[["07:00","20:00"]],"sat":[["07:00","20:00"]],"sun":[["07:00","20:00"]]}'),
  ('LA.PIAZZA', 'Jakarta', 'ChIJ_f40yMP1aS4R24WIYW9gax4', true,
   '{"mon":[["07:00","22:00"]],"tue":[["07:00","22:00"]],"wed":[["07:00","22:00"]],"thu":[["07:00","22:00"]],"fri":[["07:00","22:00"]],"sat":[["07:00","22:00"]],"sun":[["07:00","22:00"]]}'),
  ('SCBD', 'Jakarta', 'ChIJgz2MavzxaS4RlOT8xQms--M', true,
   '{"mon":[["07:00","19:00"]],"tue":[["07:00","19:00"]],"wed":[["07:00","19:00"]],"thu":[["07:00","19:00"]],"fri":[["07:00","19:00"]],"sat":[["09:00","17:00"]],"sun":[["09:00","17:00"]]}'),
  ('SMB', 'Bekasi', 'ChIJOUIprmaNaS4RllUfdJQSJMI', true,
   '{"mon":[["07:00","22:00"]],"tue":[["07:00","22:00"]],"wed":[["07:00","22:00"]],"thu":[["07:00","22:00"]],"fri":[["07:00","22:00"]],"sat":[["07:00","22:00"]],"sun":[["07:00","22:00"]]}'),
  ('SMB GOLD LOUNGE', 'Bekasi', NULL, true, NULL),  -- hours + place_id unknown (spec §10 Q2)
  ('MKG', 'Jakarta', 'ChIJIWMBNgD1aS4Ro3K66TqRWvI', true,
   '{"mon":[["10:00","22:00"]],"tue":[["10:00","22:00"]],"wed":[["10:00","22:00"]],"thu":[["10:00","22:00"]],"fri":[["10:00","22:00"]],"sat":[["10:00","22:00"]],"sun":[["10:00","22:00"]]}'),
  ('KEM.TOWER', 'Jakarta', 'ChIJgZdfkrn1aS4Re2QVcYVpU2A', true,
   '{"mon":[["07:00","18:00"]],"tue":[["07:00","18:00"]],"wed":[["07:00","18:00"]],"thu":[["07:00","18:00"]],"fri":[["07:00","18:00"]],"sat":null,"sun":null}'),
  ('SMS', 'Tangerang', NULL, false, NULL)  -- closed per Niko; out of CEO views, is_active untouched for finance
) AS v(code, city, place_id, include_in_ceo, hours)
WHERE s.name = v.code;

-- Semarang (Solis, CV PRI). is_active = false so finance's Quinos page never picks it up.
INSERT INTO stores (name, is_active, sort_order, code, pos, entity, city, gbp_location_id, hours, include_in_ceo)
VALUES ('SEMARANG', false, 130, 'SEMARANG', 'solis', 'PRI', 'Semarang', 'ChIJTf-ot2-LcC4RpTYELlxYvLo',
  '{"sun":[["07:00","22:00"]],"mon":[["07:00","22:00"]],"tue":[["07:00","22:00"]],"wed":[["07:00","22:00"]],"thu":[["07:00","22:00"]],"fri":[["07:00","24:00"]],"sat":[["07:00","24:00"]]}'::jsonb,
  true)
ON CONFLICT (name) DO NOTHING;
