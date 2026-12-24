-- A ready role for whoever receives devices at a repair shop, and the accountant sees what each
-- repair order earns (apps/api/src/authz/preset-roles.ts). A company's own role with the same key
-- is left as it is, and a deleted accountant role does not come back.
-- Forced RLS hides every row from the owner, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

WITH added AS (
  INSERT INTO "roles" ("id", "tenant_id", "key", "name_ar", "name_en", "is_system", "created_at", "updated_at")
  SELECT gen_random_uuid(), o."tenant_id", 'std_reception', 'استقبال الصيانة',
         'Maintenance reception', false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    FROM "roles" o
   WHERE o."key" = 'owner' AND o."is_system"
  ON CONFLICT ("tenant_id", "key") DO NOTHING
  RETURNING "id", "tenant_id"
)
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT a."tenant_id", a."id", k
  FROM added a
 CROSS JOIN unnest(ARRAY[
   'maintenance.orders.report',
   'maintenance.orders.view',
   'maintenance.orders.manage',
   'maintenance.equipment.view',
   'maintenance.equipment.manage',
   'company.settings.view',
   'branches.view',
   'sales.customers.view',
   'sales.customers.manage',
   'sales.invoices.view',
   'sales.invoices.create',
   'sales.invoices.post',
   'sales.receipts.view',
   'sales.receipts.create',
   'inventory.items.view',
   'inventory.warehouses.view'
 ]) k;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r
 CROSS JOIN unnest(ARRAY[
   'maintenance.orders.view',
   'maintenance.costs.view'
 ]) k
 WHERE r."key" = 'std_accountant' AND NOT r."is_system"
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
