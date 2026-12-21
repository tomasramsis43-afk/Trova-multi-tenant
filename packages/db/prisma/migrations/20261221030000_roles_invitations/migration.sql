-- CreateEnum
CREATE TYPE "ScopeType" AS ENUM ('tenant', 'branch');

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "tenant_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "permission_key" TEXT NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_key")
);

-- CreateTable
CREATE TABLE "membership_roles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "scope_type" "ScopeType" NOT NULL DEFAULT 'tenant',
    "scope_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "invitations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role_id" UUID NOT NULL,
    "scope_type" "ScopeType" NOT NULL DEFAULT 'tenant',
    "scope_id" UUID,
    "token_hash" CHAR(64) NOT NULL,
    "invited_by" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "roles_tenant_id_id_key" ON "roles"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_tenant_id_key_key" ON "roles"("tenant_id", "key");

-- CreateIndex
CREATE INDEX "role_permissions_tenant_id_idx" ON "role_permissions"("tenant_id");

-- CreateIndex
CREATE INDEX "membership_roles_tenant_id_idx" ON "membership_roles"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "membership_roles_membership_id_role_id_scope_type_scope_id_key" ON "membership_roles"("membership_id", "role_id", "scope_type", "scope_id") NULLS NOT DISTINCT;

-- CreateIndex
CREATE UNIQUE INDEX "invitations_token_hash_key" ON "invitations"("token_hash");

-- CreateIndex
CREATE INDEX "invitations_tenant_id_email_idx" ON "invitations"("tenant_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_tenant_id_id_key" ON "memberships"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "roles" ADD CONSTRAINT "roles_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_roles" ADD CONSTRAINT "membership_roles_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "memberships"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_roles" ADD CONSTRAINT "membership_roles_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_tenant_id_role_id_fkey" FOREIGN KEY ("tenant_id", "role_id") REFERENCES "roles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===================================================================
-- Roles, permissions and invitations (docs/AUTHORIZATION.md)
-- ===================================================================

ALTER TABLE "roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "roles"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "role_permissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "role_permissions"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "membership_roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "membership_roles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "membership_roles"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY membership_roles_auth_owner ON "membership_roles" TO CURRENT_USER USING (true) WITH CHECK (true);

ALTER TABLE "invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invitations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "invitations"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY invitations_auth_owner ON "invitations" TO CURRENT_USER USING (true) WITH CHECK (true);

-- A signed-in user accepts an invitation sent to their own email address.
-- Returns the company id, or NULL when the link is invalid, expired, used,
-- revoked, or addressed to someone else.
CREATE FUNCTION auth_accept_invitation(p_invite_token_hash text, p_session_token_hash text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid;
  v_email text;
  v_inv invitations%ROWTYPE;
  v_membership uuid;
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

  INSERT INTO memberships (id, tenant_id, user_id, status, joined_at)
  VALUES (gen_random_uuid(), v_inv.tenant_id, v_user, 'active', now())
  ON CONFLICT (tenant_id, user_id) DO UPDATE SET status = 'active', joined_at = COALESCE(memberships.joined_at, now())
  RETURNING id INTO v_membership;

  INSERT INTO membership_roles (id, tenant_id, membership_id, role_id, scope_type, scope_id)
  VALUES (gen_random_uuid(), v_inv.tenant_id, v_membership, v_inv.role_id, v_inv.scope_type, v_inv.scope_id)
  ON CONFLICT DO NOTHING;

  UPDATE invitations SET accepted_at = now() WHERE id = v_inv.id;
  RETURN v_inv.tenant_id;
END
$$;

DO $$
BEGIN
  REVOKE ALL ON FUNCTION auth_accept_invitation(text, text) FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION auth_accept_invitation(text, text) TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "roles", "role_permissions", "membership_roles", "invitations" TO app_user;
  END IF;
END
$$;
