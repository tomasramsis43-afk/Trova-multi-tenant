-- A person with two-step sign-in may choose not to be asked for the code at every sign-in.
-- Such a session is marked, and still has to give the code before the owner panel or a
-- support visit inside a customer's company.
ALTER TABLE "users" ADD COLUMN "mfa_at_login" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "sessions" ADD COLUMN "mfa_skipped" BOOLEAN NOT NULL DEFAULT false;

DROP FUNCTION auth_login_lookup(text);
CREATE FUNCTION auth_login_lookup(p_email text)
  RETURNS TABLE (user_id uuid, password_hash text, active boolean, email_verified boolean,
                 mfa_enabled boolean, mfa_at_login boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.password_hash,
         u.status = 'active' AND (u.managed_by_tenant_id IS NULL OR EXISTS (
           SELECT 1 FROM memberships m
            WHERE m.user_id = u.id AND m.tenant_id = u.managed_by_tenant_id AND m.status = 'active')),
         u.email_verified_at IS NOT NULL, u.mfa_enabled_at IS NOT NULL, u.mfa_at_login
    FROM users u WHERE u.email = lower(p_email)
$$;

-- Whether the code is due is read from the account as the session is opened, so a choice
-- changed while the password was being checked still counts. A session let in without the
-- code of an account that has one is marked as skipped.
DROP FUNCTION auth_create_session(uuid, uuid, text, timestamptz, text, boolean);
CREATE FUNCTION auth_create_session(
  p_id uuid, p_user_id uuid, p_token_hash text, p_expires timestamptz, p_user_agent text, p_mfa_pending boolean
) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO sessions (id, user_id, tenant_id, token_hash, expires_at, user_agent, mfa_pending, mfa_skipped)
  SELECT p_id, p_user_id, u.managed_by_tenant_id, p_token_hash, p_expires, left(p_user_agent, 300),
         due.pending, NOT due.pending AND u.mfa_enabled_at IS NOT NULL
    FROM users u,
         LATERAL (SELECT p_mfa_pending OR (u.mfa_enabled_at IS NOT NULL AND u.mfa_at_login) AS pending) due
   WHERE u.id = p_user_id
  RETURNING mfa_pending
$$;

-- A skipped session standing in a company it only visits for support counts as not yet
-- signed in, until the code is given.
DROP FUNCTION auth_resolve_session(text, interval);
CREATE FUNCTION auth_resolve_session(p_token_hash text, p_idle interval)
  RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, mfa_pending boolean,
                 must_change_password boolean, mfa_skipped boolean)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE sessions s SET last_seen_at = now()
    FROM users u
   WHERE s.token_hash = p_token_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > now()
     AND s.last_seen_at > now() - p_idle
     AND u.id = s.user_id AND u.status = 'active'
     AND (u.managed_by_tenant_id IS NULL OR EXISTS (
       SELECT 1 FROM memberships m
        WHERE m.user_id = u.id AND m.tenant_id = u.managed_by_tenant_id AND m.status = 'active'))
  RETURNING s.id, s.user_id, s.tenant_id,
    s.mfa_pending OR (s.mfa_skipped AND EXISTS (
      SELECT 1 FROM memberships v
       WHERE v.user_id = s.user_id AND v.tenant_id = s.tenant_id AND v.expires_at IS NOT NULL)),
    u.must_change_password, s.mfa_skipped
$$;

CREATE OR REPLACE FUNCTION auth_complete_mfa(p_token_hash text) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH done AS (
    UPDATE sessions SET mfa_pending = false, mfa_skipped = false
     WHERE token_hash = p_token_hash AND revoked_at IS NULL AND expires_at > now()
       -- At sign-in the code is due within ten minutes; a skipped session gives it any time.
       AND (mfa_skipped OR (mfa_pending AND created_at > now() - interval '10 minutes'))
     RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM done)
$$;

-- A password reset by email brings the code back: whoever holds the mailbox does not get in
-- on the new password alone.
CREATE OR REPLACE FUNCTION auth_reset_password(p_token_hash text, p_password_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE password_reset_tokens SET used_at = now()
   WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > now()
   RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE users SET password_hash = p_password_hash,
                   mfa_at_login = true,
                   email_verified_at = COALESCE(email_verified_at, now()),
                   updated_at = now()
   WHERE id = v_user AND status = 'active';
  UPDATE sessions SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  RETURN v_user;
END
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['auth_login_lookup(text)', 'auth_resolve_session(text,interval)',
    'auth_create_session(uuid,uuid,text,timestamptz,text,boolean)']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
END
$$;
