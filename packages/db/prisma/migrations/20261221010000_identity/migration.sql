-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tenant_id" UUID,
    "token_hash" CHAR(64) NOT NULL,
    "user_agent" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_verification_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_verification_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_verification_tokens_token_hash_key" ON "email_verification_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "email_verification_tokens_user_id_idx" ON "email_verification_tokens"("user_id");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===================================================================
-- Identity access rules (docs/AUTHENTICATION.md, docs/MULTI_TENANCY.md)
-- ===================================================================

-- The signed-in user, set per request alongside app.tenant_id.
CREATE OR REPLACE FUNCTION current_app_user_id() RETURNS uuid
  LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

-- A user can always read and update their own row (needed before they belong to a company).
CREATE POLICY users_select_self ON "users" FOR SELECT USING ("id" = current_app_user_id());
CREATE POLICY users_update_self ON "users" FOR UPDATE
  USING ("id" = current_app_user_id()) WITH CHECK ("id" = current_app_user_id());

-- A user can read their own memberships across companies (to pick a company after login).
CREATE POLICY memberships_select_self ON "memberships" FOR SELECT USING ("user_id" = current_app_user_id());
-- ...and see the names of the companies they belong to.
CREATE POLICY tenants_select_member ON "tenants" FOR SELECT
  USING ("id" IN (SELECT "tenant_id" FROM "memberships" WHERE "user_id" = current_app_user_id()));

-- The auth_* functions below run as their owner (the migration role). These policies let
-- only that role see users and memberships across companies, and only inside those functions,
-- because the app role cannot call anything but the functions.
CREATE POLICY users_auth_owner ON "users" TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY memberships_auth_owner ON "memberships" TO CURRENT_USER USING (true) WITH CHECK (true);

-- Sessions and tokens: RLS on, no policies, no grants to the app role.
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "email_verification_tokens" ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION auth_register_user(
  p_id uuid, p_email text, p_password_hash text, p_phone text,
  p_token_id uuid, p_token_hash text, p_token_expires timestamptz
) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  INSERT INTO users (id, email, phone, password_hash, updated_at)
  VALUES (p_id, lower(p_email), p_phone, p_password_hash, now())
  ON CONFLICT (email) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at)
  VALUES (p_token_id, p_id, p_token_hash, p_token_expires);
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION auth_issue_email_token(
  p_email text, p_token_id uuid, p_token_hash text, p_token_expires timestamptz
) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_user uuid;
BEGIN
  SELECT id INTO v_user FROM users
   WHERE email = lower(p_email) AND email_verified_at IS NULL AND status = 'active';
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO email_verification_tokens (id, user_id, token_hash, expires_at)
  VALUES (p_token_id, v_user, p_token_hash, p_token_expires);
  RETURN true;
END
$$;

CREATE OR REPLACE FUNCTION auth_verify_email(p_token_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE email_verification_tokens SET used_at = now()
   WHERE token_hash = p_token_hash AND used_at IS NULL AND expires_at > now()
   RETURNING user_id INTO v_user;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now()
   WHERE id = v_user;
  RETURN v_user;
END
$$;

CREATE OR REPLACE FUNCTION auth_login_lookup(p_email text)
  RETURNS TABLE (user_id uuid, password_hash text, active boolean, email_verified boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT id, password_hash, status = 'active', email_verified_at IS NOT NULL
    FROM users WHERE email = lower(p_email)
$$;

CREATE OR REPLACE FUNCTION auth_create_session(
  p_id uuid, p_user_id uuid, p_token_hash text, p_expires timestamptz, p_user_agent text
) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO sessions (id, user_id, token_hash, expires_at, user_agent)
  VALUES (p_id, p_user_id, p_token_hash, p_expires, left(p_user_agent, 300))
$$;

-- Returns the live session for a token and slides last_seen_at. Expired or revoked: no row.
CREATE OR REPLACE FUNCTION auth_resolve_session(p_token_hash text, p_idle interval)
  RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE sessions s SET last_seen_at = now()
    FROM users u
   WHERE s.token_hash = p_token_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > now()
     AND s.last_seen_at > now() - p_idle
     AND u.id = s.user_id AND u.status = 'active'
  RETURNING s.id, s.user_id, s.tenant_id
$$;

CREATE OR REPLACE FUNCTION auth_revoke_session(p_token_hash text) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ UPDATE sessions SET revoked_at = now() WHERE token_hash = p_token_hash AND revoked_at IS NULL $$;

CREATE OR REPLACE FUNCTION auth_revoke_all_sessions(p_user_id uuid) RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH r AS (UPDATE sessions SET revoked_at = now()
              WHERE user_id = p_user_id AND revoked_at IS NULL RETURNING 1)
  SELECT count(*)::integer FROM r
$$;

-- Switch the session's active company; only to a company where the user is an active member.
CREATE OR REPLACE FUNCTION auth_set_session_tenant(p_token_hash text, p_tenant_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE sessions s SET tenant_id = p_tenant_id
   WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now()
     AND EXISTS (SELECT 1 FROM memberships m
                  WHERE m.user_id = s.user_id AND m.tenant_id = p_tenant_id AND m.status = 'active');
  RETURN FOUND;
END
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'auth_register_user(uuid,text,text,text,uuid,text,timestamptz)',
    'auth_issue_email_token(text,uuid,text,timestamptz)',
    'auth_verify_email(text)',
    'auth_login_lookup(text)',
    'auth_create_session(uuid,uuid,text,timestamptz,text)',
    'auth_resolve_session(text,interval)',
    'auth_revoke_session(text)',
    'auth_revoke_all_sessions(uuid)',
    'auth_set_session_tenant(text,uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION current_app_user_id() TO app_user;
  END IF;
END
$$;
