-- Patient files for the ready pharmacist role made before today. Not the auditor: health data.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", p."key"
  FROM "roles" r
  CROSS JOIN (VALUES ('pharmacy.patients.view'), ('pharmacy.patients.manage')) AS p("key")
 WHERE r."key" = 'std_pharmacist'
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
