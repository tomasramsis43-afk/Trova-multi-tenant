// Permission catalogue (docs/AUTHORIZATION.md). Key = module.resource.action.
// Modules add their own keys here when they land; roles store keys only.

export interface PermissionDef {
  key: string;
  module: string;
  nameAr: string;
  nameEn: string;
}

export const PERMISSIONS: readonly PermissionDef[] = [
  {
    key: 'company.settings.view',
    module: 'core',
    nameAr: 'عرض إعدادات الشركة',
    nameEn: 'View company settings',
  },
  {
    key: 'company.settings.manage',
    module: 'core',
    nameAr: 'تعديل إعدادات الشركة',
    nameEn: 'Manage company settings',
  },
  { key: 'branches.view', module: 'core', nameAr: 'عرض الفروع', nameEn: 'View branches' },
  { key: 'branches.manage', module: 'core', nameAr: 'إدارة الفروع', nameEn: 'Manage branches' },
  { key: 'members.view', module: 'core', nameAr: 'عرض المستخدمين', nameEn: 'View members' },
  { key: 'members.invite', module: 'core', nameAr: 'دعوة مستخدمين', nameEn: 'Invite members' },
  {
    key: 'members.manage',
    module: 'core',
    nameAr: 'إدارة المستخدمين وأدوارهم',
    nameEn: 'Manage members and their roles',
  },
  { key: 'roles.view', module: 'core', nameAr: 'عرض الأدوار', nameEn: 'View roles' },
  { key: 'roles.manage', module: 'core', nameAr: 'إدارة الأدوار', nameEn: 'Manage roles' },
  { key: 'audit.view', module: 'core', nameAr: 'عرض سجل التدقيق', nameEn: 'View audit log' },
  {
    key: 'approvals.policies.view',
    module: 'core',
    nameAr: 'عرض سياسات الموافقة',
    nameEn: 'View approval policies',
  },
  {
    key: 'approvals.policies.manage',
    module: 'core',
    nameAr: 'إدارة سياسات الموافقة',
    nameEn: 'Manage approval policies',
  },
  {
    key: 'approvals.requests.view',
    module: 'core',
    nameAr: 'عرض كل طلبات الموافقة',
    nameEn: 'View all approval requests',
  },
  {
    key: 'accounting.accounts.view',
    module: 'accounting',
    nameAr: 'عرض دليل الحسابات',
    nameEn: 'View chart of accounts',
  },
  {
    key: 'accounting.accounts.manage',
    module: 'accounting',
    nameAr: 'إدارة دليل الحسابات ومراكز التكلفة',
    nameEn: 'Manage chart of accounts and cost centers',
  },
  {
    key: 'accounting.journal.view',
    module: 'accounting',
    nameAr: 'عرض القيود',
    nameEn: 'View journal entries',
  },
  {
    key: 'accounting.journal.create',
    module: 'accounting',
    nameAr: 'إنشاء مسودات القيود',
    nameEn: 'Create draft journal entries',
  },
  {
    key: 'accounting.journal.post',
    module: 'accounting',
    nameAr: 'ترحيل القيود',
    nameEn: 'Post journal entries',
  },
  {
    key: 'accounting.journal.reverse',
    module: 'accounting',
    nameAr: 'عكس القيود المرحلة',
    nameEn: 'Reverse posted entries',
  },
  {
    key: 'accounting.journal.control',
    module: 'accounting',
    nameAr: 'قيود يدوية على حسابات التحكم',
    nameEn: 'Manual lines on control accounts',
  },
  {
    key: 'accounting.periods.manage',
    module: 'accounting',
    nameAr: 'إدارة السنوات والفترات المالية',
    nameEn: 'Manage fiscal years and periods',
  },
  {
    key: 'accounting.period.post_soft_closed',
    module: 'accounting',
    nameAr: 'الترحيل في فترة مقفلة مبدئيًا',
    nameEn: 'Post in a soft-closed period',
  },
  {
    key: 'accounting.reports.view',
    module: 'accounting',
    nameAr: 'عرض التقارير المحاسبية',
    nameEn: 'View accounting reports',
  },
  {
    key: 'inventory.items.view',
    module: 'inventory',
    nameAr: 'عرض الأصناف',
    nameEn: 'View items',
  },
  {
    key: 'inventory.items.manage',
    module: 'inventory',
    nameAr: 'إدارة الأصناف',
    nameEn: 'Manage items',
  },
  {
    key: 'inventory.warehouses.view',
    module: 'inventory',
    nameAr: 'عرض المستودعات',
    nameEn: 'View warehouses',
  },
  {
    key: 'inventory.warehouses.manage',
    module: 'inventory',
    nameAr: 'إدارة المستودعات',
    nameEn: 'Manage warehouses',
  },
  {
    key: 'inventory.stock.view',
    module: 'inventory',
    nameAr: 'عرض أرصدة المخزون وحركاته',
    nameEn: 'View stock balances and moves',
  },
  {
    key: 'sales.customers.view',
    module: 'sales',
    nameAr: 'عرض العملاء',
    nameEn: 'View customers',
  },
  {
    key: 'sales.customers.manage',
    module: 'sales',
    nameAr: 'إدارة العملاء',
    nameEn: 'Manage customers',
  },
  {
    key: 'sales.invoices.view',
    module: 'sales',
    nameAr: 'عرض فواتير المبيعات',
    nameEn: 'View sales invoices',
  },
  {
    key: 'sales.invoices.create',
    module: 'sales',
    nameAr: 'إنشاء فواتير المبيعات والإشعارات الدائنة',
    nameEn: 'Create sales invoices and credit notes',
  },
  {
    key: 'sales.invoices.post',
    module: 'sales',
    nameAr: 'ترحيل فواتير المبيعات',
    nameEn: 'Post sales invoices',
  },
  {
    key: 'sales.receipts.view',
    module: 'sales',
    nameAr: 'عرض سندات القبض',
    nameEn: 'View customer receipts',
  },
  {
    key: 'sales.receipts.create',
    module: 'sales',
    nameAr: 'تسجيل سندات القبض',
    nameEn: 'Record customer receipts',
  },
  {
    key: 'sales.receipts.reverse',
    module: 'sales',
    nameAr: 'عكس سندات القبض',
    nameEn: 'Reverse customer receipts',
  },
  {
    key: 'sales.settings.manage',
    module: 'sales',
    nameAr: 'إعدادات المبيعات والضريبة',
    nameEn: 'Sales and tax settings',
  },
  {
    key: 'crm.leads.view',
    module: 'crm',
    nameAr: 'عرض العملاء المحتملين والمتابعات',
    nameEn: 'View opportunities and follow-ups',
  },
  {
    key: 'crm.leads.manage',
    module: 'crm',
    nameAr: 'إدارة العملاء المحتملين والمتابعات',
    nameEn: 'Manage opportunities and follow-ups',
  },
  {
    key: 'crm.settings.manage',
    module: 'crm',
    nameAr: 'تعديل مراحل البيع',
    nameEn: 'Edit sales stages',
  },
  {
    key: 'purchases.suppliers.view',
    module: 'purchases',
    nameAr: 'عرض الموردين',
    nameEn: 'View suppliers',
  },
  {
    key: 'purchases.suppliers.manage',
    module: 'purchases',
    nameAr: 'إدارة الموردين',
    nameEn: 'Manage suppliers',
  },
  {
    key: 'purchases.orders.view',
    module: 'purchases',
    nameAr: 'عرض أوامر الشراء',
    nameEn: 'View purchase orders',
  },
  {
    key: 'purchases.orders.create',
    module: 'purchases',
    nameAr: 'إنشاء أوامر الشراء',
    nameEn: 'Create purchase orders',
  },
  {
    key: 'purchases.orders.confirm',
    module: 'purchases',
    nameAr: 'تأكيد أوامر الشراء وإلغاؤها وإقفالها',
    nameEn: 'Confirm, cancel and close purchase orders',
  },
  {
    key: 'purchases.receipts.view',
    module: 'purchases',
    nameAr: 'عرض سندات استلام البضاعة',
    nameEn: 'View goods receipts',
  },
  {
    key: 'purchases.receipts.create',
    module: 'purchases',
    nameAr: 'إنشاء سندات استلام البضاعة',
    nameEn: 'Create goods receipts',
  },
  {
    key: 'purchases.receipts.post',
    module: 'purchases',
    nameAr: 'ترحيل سندات استلام البضاعة وعكسها',
    nameEn: 'Post and reverse goods receipts',
  },
  {
    key: 'purchases.invoices.view',
    module: 'purchases',
    nameAr: 'عرض فواتير الشراء',
    nameEn: 'View purchase invoices',
  },
  {
    key: 'purchases.invoices.create',
    module: 'purchases',
    nameAr: 'إنشاء فواتير الشراء',
    nameEn: 'Create purchase invoices',
  },
  {
    key: 'purchases.invoices.post',
    module: 'purchases',
    nameAr: 'ترحيل فواتير الشراء',
    nameEn: 'Post purchase invoices',
  },
  {
    key: 'purchases.settings.manage',
    module: 'purchases',
    nameAr: 'إعدادات المشتريات',
    nameEn: 'Purchase settings',
  },
  {
    key: 'purchases.payments.view',
    module: 'purchases',
    nameAr: 'عرض سندات الصرف',
    nameEn: 'View supplier payments',
  },
  {
    key: 'purchases.payments.create',
    module: 'purchases',
    nameAr: 'تسجيل سندات الصرف',
    nameEn: 'Record supplier payments',
  },
  {
    key: 'purchases.payments.reverse',
    module: 'purchases',
    nameAr: 'عكس سندات الصرف',
    nameEn: 'Reverse supplier payments',
  },
  {
    key: 'fixed_assets.assets.view',
    module: 'fixed_assets',
    nameAr: 'عرض الأصول الثابتة',
    nameEn: 'View fixed assets',
  },
  {
    key: 'fixed_assets.assets.manage',
    module: 'fixed_assets',
    nameAr: 'إدارة الأصول الثابتة وفئاتها',
    nameEn: 'Manage fixed assets and categories',
  },
  {
    key: 'fixed_assets.assets.dispose',
    module: 'fixed_assets',
    nameAr: 'استبعاد وبيع الأصول',
    nameEn: 'Dispose of assets',
  },
  {
    key: 'fixed_assets.assets.reverse_disposal',
    module: 'fixed_assets',
    nameAr: 'عكس استبعاد الأصول',
    nameEn: 'Reverse asset disposals',
  },
  {
    key: 'fixed_assets.depreciation.run',
    module: 'fixed_assets',
    nameAr: 'تشغيل الإهلاك',
    nameEn: 'Run depreciation',
  },
  {
    key: 'fixed_assets.depreciation.reverse',
    module: 'fixed_assets',
    nameAr: 'عكس الإهلاك',
    nameEn: 'Reverse depreciation',
  },
  {
    key: 'hr.employees.view',
    module: 'hr',
    nameAr: 'عرض الموظفين والإجازات',
    nameEn: 'View employees and leave',
  },
  {
    key: 'hr.employees.manage',
    module: 'hr',
    nameAr: 'إدارة الموظفين والإجازات',
    nameEn: 'Manage employees and leave',
  },
  {
    key: 'payroll.runs.view',
    module: 'payroll',
    nameAr: 'عرض الرواتب والسلف ومسيرات الرواتب',
    nameEn: 'View salaries, advances and payrolls',
  },
  {
    key: 'payroll.runs.manage',
    module: 'payroll',
    nameAr: 'تعديل الرواتب وإعداد مسيرات الرواتب',
    nameEn: 'Edit salaries and prepare payrolls',
  },
  {
    key: 'payroll.runs.post',
    module: 'payroll',
    nameAr: 'ترحيل الرواتب وصرفها وعكسها، وصرف السلف',
    nameEn: 'Post, pay and reverse payrolls, and pay advances',
  },
  {
    key: 'payroll.settings.manage',
    module: 'payroll',
    nameAr: 'حسابات الرواتب',
    nameEn: 'Payroll accounts',
  },
  {
    key: 'projects.projects.view',
    module: 'projects',
    nameAr: 'عرض المشاريع والمهام',
    nameEn: 'View projects and tasks',
  },
  {
    key: 'projects.projects.manage',
    module: 'projects',
    nameAr: 'إنشاء المشاريع وتعديلها',
    nameEn: 'Create and edit projects',
  },
  {
    key: 'projects.tasks.manage',
    module: 'projects',
    nameAr: 'إدارة المهام',
    nameEn: 'Manage tasks',
  },
  {
    key: 'projects.time.log',
    module: 'projects',
    nameAr: 'تسجيل ساعات عملي',
    nameEn: 'Log my own hours',
  },
  {
    key: 'projects.time.manage',
    module: 'projects',
    nameAr: 'تعديل ساعات الفريق',
    nameEn: "Edit the team's hours",
  },
  {
    key: 'projects.finance.view',
    module: 'projects',
    nameAr: 'عرض قيمة المشروع وتكلفته وربحه',
    nameEn: 'View project value, cost and profit',
  },
  {
    key: 'pos.devices.manage',
    module: 'pos',
    nameAr: 'إدارة أجهزة نقاط البيع',
    nameEn: 'Manage POS devices',
  },
  {
    key: 'pos.sales.create',
    module: 'pos',
    nameAr: 'البيع وفتح وإغلاق الوردية',
    nameEn: 'Sell and run shifts',
  },
  {
    key: 'pos.sales.view',
    module: 'pos',
    nameAr: 'عرض مبيعات نقاط البيع',
    nameEn: 'View POS sales',
  },
  {
    key: 'inventory.adjustments.view',
    module: 'inventory',
    nameAr: 'عرض تسويات المخزون',
    nameEn: 'View stock adjustments',
  },
  {
    key: 'inventory.adjustments.create',
    module: 'inventory',
    nameAr: 'إنشاء تسويات المخزون',
    nameEn: 'Create stock adjustments',
  },
  {
    key: 'inventory.adjustments.post',
    module: 'inventory',
    nameAr: 'ترحيل تسويات المخزون',
    nameEn: 'Post stock adjustments',
  },
  {
    key: 'inventory.counts.view',
    module: 'inventory',
    nameAr: 'عرض جرد المخزون',
    nameEn: 'View stock counts',
  },
  {
    key: 'inventory.counts.manage',
    module: 'inventory',
    nameAr: 'إجراء جرد المخزون',
    nameEn: 'Run stock counts',
  },
  {
    key: 'inventory.transfers.create',
    module: 'inventory',
    nameAr: 'تحويل المخزون بين المستودعات',
    nameEn: 'Transfer stock between warehouses',
  },
  {
    key: 'inventory.settings.manage',
    module: 'inventory',
    nameAr: 'إعدادات المخزون (طريقة التكلفة والرصيد السالب)',
    nameEn: 'Inventory settings (costing method, negative stock)',
  },
  {
    key: 'e_invoicing.documents.view',
    module: 'e_invoicing',
    nameAr: 'عرض الفواتير الإلكترونية',
    nameEn: 'View e-invoices',
  },
  {
    key: 'e_invoicing.documents.send',
    module: 'e_invoicing',
    nameAr: 'إعادة إرسال الفواتير الإلكترونية',
    nameEn: 'Send e-invoices again',
  },
  {
    key: 'e_invoicing.settings.manage',
    module: 'e_invoicing',
    nameAr: 'ربط الفوترة الإلكترونية وتشغيلها',
    nameEn: 'Connect and switch e-invoicing',
  },
] as const;

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((p) => p.key));

export const OWNER_ROLE = 'owner';

/** System roles created with every company. The owner role always holds every permission. */
export const SYSTEM_ROLES = [
  { key: OWNER_ROLE, nameAr: 'مدير الشركة', nameEn: 'Company owner', permissions: [] as string[] },
  {
    key: 'auditor',
    nameAr: 'مراجع',
    nameEn: 'Auditor',
    // Reads everything but what each person earns: the owner gives that out on purpose.
    permissions: PERMISSIONS.map((p) => p.key).filter(
      (k) => k.endsWith('.view') && k !== 'payroll.runs.view',
    ),
  },
] as const;
