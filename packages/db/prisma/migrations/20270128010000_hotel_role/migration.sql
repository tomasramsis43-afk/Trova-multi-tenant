-- The ready front desk and housekeeping roles for companies made before today (apps/api/src/authz/preset-roles.ts).
-- Forced RLS hides every row from the owner, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

WITH preset ("key", "name_ar", "name_en", "permissions") AS (
  VALUES
    ('std_hotel_reception', 'موظف استقبال', 'Front desk', ARRAY[
      'branches.view', 'hotel.rooms.view', 'hotel.reservations.view',
      'hotel.reservations.manage', 'hotel.collect', 'hotel.housekeeping',
      'sales.customers.view', 'sales.customers.manage']),
    ('std_housekeeping', 'مشرف نظافة', 'Housekeeping', ARRAY[
      'branches.view', 'hotel.rooms.view', 'hotel.housekeeping'])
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

-- The auditor role reads everything, but companies made before today stored its list without it.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r CROSS JOIN unnest(ARRAY['hotel.rooms.view', 'hotel.reservations.view']) k
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
