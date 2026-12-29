-- Receiving emergency cases is a new permission; the ready doctor, reception and nurse roles of
-- existing companies get it (apps/api/src/authz/preset-roles.ts). Forced RLS hides every row
-- from the owner, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'clinic.emergency.manage'
  FROM "roles" r
 WHERE r."key" IN ('std_doctor', 'std_clinic_reception', 'std_nurse') AND NOT r."is_system"
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
