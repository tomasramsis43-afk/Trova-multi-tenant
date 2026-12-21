-- users is a global table (one login can belong to several companies), so it has
-- no tenant_id. Without a policy, any tenant context could read every user's email
-- and password hash. A tenant now sees only users who are members of it.
-- Login by email (no tenant context yet) will use a narrow SECURITY DEFINER
-- function in Phase C, not direct table access.

ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;

-- memberships is itself RLS-filtered to the current tenant.
CREATE POLICY users_select_members ON "users" FOR SELECT
  USING ("id" IN (SELECT "user_id" FROM "memberships"));

CREATE POLICY users_update_members ON "users" FOR UPDATE
  USING ("id" IN (SELECT "user_id" FROM "memberships"))
  WITH CHECK ("id" IN (SELECT "user_id" FROM "memberships"));

-- Creating a user exposes nothing; the membership that follows is tenant-checked.
-- Insert without RETURNING (createMany): the row is invisible until its membership exists.
CREATE POLICY users_insert ON "users" FOR INSERT WITH CHECK (true);

-- No DELETE policy: users are anonymised, never deleted (docs/AUTHENTICATION.md).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE DELETE ON "users" FROM app_user;
  END IF;
END
$$;
