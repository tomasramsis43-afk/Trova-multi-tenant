-- The ready pharmacist role dispenses prescriptions; companies made before today stored its
-- list without it. Forced RLS hides every row from the owner, so it is lifted for these.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'pharmacy.prescriptions.dispense'
  FROM "roles" r
 WHERE r."key" = 'std_pharmacist'
   AND EXISTS (SELECT 1 FROM "role_permissions" p
                WHERE p."role_id" = r."id" AND p."permission_key" = 'pharmacy.drugs.view')
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
