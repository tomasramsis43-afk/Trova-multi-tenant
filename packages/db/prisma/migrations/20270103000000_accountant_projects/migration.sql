-- The ready accountant role may now pick a project on purchases and expenses and see what it
-- earns (apps/api/src/authz/preset-roles.ts). Companies that still have the role get the three
-- rights; a role the owner deleted does not come back.
-- Forced RLS hides every row from the owner, so it is lifted for this insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r
 CROSS JOIN unnest(ARRAY[
   'projects.projects.view',
   'projects.projects.view_all',
   'projects.finance.view'
 ]) k
 WHERE r."key" = 'std_accountant' AND NOT r."is_system"
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
