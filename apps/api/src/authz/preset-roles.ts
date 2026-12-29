// Ready roles every company starts with (docs/AUTHORIZATION.md §3). They are ordinary
// roles: the owner edits or deletes them. A later change here reaches new companies only;
// existing ones were given this list once by the `preset_roles` migration.
// Salaries (`payroll.*`) belong to HR alone, besides the owner.

export interface PresetRole {
  key: string;
  nameAr: string;
  nameEn: string;
  /** Listed while the company has any of these apps, or while someone holds the role. */
  modules: readonly string[];
  permissions: readonly string[];
}

const keys = (prefix: string, ...actions: string[]) => actions.map((a) => `${prefix}.${a}`);

export const PRESET_ROLES: readonly PresetRole[] = [
  {
    key: 'std_accountant',
    nameAr: 'محاسب',
    nameEn: 'Accountant',
    modules: ['accounting'],
    permissions: [
      'company.settings.view',
      'branches.view',
      ...keys('accounting.accounts', 'view', 'manage'),
      ...keys('accounting.journal', 'view', 'create', 'post', 'reverse'),
      'accounting.periods.manage',
      'accounting.period.post_soft_closed',
      'accounting.reports.view',
      ...keys('sales.customers', 'view', 'manage'),
      ...keys('sales.invoices', 'view', 'create', 'post'),
      ...keys('sales.receipts', 'view', 'create', 'reverse'),
      ...keys('purchases.suppliers', 'view', 'manage'),
      'purchases.orders.view',
      'purchases.receipts.view',
      ...keys('purchases.invoices', 'view', 'create', 'post'),
      ...keys('purchases.payments', 'view', 'create', 'reverse'),
      'inventory.items.view',
      'inventory.warehouses.view',
      'inventory.stock.view',
      ...keys('inventory.adjustments', 'view', 'post'),
      'inventory.counts.view',
      ...keys('fixed_assets.assets', 'view', 'manage', 'dispose'),
      ...keys('fixed_assets.depreciation', 'run', 'reverse'),
      ...keys('e_invoicing.documents', 'view', 'send'),
      // To put purchases and expenses on a project and see what it earns (owner's decision).
      ...keys('projects.projects', 'view', 'view_all'),
      'projects.finance.view',
      // What each repair order cost and earned.
      'maintenance.orders.view',
      'maintenance.costs.view',
    ],
  },
  {
    key: 'std_hr',
    nameAr: 'موارد بشرية',
    nameEn: 'Human resources',
    modules: ['hr', 'payroll'],
    permissions: [
      'branches.view',
      ...keys('hr.employees', 'view', 'manage'),
      ...keys('payroll.runs', 'view', 'manage', 'post'),
      // Paying a payroll or an advance picks the cash or bank account.
      'accounting.accounts.view',
    ],
  },
  {
    key: 'std_cashier',
    nameAr: 'كاشير',
    nameEn: 'Cashier',
    modules: ['pos'],
    permissions: ['pos.sales.create'],
  },
  {
    key: 'std_pharmacist',
    nameAr: 'صيدلي',
    nameEn: 'Pharmacist',
    modules: ['pharmacy'],
    permissions: [
      'branches.view',
      'pos.sales.create',
      ...keys('pharmacy.drugs', 'view', 'manage'),
      'pharmacy.insurance.sell',
      ...keys('inventory.items', 'view', 'manage'),
      'inventory.stock.view',
    ],
  },
  {
    key: 'std_property_manager',
    nameAr: 'مسؤول عقارات',
    nameEn: 'Property manager',
    modules: ['real_estate'],
    permissions: [
      'branches.view',
      ...keys('realestate.properties', 'view', 'manage'),
      ...keys('realestate.leases', 'view', 'manage'),
      'realestate.collect',
      'realestate.payouts',
      ...keys('realestate.sales', 'view', 'manage'),
      ...keys('sales.customers', 'view', 'manage'),
    ],
  },
  {
    key: 'std_hotel_reception',
    nameAr: 'موظف استقبال',
    nameEn: 'Front desk',
    modules: ['hotel'],
    permissions: [
      'branches.view',
      'hotel.rooms.view',
      ...keys('hotel.reservations', 'view', 'manage'),
      'hotel.collect',
      'hotel.housekeeping',
      ...keys('sales.customers', 'view', 'manage'),
    ],
  },
  {
    key: 'std_housekeeping',
    nameAr: 'مشرف نظافة',
    nameEn: 'Housekeeping',
    modules: ['hotel'],
    permissions: ['branches.view', 'hotel.rooms.view', 'hotel.housekeeping'],
  },
  {
    key: 'std_storekeeper',
    nameAr: 'أمين مخزن',
    nameEn: 'Storekeeper',
    modules: ['inventory'],
    permissions: [
      ...keys('inventory.items', 'view', 'manage'),
      'inventory.warehouses.view',
      'inventory.stock.view',
      ...keys('inventory.adjustments', 'view', 'create'),
      ...keys('inventory.counts', 'view', 'manage'),
      'inventory.transfers.create',
      'purchases.orders.view',
      ...keys('purchases.receipts', 'view', 'create', 'post'),
    ],
  },
  {
    key: 'std_sales',
    nameAr: 'بائع',
    nameEn: 'Salesperson',
    modules: ['sales', 'crm'],
    permissions: [
      ...keys('sales.customers', 'view', 'manage'),
      ...keys('sales.invoices', 'view', 'create'),
      'inventory.items.view',
      'inventory.warehouses.view',
      ...keys('crm.leads', 'view', 'manage'),
    ],
  },
  {
    key: 'std_purchasing',
    nameAr: 'مسؤول مشتريات',
    nameEn: 'Purchasing officer',
    modules: ['purchases'],
    permissions: [
      ...keys('purchases.suppliers', 'view', 'manage'),
      ...keys('purchases.requests', 'view', 'create'),
      ...keys('purchases.orders', 'view', 'create', 'confirm'),
      'purchases.receipts.view',
      ...keys('purchases.invoices', 'view', 'create'),
      'inventory.items.view',
      'inventory.warehouses.view',
    ],
  },
  {
    key: 'std_waiter',
    nameAr: 'ويتر',
    nameEn: 'Waiter',
    modules: ['restaurant'],
    permissions: [...keys('restaurant.orders', 'view', 'manage')],
  },
  {
    key: 'std_kitchen',
    nameAr: 'المطبخ',
    nameEn: 'Kitchen',
    modules: ['restaurant'],
    permissions: ['restaurant.kitchen.manage'],
  },
  {
    key: 'std_production',
    nameAr: 'مسؤول إنتاج',
    nameEn: 'Production supervisor',
    modules: ['manufacturing'],
    permissions: [
      ...keys('manufacturing.recipes', 'view', 'manage'),
      ...keys('manufacturing.orders', 'view', 'manage'),
      'inventory.items.view',
      'inventory.warehouses.view',
      'inventory.stock.view',
    ],
  },
  {
    key: 'std_technician',
    nameAr: 'فني صيانة',
    nameEn: 'Maintenance technician',
    modules: ['maintenance'],
    permissions: [
      // Without view or manage, a technician sees only what they reported or were given.
      'maintenance.orders.report',
      'maintenance.parts.issue',
      'maintenance.equipment.view',
    ],
  },
  {
    key: 'std_project_manager',
    nameAr: 'مدير مشاريع',
    nameEn: 'Project manager',
    modules: ['projects'],
    permissions: [
      ...keys('projects.projects', 'view', 'view_all', 'manage'),
      'projects.tasks.manage',
      ...keys('projects.time', 'log', 'manage'),
      // No `projects.finance.view`: project costs include payroll.
      'sales.customers.view',
    ],
  },
  {
    key: 'std_team_member',
    nameAr: 'عضو فريق مشروع',
    nameEn: 'Project team member',
    modules: ['projects'],
    permissions: ['projects.projects.view', 'projects.time.log'],
  },
  {
    key: 'std_marketing',
    nameAr: 'مسؤول تسويق',
    nameEn: 'Marketing officer',
    modules: ['marketing'],
    permissions: [...keys('marketing.campaigns', 'view', 'manage', 'send')],
  },
  {
    key: 'std_online',
    nameAr: 'مسؤول المتجر والموقع',
    nameEn: 'Online shop and website officer',
    modules: ['shop', 'website'],
    permissions: [
      ...keys('shop.orders', 'view', 'manage'),
      'shop.products.manage',
      ...keys('website.site', 'view', 'manage'),
      'website.messages.manage',
    ],
  },
  {
    key: 'std_reception',
    nameAr: 'استقبال الصيانة',
    nameEn: 'Maintenance reception',
    modules: ['maintenance'],
    permissions: [
      // Takes devices in, gives them to a technician, and hands them over paid.
      ...keys('maintenance.orders', 'report', 'view', 'manage'),
      ...keys('maintenance.equipment', 'view', 'manage'),
      'company.settings.view',
      'branches.view',
      ...keys('sales.customers', 'view', 'manage'),
      ...keys('sales.invoices', 'view', 'create', 'post'),
      ...keys('sales.receipts', 'view', 'create'),
      'inventory.items.view',
      'inventory.warehouses.view',
    ],
  },
  {
    key: 'std_doctor',
    nameAr: 'طبيب',
    nameEn: 'Doctor',
    modules: ['clinic'],
    permissions: [
      'branches.view',
      ...keys('clinic.patients', 'view', 'manage'),
      ...keys('clinic.appointments', 'view', 'manage'),
      ...keys('clinic.records', 'view', 'write'),
      'clinic.inpatient.manage',
      'clinic.nursing.write',
    ],
  },
  {
    key: 'std_clinic_reception',
    nameAr: 'استقبال العيادة',
    nameEn: 'Clinic reception',
    modules: ['clinic'],
    permissions: [
      'branches.view',
      ...keys('clinic.patients', 'view', 'manage'),
      ...keys('clinic.appointments', 'view', 'manage'),
      'clinic.billing.collect',
      'clinic.inpatient.manage',
    ],
  },
  {
    key: 'std_lab_tech',
    nameAr: 'فني معمل وأشعة',
    nameEn: 'Lab and imaging technician',
    modules: ['clinic'],
    permissions: ['branches.view', 'clinic.lab.manage'],
  },
  {
    key: 'std_sales_rep',
    nameAr: 'مندوب مبيعات',
    nameEn: 'Sales rep',
    modules: ['distribution'],
    permissions: ['branches.view', 'distribution.route.work'],
  },
  {
    key: 'std_distribution_supervisor',
    nameAr: 'مشرف توزيع',
    nameEn: 'Distribution supervisor',
    modules: ['distribution'],
    permissions: [
      'branches.view',
      'distribution.setup.manage',
      'distribution.visits.view',
      'distribution.load.manage',
      'distribution.settle.manage',
      ...keys('sales.customers', 'view', 'manage'),
      'inventory.stock.view',
    ],
  },
  {
    key: 'std_nurse',
    nameAr: 'تمريض',
    nameEn: 'Nurse',
    modules: ['clinic'],
    permissions: [
      'branches.view',
      'clinic.patients.view',
      'clinic.records.view',
      'clinic.inpatient.manage',
      'clinic.nursing.write',
    ],
  },
];
