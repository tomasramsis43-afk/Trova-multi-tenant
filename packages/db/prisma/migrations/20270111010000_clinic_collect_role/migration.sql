-- The ready reception role of existing companies may now collect the fee.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'clinic.billing.collect'
  FROM "roles" r WHERE r."key" = 'std_clinic_reception' AND NOT r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
