-- The controlled medicines register for roles made before today (apps/api/src/authz).
-- Forced RLS hides every row from the owner, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
  FROM "roles" r
  JOIN (VALUES ('std_pharmacist', 'pharmacy.register.view'),
               ('std_pharmacist', 'pharmacy.register.manage'),
               ('auditor', 'pharmacy.register.view')) AS p("role", "key") ON p."role" = r."key"
 WHERE r."key" <> 'auditor' OR r."is_system"
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
