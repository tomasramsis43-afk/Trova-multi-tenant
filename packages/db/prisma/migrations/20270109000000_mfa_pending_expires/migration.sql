-- A sign-in still waiting for its code after ten minutes can no longer be finished
-- (auth_complete_mfa). It now stops being a session too, so the person is sent back to sign in
-- instead of being left on a code screen that refuses every code.
CREATE OR REPLACE FUNCTION auth_resolve_session(p_token_hash text, p_idle interval)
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
     AND NOT (s.mfa_pending AND s.created_at <= now() - interval '10 minutes')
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
