-- C4: plans, subscriptions, modules, owner-panel access (docs/SUBSCRIPTIONS.md, docs/OWNER_PANEL.md).

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('trialing', 'active', 'past_due', 'suspended', 'cancelled');

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "country_code" CHAR(2) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "base_price" DECIMAL(14,2) NOT NULL,
    "per_user_price" DECIMAL(14,2) NOT NULL,
    "included_users" INTEGER NOT NULL,
    "max_users" INTEGER,
    "modules" TEXT[],
    "billing_interval" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'trialing',
    "trial_ends_at" TIMESTAMPTZ(6),
    "current_period_end" TIMESTAMPTZ(6),
    "user_limit" INTEGER,
    "suspended_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_modules" (
    "tenant_id" UUID NOT NULL,
    "module_key" TEXT NOT NULL,
    "enabled_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_modules_pkey" PRIMARY KEY ("tenant_id","module_key")
);

-- CreateTable
CREATE TABLE "subscription_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" "SubscriptionStatus",
    "to_status" "SubscriptionStatus" NOT NULL,
    "plan_id" UUID,
    "period_end" TIMESTAMPTZ(6),
    "reason" TEXT NOT NULL,
    "payment_ref" TEXT,
    "actor_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_admins" (
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "plans_key_country_code_key" ON "plans"("key", "country_code");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_tenant_id_key" ON "subscriptions"("tenant_id");

-- CreateIndex
CREATE INDEX "subscription_events_tenant_id_at_idx" ON "subscription_events"("tenant_id", "at");

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_modules" ADD CONSTRAINT "tenant_modules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_events" ADD CONSTRAINT "subscription_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Owner panel access. Two conditions: the code path asked for it (app.platform = 'on',
-- set only by the platform module) AND the signed-in user is a platform admin with MFA on.
CREATE FUNCTION is_platform_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT coalesce(current_setting('app.platform', true), '') = 'on'
     AND EXISTS (
       SELECT 1 FROM platform_admins pa JOIN users u ON u.id = pa.user_id
        WHERE pa.user_id = current_app_user_id()
          AND u.status = 'active' AND u.mfa_enabled_at IS NOT NULL)
$$;

-- platform_admins: no grants to app_user at all; only definer functions read it.
ALTER TABLE "platform_admins" ENABLE ROW LEVEL SECURITY;

-- Prices are public (the Trova website shows them); only the owner panel writes them.
ALTER TABLE "plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plans" FORCE ROW LEVEL SECURITY;
CREATE POLICY plans_read ON "plans" FOR SELECT USING (true);
CREATE POLICY plans_platform_insert ON "plans" FOR INSERT WITH CHECK (is_platform_admin());
CREATE POLICY plans_platform_update ON "plans" FOR UPDATE USING (is_platform_admin()) WITH CHECK (is_platform_admin());

ALTER TABLE "subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "subscriptions"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY platform_all ON "subscriptions" USING (is_platform_admin()) WITH CHECK (is_platform_admin());
CREATE POLICY subscriptions_auth_owner ON "subscriptions" TO CURRENT_USER USING (true) WITH CHECK (true);

ALTER TABLE "tenant_modules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_modules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenant_modules"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY platform_all ON "tenant_modules" USING (is_platform_admin()) WITH CHECK (is_platform_admin());

-- Append-only history. A company reads its own; only the owner panel writes.
ALTER TABLE "subscription_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "subscription_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON "subscription_events" FOR SELECT USING ("tenant_id" = current_tenant_id());
CREATE POLICY platform_read ON "subscription_events" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_insert ON "subscription_events" FOR INSERT WITH CHECK (is_platform_admin());

-- The owner panel reads across companies and updates a company's status.
CREATE POLICY platform_select ON "tenants" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_update ON "tenants" FOR UPDATE USING (is_platform_admin()) WITH CHECK (is_platform_admin());
CREATE POLICY platform_select ON "memberships" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_select ON "users" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_select ON "roles" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_select ON "membership_roles" FOR SELECT USING (is_platform_admin());

-- Accepting an invitation now respects the plan's user limit.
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
        WHERE tenant_id = v_inv.tenant_id AND status = 'active' AND user_id <> v_user) >= v_limit THEN
    RAISE EXCEPTION 'USER_LIMIT_REACHED' USING ERRCODE = 'P0001';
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
  REVOKE ALL ON "platform_admins" FROM PUBLIC;
  REVOKE ALL ON FUNCTION is_platform_admin() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION is_platform_admin() TO app_user;
    GRANT SELECT, INSERT, UPDATE ON "plans" TO app_user;
    GRANT SELECT, INSERT, UPDATE ON "subscriptions" TO app_user;
    GRANT SELECT, INSERT, DELETE ON "tenant_modules" TO app_user;
    GRANT SELECT, INSERT ON "subscription_events" TO app_user;
  END IF;
END
$$;
