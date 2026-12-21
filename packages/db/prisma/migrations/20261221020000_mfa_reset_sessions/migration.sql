-- AlterTable
ALTER TABLE "sessions" ADD COLUMN     "mfa_pending" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "mfa_enabled_at" TIMESTAMPTZ(6),
ADD COLUMN     "mfa_last_step" BIGINT,
ADD COLUMN     "mfa_secret_enc" TEXT;

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mfa_backup_codes" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "code_hash" CHAR(64) NOT NULL,
    "used_at" TIMESTAMPTZ(6),

    CONSTRAINT "mfa_backup_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_idx" ON "password_reset_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_backup_codes_user_id_code_hash_key" ON "mfa_backup_codes"("user_id", "code_hash");

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mfa_backup_codes" ADD CONSTRAINT "mfa_backup_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===================================================================
-- MFA, password reset and session management (docs/AUTHENTICATION.md)
-- ===================================================================

-- Backup codes: a user manages only their own (hash only stored).
ALTER TABLE "mfa_backup_codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mfa_backup_codes" FORCE ROW LEVEL SECURITY;
CREATE POLICY backup_codes_self ON "mfa_backup_codes"
  USING ("user_id" = current_app_user_id()) WITH CHECK ("user_id" = current_app_user_id());

-- Reset tokens: function access only.
ALTER TABLE "password_reset_tokens" ENABLE ROW LEVEL SECURITY;

DROP FUNCTION auth_login_lookup(text);
CREATE FUNCTION auth_login_lookup(p_email text)
  RETURNS TABLE (user_id uuid, password_hash text, active boolean, email_verified boolean, mfa_enabled boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT id, password_hash, status = 'active', email_verified_at IS NOT NULL, mfa_enabled_at IS NOT NULL
    FROM users WHERE email = lower(p_email)
$$;

DROP FUNCTION auth_create_session(uuid, uuid, text, timestamptz, text);
CREATE FUNCTION auth_create_session(
  p_id uuid, p_user_id uuid, p_token_hash text, p_expires timestamptz, p_user_agent text, p_mfa_pending boolean
) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO sessions (id, user_id, token_hash, expires_at, user_agent, mfa_pending)
  VALUES (p_id, p_user_id, p_token_hash, p_expires, left(p_user_agent, 300), p_mfa_pending)
$$;

DROP FUNCTION auth_resolve_session(text, interval);
CREATE FUNCTION auth_resolve_session(p_token_hash text, p_idle interval)
  RETURNS TABLE (session_id uuid, user_id uuid, tenant_id uuid, mfa_pending boolean)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE sessions s SET last_seen_at = now()
    FROM users u
   WHERE s.token_hash = p_token_hash
     AND s.revoked_at IS NULL
     AND s.expires_at > now()
     AND s.last_seen_at > now() - p_idle
     AND u.id = s.user_id AND u.status = 'active'
  RETURNING s.id, s.user_id, s.tenant_id, s.mfa_pending
$$;

-- A half-signed-in session gets a short life: 10 minutes to enter the second factor.
CREATE FUNCTION auth_complete_mfa(p_token_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE sessions SET mfa_pending = false
   WHERE token_hash = p_token_hash AND mfa_pending AND revoked_at IS NULL
     AND expires_at > now() AND created_at > now() - interval '10 minutes';
  RETURN FOUND;
END
$$;

-- Session management always derives the user from the caller's own session token.
CREATE FUNCTION auth_list_sessions(p_token_hash text)
  RETURNS TABLE (id uuid, user_agent text, created_at timestamptz, last_seen_at timestamptz, is_current boolean)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT s.id, s.user_agent, s.created_at, s.last_seen_at, s.token_hash = p_token_hash
    FROM sessions s
   WHERE s.user_id = (SELECT user_id FROM sessions WHERE token_hash = p_token_hash AND revoked_at IS NULL)
     AND s.revoked_at IS NULL AND s.expires_at > now() AND NOT s.mfa_pending
   ORDER BY s.last_seen_at DESC
$$;

CREATE FUNCTION auth_revoke_own_session(p_token_hash text, p_session_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE sessions SET revoked_at = now()
   WHERE id = p_session_id AND revoked_at IS NULL
     AND user_id = (SELECT user_id FROM sessions WHERE token_hash = p_token_hash AND revoked_at IS NULL);
  RETURN FOUND;
END
$$;

CREATE FUNCTION auth_revoke_other_sessions(p_token_hash text) RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH me AS (SELECT user_id FROM sessions WHERE token_hash = p_token_hash AND revoked_at IS NULL),
       r AS (UPDATE sessions SET revoked_at = now()
              WHERE user_id = (SELECT user_id FROM me) AND token_hash <> p_token_hash AND revoked_at IS NULL
              RETURNING 1)
  SELECT count(*)::integer FROM r
$$;

CREATE FUNCTION auth_issue_reset_token(
  p_email text, p_token_id uuid, p_token_hash text, p_token_expires timestamptz
) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_user uuid;
BEGIN
  SELECT id INTO v_user FROM users WHERE email = lower(p_email) AND status = 'active';
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  -- Only the newest link works.
  UPDATE password_reset_tokens SET used_at = now() WHERE user_id = v_user AND used_at IS NULL;
  INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
  VALUES (p_token_id, v_user, p_token_hash, p_token_expires);
  RETURN true;
END
$$;

-- Sets the new password, confirms the email (the link proved access to it)
-- and signs the user out everywhere.
CREATE FUNCTION auth_reset_password(p_token_hash text, p_password_hash text) RETURNS uuid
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
  FOREACH f IN ARRAY ARRAY[
    'auth_login_lookup(text)',
    'auth_create_session(uuid,uuid,text,timestamptz,text,boolean)',
    'auth_resolve_session(text,interval)',
    'auth_complete_mfa(text)',
    'auth_list_sessions(text)',
    'auth_revoke_own_session(text,uuid)',
    'auth_revoke_other_sessions(text)',
    'auth_issue_reset_token(text,uuid,text,timestamptz)',
    'auth_reset_password(text,text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "mfa_backup_codes" TO app_user;
  END IF;
END
$$;
