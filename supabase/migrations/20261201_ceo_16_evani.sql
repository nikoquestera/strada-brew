-- CEO dashboard · Evani (owner) gets the ceo role. Her Supabase Auth login is created by Niko, not here.
INSERT INTO brew_users (email, full_name, role) VALUES ('evani@stradacoffee.com', 'Evani Jesslyn', 'ceo')
ON CONFLICT (email) DO NOTHING;
