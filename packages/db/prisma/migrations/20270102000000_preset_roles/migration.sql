-- Ready roles for companies made before today (apps/api/src/authz/preset-roles.ts). Added once:
-- a company's own role with the same key is left as it is, and a deleted one does not come back.
-- Forced RLS hides every row from the owner, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

WITH preset ("ord", "key", "name_ar", "name_en", "permissions") AS (
  VALUES
      (0, 'std_accountant', 'محاسب', 'Accountant', ARRAY[
        'company.settings.view',
        'branches.view',
        'accounting.accounts.view',
        'accounting.accounts.manage',
        'accounting.journal.view',
        'accounting.journal.create',
        'accounting.journal.post',
        'accounting.journal.reverse',
        'accounting.periods.manage',
        'accounting.period.post_soft_closed',
        'accounting.reports.view',
        'sales.customers.view',
        'sales.customers.manage',
        'sales.invoices.view',
        'sales.invoices.create',
        'sales.invoices.post',
        'sales.receipts.view',
        'sales.receipts.create',
        'sales.receipts.reverse',
        'purchases.suppliers.view',
        'purchases.suppliers.manage',
        'purchases.orders.view',
        'purchases.receipts.view',
        'purchases.invoices.view',
        'purchases.invoices.create',
        'purchases.invoices.post',
        'purchases.payments.view',
        'purchases.payments.create',
        'purchases.payments.reverse',
        'inventory.items.view',
        'inventory.warehouses.view',
        'inventory.stock.view',
        'inventory.adjustments.view',
        'inventory.adjustments.post',
        'inventory.counts.view',
        'fixed_assets.assets.view',
        'fixed_assets.assets.manage',
        'fixed_assets.assets.dispose',
        'fixed_assets.depreciation.run',
        'fixed_assets.depreciation.reverse',
        'e_invoicing.documents.view',
        'e_invoicing.documents.send'
      ]),
      (1, 'std_hr', 'موارد بشرية', 'Human resources', ARRAY[
        'branches.view',
        'hr.employees.view',
        'hr.employees.manage',
        'payroll.runs.view',
        'payroll.runs.manage',
        'payroll.runs.post',
        'accounting.accounts.view'
      ]),
      (2, 'std_cashier', 'كاشير', 'Cashier', ARRAY[
        'pos.sales.create'
      ]),
      (3, 'std_storekeeper', 'أمين مخزن', 'Storekeeper', ARRAY[
        'inventory.items.view',
        'inventory.items.manage',
        'inventory.warehouses.view',
        'inventory.stock.view',
        'inventory.adjustments.view',
        'inventory.adjustments.create',
        'inventory.counts.view',
        'inventory.counts.manage',
        'inventory.transfers.create',
        'purchases.orders.view',
        'purchases.receipts.view',
        'purchases.receipts.create',
        'purchases.receipts.post'
      ]),
      (4, 'std_sales', 'بائع', 'Salesperson', ARRAY[
        'sales.customers.view',
        'sales.customers.manage',
        'sales.invoices.view',
        'sales.invoices.create',
        'inventory.items.view',
        'inventory.warehouses.view',
        'crm.leads.view',
        'crm.leads.manage'
      ]),
      (5, 'std_purchasing', 'مسؤول مشتريات', 'Purchasing officer', ARRAY[
        'purchases.suppliers.view',
        'purchases.suppliers.manage',
        'purchases.requests.view',
        'purchases.requests.create',
        'purchases.orders.view',
        'purchases.orders.create',
        'purchases.orders.confirm',
        'purchases.receipts.view',
        'purchases.invoices.view',
        'purchases.invoices.create',
        'inventory.items.view',
        'inventory.warehouses.view'
      ]),
      (6, 'std_waiter', 'ويتر', 'Waiter', ARRAY[
        'restaurant.orders.view',
        'restaurant.orders.manage'
      ]),
      (7, 'std_kitchen', 'المطبخ', 'Kitchen', ARRAY[
        'restaurant.kitchen.manage'
      ]),
      (8, 'std_production', 'مسؤول إنتاج', 'Production supervisor', ARRAY[
        'manufacturing.recipes.view',
        'manufacturing.recipes.manage',
        'manufacturing.orders.view',
        'manufacturing.orders.manage',
        'inventory.items.view',
        'inventory.warehouses.view',
        'inventory.stock.view'
      ]),
      (9, 'std_technician', 'فني صيانة', 'Maintenance technician', ARRAY[
        'maintenance.orders.report',
        'maintenance.parts.issue',
        'maintenance.equipment.view'
      ]),
      (10, 'std_project_manager', 'مدير مشاريع', 'Project manager', ARRAY[
        'projects.projects.view',
        'projects.projects.view_all',
        'projects.projects.manage',
        'projects.tasks.manage',
        'projects.time.log',
        'projects.time.manage',
        'sales.customers.view'
      ]),
      (11, 'std_team_member', 'عضو فريق مشروع', 'Project team member', ARRAY[
        'projects.projects.view',
        'projects.time.log'
      ]),
      (12, 'std_marketing', 'مسؤول تسويق', 'Marketing officer', ARRAY[
        'marketing.campaigns.view',
        'marketing.campaigns.manage',
        'marketing.campaigns.send'
      ]),
      (13, 'std_online', 'مسؤول المتجر والموقع', 'Online shop and website officer', ARRAY[
        'shop.orders.view',
        'shop.orders.manage',
        'shop.products.manage',
        'website.site.view',
        'website.site.manage',
        'website.messages.manage'
      ])
),
added AS (
  INSERT INTO "roles" ("id", "tenant_id", "key", "name_ar", "name_en", "is_system", "created_at", "updated_at")
  SELECT gen_random_uuid(), o."tenant_id", p."key", p."name_ar", p."name_en", false,
         CURRENT_TIMESTAMP + p."ord" * INTERVAL '1 millisecond', CURRENT_TIMESTAMP
    FROM "roles" o CROSS JOIN preset p
   WHERE o."key" = 'owner' AND o."is_system"
  ON CONFLICT ("tenant_id", "key") DO NOTHING
  RETURNING "id", "tenant_id", "key"
)
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT a."tenant_id", a."id", k
  FROM added a
  JOIN preset p ON p."key" = a."key"
 CROSS JOIN unnest(p."permissions") k;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
