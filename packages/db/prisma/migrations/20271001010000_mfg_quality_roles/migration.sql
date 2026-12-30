-- Quality inspection, for the production supervisor roles made before today (apps/api/src/authz).
-- Forced RLS hides every row from the owner of the tables, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p.key
  FROM "roles" r
 CROSS JOIN (VALUES ('manufacturing.quality.view'), ('manufacturing.quality.manage')) AS p(key)
 WHERE r."key" = 'std_production'
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
