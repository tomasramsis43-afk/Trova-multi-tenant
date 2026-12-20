-- Tenant isolation with Postgres Row Level Security.
-- See docs/MULTI_TENANCY.md.
--
-- The app connects as `app_user` (not the table owner, no BYPASSRLS) and runs
-- every request inside a transaction that starts with
--   SELECT set_config('app.tenant_id', '<uuid>', true);
-- With no tenant set, current_tenant_id() is NULL and every policy matches nothing.

CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

-- tenants: a tenant can see only its own row.
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tenants"
  USING ("id" = current_tenant_id())
  WITH CHECK ("id" = current_tenant_id());

-- branches
ALTER TABLE "branches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "branches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "branches"
  USING ("tenant_id" = current_tenant_id())
  WITH CHECK ("tenant_id" = current_tenant_id());

-- memberships
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "memberships"
  USING ("tenant_id" = current_tenant_id())
  WITH CHECK ("tenant_id" = current_tenant_id());

-- audit_logs: tenant rows are isolated; platform rows (tenant_id NULL) are
-- invisible to app_user. Append-only for the app (no UPDATE/DELETE grant).
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "audit_logs"
  USING ("tenant_id" = current_tenant_id())
  WITH CHECK ("tenant_id" = current_tenant_id());

-- Grants for the runtime role, when it exists (it is created outside migrations,
-- e.g. in the Neon console, so its password never lives in Git).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT USAGE ON SCHEMA public TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "tenants", "branches", "memberships", "users" TO app_user;
    GRANT SELECT, INSERT ON "audit_logs" TO app_user;
    GRANT EXECUTE ON FUNCTION current_tenant_id() TO app_user;
  END IF;
END
$$;
