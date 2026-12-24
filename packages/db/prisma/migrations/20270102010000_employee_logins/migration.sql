-- Employee logins without an email: company code + username + password. The account is an
-- ordinary users row whose address is <username>@<code>.staff.invalid (a reserved domain that
-- can never receive mail), belongs to one company and is run by its managers.
ALTER TABLE "tenants" ADD COLUMN "login_code" TEXT;
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_login_code_check"
  CHECK ("login_code" ~ '^[a-z0-9][a-z0-9-]{2,29}$');
CREATE UNIQUE INDEX "tenants_login_code_key" ON "tenants"("login_code");

ALTER TABLE "users" ADD COLUMN "managed_by_tenant_id" UUID REFERENCES "tenants"("id") ON DELETE RESTRICT;
ALTER TABLE "users" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;

-- A managed account signs in only while it is an active member of its company.
CREATE OR REPLACE FUNCTION auth_login_lookup(p_email text)
  RETURNS TABLE (user_id uuid, password_hash text, active boolean, email_verified boolean, mfa_enabled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.password_hash,
         u.status = 'active' AND (u.managed_by_tenant_id IS NULL OR EXISTS (
           SELECT 1 FROM memberships m
            WHERE m.user_id = u.id AND m.tenant_id = u.managed_by_tenant_id AND m.status = 'active')),
         u.email_verified_at IS NOT NULL, u.mfa_enabled_at IS NOT NULL
    FROM users u WHERE u.email = lower(p_email)
$$;

-- A managed account has one company, so its session opens in it.
CREATE OR REPLACE FUNCTION auth_create_session(
  p_id uuid, p_user_id uuid, p_token_hash text, p_expires timestamptz, p_user_agent text, p_mfa_pending boolean
) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO sessions (id, user_id, tenant_id, token_hash, expires_at, user_agent, mfa_pending)
  SELECT p_id, p_user_id, u.managed_by_tenant_id, p_token_hash, p_expires, left(p_user_agent, 300), p_mfa_pending
    FROM users u WHERE u.id = p_user_id
$$;

DROP FUNCTION auth_resolve_session(text, interval);
CREATE FUNCTION auth_resolve_session(p_token_hash text, p_idle interval)
  RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, mfa_pending boolean, must_change_password boolean)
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
  RETURNING s.id, s.user_id, s.tenant_id, s.mfa_pending, u.must_change_password
$$;
REVOKE ALL ON FUNCTION auth_resolve_session(text, interval) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION auth_resolve_session(text, interval) TO app_user;
  END IF;
END
$$;

-- The code is part of every employee's sign-in name: once set, it does not change.
CREATE FUNCTION tenants_login_code_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.login_code IS NOT NULL AND NEW.login_code IS DISTINCT FROM OLD.login_code THEN
    RAISE EXCEPTION 'LOGIN_CODE_FIXED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenants_login_code_fixed BEFORE UPDATE OF login_code ON "tenants"
  FOR EACH ROW EXECUTE FUNCTION tenants_login_code_fixed();

-- A managed account belongs to its own company only, whatever path adds the membership.
CREATE FUNCTION memberships_managed_one_company() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM users u
              WHERE u.id = NEW.user_id AND u.managed_by_tenant_id <> NEW.tenant_id) THEN
    RAISE EXCEPTION 'STAFF_ACCOUNT' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER memberships_managed_one_company BEFORE INSERT OR UPDATE OF user_id, tenant_id ON "memberships"
  FOR EACH ROW EXECUTE FUNCTION memberships_managed_one_company();
REVOKE ALL ON FUNCTION memberships_managed_one_company() FROM PUBLIC;
