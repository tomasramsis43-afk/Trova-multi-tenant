-- The two ready clinic roles for companies made before today (apps/api/src/authz/preset-roles.ts).
-- Forced RLS hides every row from the owner, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

WITH preset ("key", "name_ar", "name_en", "permissions") AS (
  VALUES
    ('std_doctor', 'طبيب', 'Doctor', ARRAY[
      'branches.view', 'clinic.patients.view', 'clinic.patients.manage',
      'clinic.appointments.view', 'clinic.appointments.manage',
      'clinic.records.view', 'clinic.records.write']),
    ('std_clinic_reception', 'استقبال العيادة', 'Clinic reception', ARRAY[
      'branches.view', 'clinic.patients.view', 'clinic.patients.manage',
      'clinic.appointments.view', 'clinic.appointments.manage'])
),
made AS (
  INSERT INTO "roles" ("id", "tenant_id", "key", "name_ar", "name_en", "is_system", "created_at", "updated_at")
  SELECT gen_random_uuid(), o."tenant_id", p."key", p."name_ar", p."name_en", false,
         CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    FROM "roles" o CROSS JOIN preset p
   WHERE o."key" = 'owner' AND o."is_system"
  ON CONFLICT ("tenant_id", "key") DO NOTHING
  RETURNING "id", "tenant_id", "key"
)
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT m."tenant_id", m."id", k
  FROM made m JOIN preset p USING ("key") CROSS JOIN unnest(p."permissions") k
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
