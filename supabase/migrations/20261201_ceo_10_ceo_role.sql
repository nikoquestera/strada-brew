-- CEO dashboard · step 5b · add the `ceo` role (superset of the existing list) and Niko as admin.
-- Existing roles and rows are unchanged.
ALTER TABLE brew_users DROP CONSTRAINT IF EXISTS brew_users_role_check;
ALTER TABLE brew_users ADD CONSTRAINT brew_users_role_check
  CHECK (role IN ('hrd','ops_manager','finance','warehouse','purchasing','admin','roastery','purchasing_approver','ceo'));

-- Niko: admin (CEO dashboard + is_ceo_viewer). The Supabase Auth account is created by Niko, not here.
INSERT INTO brew_users (email, full_name, role)
VALUES ('niko.questera@gmail.com', 'Niko', 'admin')
ON CONFLICT (email) DO NOTHING;
