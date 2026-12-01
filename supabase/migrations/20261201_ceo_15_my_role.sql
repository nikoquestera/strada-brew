-- CEO dashboard · the signed-in user's own brew_users role (for the shell label). No service key needed. Additive.
CREATE OR REPLACE FUNCTION public.ceo_my_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT lower(role) FROM brew_users WHERE lower(email) = lower(auth.jwt() ->> 'email') LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.ceo_my_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ceo_my_role() TO authenticated;
