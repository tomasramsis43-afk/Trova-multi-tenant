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
    permissions: PERMISSIONS.filter((p) => p.key.endsWith('.view')).map((p) => p.key),
  },
] as const;
