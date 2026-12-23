-- Trova support may look inside a company only while its owner allows it, and only to read.
ALTER TABLE "memberships" ADD COLUMN "expires_at" TIMESTAMPTZ(6);

CREATE TABLE "support_access" (
    "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "granted_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_access_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "support_access" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_access" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "support_access" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY platform_read ON "support_access" FOR SELECT USING (is_platform_admin());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "support_access" TO app_user;
  END IF;
END
$$;

-- A support visit takes no seat, and an invitation accepted later makes a normal member.
CREATE OR REPLACE FUNCTION auth_accept_invitation(p_invite_token_hash text, p_session_token_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_email text;
  v_inv invitations%ROWTYPE;
  v_membership uuid;
  v_limit integer;
BEGIN
  SELECT u.id, u.email INTO v_user, v_email
    FROM sessions s JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = p_session_token_hash AND s.revoked_at IS NULL AND NOT s.mfa_pending
     AND s.expires_at > now() AND u.status = 'active' AND u.email_verified_at IS NOT NULL;
  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_inv FROM invitations
   WHERE token_hash = p_invite_token_hash AND accepted_at IS NULL AND revoked_at IS NULL
     AND expires_at > now() AND lower(email) = v_email
   FOR UPDATE;
  IF v_inv.id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT user_limit INTO v_limit FROM subscriptions WHERE tenant_id = v_inv.tenant_id FOR UPDATE;
  IF v_limit IS NOT NULL AND (
       SELECT count(*) FROM memberships
        WHERE tenant_id = v_inv.tenant_id AND status = 'active' AND expires_at IS NULL AND user_id <> v_user) >= v_limit THEN
    RAISE EXCEPTION 'USER_LIMIT_REACHED' USING ERRCODE = 'P0001';
  END IF;

  -- A member who was disabled starts again with the invited role only: whoever sends the
  -- invitation was checked for that role, not for the ones held before.
  DELETE FROM membership_roles mr USING memberships m
   WHERE m.tenant_id = v_inv.tenant_id AND m.user_id = v_user AND (m.status <> 'active' OR m.expires_at IS NOT NULL)
     AND mr.tenant_id = m.tenant_id AND mr.membership_id = m.id;

  INSERT INTO memberships (id, tenant_id, user_id, status, joined_at)
  VALUES (gen_random_uuid(), v_inv.tenant_id, v_user, 'active', now())
  ON CONFLICT (tenant_id, user_id) DO UPDATE SET status = 'active', expires_at = NULL, joined_at = COALESCE(memberships.joined_at, now())
  RETURNING id INTO v_membership;

  INSERT INTO membership_roles (id, tenant_id, membership_id, role_id, scope_type, scope_id)
  VALUES (gen_random_uuid(), v_inv.tenant_id, v_membership, v_inv.role_id, v_inv.scope_type, v_inv.scope_id)
  ON CONFLICT DO NOTHING;

  UPDATE invitations SET accepted_at = now() WHERE id = v_inv.id;
  RETURN v_inv.tenant_id;
END
$$;

-- Asked inside a company's context, where is_platform_admin() is deliberately false.
CREATE FUNCTION is_support_staff(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM platform_admins pa JOIN users u ON u.id = pa.user_id
     WHERE pa.user_id = p_user AND u.status = 'active' AND u.mfa_enabled_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION is_support_staff(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION is_support_staff(uuid) TO app_user;
  END IF;
END
$$;
