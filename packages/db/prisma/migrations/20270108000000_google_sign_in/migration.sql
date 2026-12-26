-- Sign in and sign up with Google. An account is tied to Google's own id for the person, not
-- to the address, and may have no password of its own.
ALTER TABLE "users" ADD COLUMN "google_sub" TEXT;
ALTER TABLE "users" ADD COLUMN "password_set" BOOLEAN NOT NULL DEFAULT true;
CREATE UNIQUE INDEX "users_google_sub_key" ON "users"("google_sub");
-- A link to Google waiting for the two-step code of this session.
ALTER TABLE "sessions" ADD COLUMN "google_sub" TEXT;

-- Backup codes are under forced RLS; the taking over of an unverified account removes them.
-- As for users: only the owner of the functions, never the app role.
CREATE POLICY backup_codes_auth_owner ON "mfa_backup_codes" TO CURRENT_USER USING (true) WITH CHECK (true);

-- Google has already proved who the caller is (checked by the API). p_trusted: Google itself
-- runs the mailbox (gmail.com, or a Workspace domain). Returns
-- 'signed_in' | 'mfa_required' | 'use_password' | 'refused'.
CREATE FUNCTION auth_google_sign_in(
  p_id uuid, p_sub text, p_email text, p_trusted boolean, p_password_hash text, p_locale text,
  p_session_id uuid, p_token_hash text, p_expires timestamptz, p_user_agent text
) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  u users%ROWTYPE;
  v_pending boolean;
BEGIN
  LOOP
    SELECT * INTO u FROM users WHERE google_sub = p_sub FOR UPDATE;
    EXIT WHEN FOUND;

    SELECT * INTO u FROM users WHERE email = lower(p_email) FOR UPDATE;
    IF FOUND THEN
      -- Linked by a request that ran at the same time.
      EXIT WHEN u.google_sub = p_sub;
      IF u.managed_by_tenant_id IS NOT NULL OR u.google_sub IS NOT NULL OR u.status <> 'active' THEN
        RETURN 'refused';
      END IF;
      IF u.email_verified_at IS NULL THEN
        -- Whoever registered it never proved the mailbox and may be someone else: nothing
        -- they set up stays.
        UPDATE users SET password_hash = p_password_hash, password_set = false, phone = NULL,
               mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
               mfa_at_login = true, must_change_password = false, email_verified_at = now(),
               google_sub = p_sub, locale = p_locale, updated_at = now()
         WHERE id = u.id;
        DELETE FROM mfa_backup_codes WHERE user_id = u.id;
        UPDATE email_verification_tokens SET used_at = now() WHERE user_id = u.id AND used_at IS NULL;
        UPDATE password_reset_tokens SET used_at = now() WHERE user_id = u.id AND used_at IS NULL;
        UPDATE sessions SET revoked_at = now() WHERE user_id = u.id AND revoked_at IS NULL;
        EXIT;
      END IF;
      IF NOT p_trusted THEN
        RETURN 'use_password';
      END IF;
      IF u.mfa_enabled_at IS NOT NULL THEN
        -- The mailbox alone never gets past the code: the link is written by
        -- auth_complete_mfa, and the code is asked even when the account skips it at sign-in.
        PERFORM auth_create_session(p_session_id, u.id, p_token_hash, p_expires, p_user_agent, true);
        UPDATE sessions SET google_sub = p_sub WHERE id = p_session_id;
        RETURN 'mfa_required';
      END IF;
      UPDATE users SET google_sub = p_sub, updated_at = now() WHERE id = u.id;
      EXIT;
    END IF;

    INSERT INTO users (id, email, password_hash, password_set, google_sub, locale,
                       email_verified_at, updated_at)
    VALUES (p_id, lower(p_email), p_password_hash, false, p_sub, p_locale, now(), now())
    -- Another request made the account meanwhile: read it again.
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      SELECT * INTO u FROM users WHERE id = p_id;
      EXIT;
    END IF;
  END LOOP;

  IF u.status <> 'active' OR u.managed_by_tenant_id IS NOT NULL THEN
    RETURN 'refused';
  END IF;
  v_pending := auth_create_session(p_session_id, u.id, p_token_hash, p_expires, p_user_agent, false);
  RETURN CASE WHEN v_pending THEN 'mfa_required' ELSE 'signed_in' END;
END
$$;

-- As before, and the link that waited for this code is written.
CREATE OR REPLACE FUNCTION auth_complete_mfa(p_token_hash text) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_sub text;
BEGIN
  -- The account before the session, the order a password reset takes them in.
  PERFORM 1 FROM users
    WHERE id = (SELECT user_id FROM sessions WHERE token_hash = p_token_hash) FOR UPDATE;
  UPDATE sessions SET mfa_pending = false, mfa_skipped = false
   WHERE token_hash = p_token_hash AND revoked_at IS NULL AND expires_at > now()
     -- At sign-in the code is due within ten minutes; a skipped session gives it any time.
     AND (mfa_skipped OR (mfa_pending AND created_at > now() - interval '10 minutes'))
   RETURNING user_id, google_sub INTO v_user, v_sub;
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  IF v_sub IS NOT NULL THEN
    UPDATE sessions SET google_sub = NULL WHERE token_hash = p_token_hash;
    BEGIN
      UPDATE users SET google_sub = v_sub, updated_at = now()
       WHERE id = v_user AND google_sub IS NULL AND status = 'active' AND managed_by_tenant_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM users o WHERE o.google_sub = v_sub);
    EXCEPTION WHEN unique_violation THEN
      NULL; -- Taken by another account a moment ago: signed in, not linked.
    END;
  END IF;
  RETURN true;
END
$$;

-- As before, and the password is now the person's own. Google is unlinked: an account with a
-- second step asks for the code again before Google opens it.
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
                   password_set = true,
                   google_sub = NULL,
                   mfa_at_login = true,
                   email_verified_at = COALESCE(email_verified_at, now()),
                   updated_at = now()
   WHERE id = v_user AND status = 'active';
  UPDATE sessions SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  UPDATE sessions SET google_sub = NULL WHERE user_id = v_user AND google_sub IS NOT NULL;
  RETURN v_user;
END
$$;

DO $$
DECLARE f text := 'auth_google_sign_in(uuid,text,text,boolean,text,text,uuid,text,timestamptz,text)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END IF;
END
$$;
