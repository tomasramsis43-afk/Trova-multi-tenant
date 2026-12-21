// Every screen the app has, and who may see it. The dock, its module panels and the
// Ctrl K search are all built from this list. The server still checks every call:
// hiding a screen here is for clarity, not for security (docs/AUTHORIZATION.md).

export interface Access {
  companyId: string;
  company: {
    legalName: string;
    tradeName: string | null;
    countryCode: string;
    baseCurrency: string;
  };
  isOwner: boolean;
  mfaSetupRequired: boolean;
  permissions: string[];
  modules: string[];
  subscription: { status: string; writable: boolean; trialEndsAt: string | null };
}

export type GroupId = 'home' | 'pos' | 'accounting' | 'approvals' | 'settings' | 'account';

export interface Screen {
  id: string;
  title: string;
  href: string;
  group: GroupId;
  /** Shown when the user has any of these permissions. None: everyone in the company. */
  anyOf?: string[];
  /** The company must have this module switched on. */
  module?: string;
  /** Extra words people may type in Ctrl K. */
  keywords?: string[];
  /** A "create" shortcut rather than a list. */
  create?: boolean;
}

export const SCREENS: readonly Screen[] = [
  {
    id: 'home',
    title: 'الرئيسية',
    href: '/',
    group: 'home',
    keywords: ['لوحة التحكم', 'dashboard'],
  },
  {
    id: 'notifications',
    title: 'الإشعارات',
    href: '/notifications',
    group: 'home',
    keywords: ['تنبيهات', 'notifications'],
  },
  {
    id: 'cashier',
    title: 'الكاشير',
    href: '/pos',
    group: 'pos',
    anyOf: ['pos.sales.create'],
    module: 'pos',
    keywords: ['نقطة البيع', 'بيع', 'pos'],
  },
  {
    id: 'accounts',
    title: 'دليل الحسابات',
    href: '/accounting/accounts',
    group: 'accounting',
    anyOf: ['accounting.accounts.view'],
    module: 'accounting',
    keywords: ['الحسابات', 'شجرة الحسابات', 'chart of accounts'],
  },
  {
    id: 'journal',
    title: 'قيود اليومية',
    href: '/accounting/journal',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['القيود', 'يومية', 'journal'],
  },
  {
    id: 'journal-new',
    title: 'قيد جديد',
    href: '/accounting/journal/new',
    group: 'accounting',
    anyOf: ['accounting.journal.create'],
    module: 'accounting',
    keywords: ['إضافة قيد', 'new entry'],
    create: true,
  },
  {
    id: 'periods',
    title: 'السنوات والفترات',
    href: '/accounting/periods',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['الفترات المالية', 'إقفال', 'السنة المالية', 'periods'],
  },
  {
    id: 'reports',
    title: 'التقارير المالية',
    href: '/accounting/reports',
    group: 'accounting',
    anyOf: ['accounting.reports.view'],
    module: 'accounting',
    keywords: ['ميزان المراجعة', 'دفتر الأستاذ', 'قائمة الدخل', 'الميزانية', 'reports'],
  },
  {
    id: 'approvals',
    title: 'صندوق الموافقات',
    href: '/approvals',
    group: 'approvals',
    keywords: ['الموافقات', 'اعتماد', 'approvals'],
  },
  {
    id: 'members',
    title: 'المستخدمون والدعوات',
    href: '/settings/members',
    group: 'settings',
    anyOf: ['members.view'],
    keywords: ['الموظفين', 'دعوة', 'users', 'members'],
  },
  {
    id: 'roles',
    title: 'الأدوار والصلاحيات',
    href: '/settings/roles',
    group: 'settings',
    anyOf: ['roles.view'],
    keywords: ['صلاحيات', 'roles'],
  },
  {
    id: 'company',
    title: 'بيانات الشركة',
    href: '/settings/company',
    group: 'settings',
    anyOf: ['company.settings.view'],
    keywords: ['الشركة', 'الرقم الضريبي', 'السجل التجاري', 'company'],
  },
  {
    id: 'branches',
    title: 'الفروع',
    href: '/settings/branches',
    group: 'settings',
    anyOf: ['branches.view'],
    keywords: ['فرع', 'branches'],
  },
  {
    id: 'subscription',
    title: 'الاشتراك',
    href: '/settings/subscription',
    group: 'settings',
    anyOf: ['company.settings.view'],
    keywords: ['الباقة', 'الوحدات', 'الفوترة', 'subscription', 'plan'],
  },
  {
    id: 'audit',
    title: 'سجل التدقيق',
    href: '/settings/audit',
    group: 'settings',
    anyOf: ['audit.view'],
    keywords: ['سجل', 'تدقيق', 'audit'],
  },
  {
    id: 'approval-policies',
    title: 'سياسات الموافقة',
    href: '/settings/approval-policies',
    group: 'settings',
    anyOf: ['approvals.policies.view'],
    keywords: ['موافقات', 'مستويات الاعتماد', 'policies'],
  },
  {
    id: 'security',
    title: 'الأمان والأجهزة',
    href: '/account/security',
    group: 'account',
    keywords: ['التحقق بخطوتين', 'كلمة المرور', 'الجلسات', 'mfa'],
  },
];

export interface Group {
  id: GroupId;
  title: string;
  hint: string;
  /** Alt + number opens the group's panel. */
  key: string;
}

export const GROUPS: readonly Group[] = [
  { id: 'home', title: 'الرئيسية', hint: '', key: 'Alt 1' },
  { id: 'pos', title: 'نقطة البيع', hint: 'شاشة الكاشير', key: 'Alt 2' },
  { id: 'accounting', title: 'المحاسبة', hint: 'القيود والتقارير المالية', key: 'Alt 3' },
  { id: 'approvals', title: 'الموافقات', hint: 'المستندات بانتظار قرارك', key: 'Alt 4' },
  { id: 'settings', title: 'الإعدادات', hint: 'الشركة والمستخدمون والاشتراك', key: 'Alt 5' },
];

export function canSee(screen: Screen, access: Access | null): boolean {
  if (screen.group === 'account') return true;
  if (!access) return false;
  if (screen.module && !access.modules.includes(screen.module)) return false;
  if (screen.anyOf && !screen.anyOf.some((p) => access.permissions.includes(p))) return false;
  return true;
}

export function visibleScreens(
  access: Access | null,
  screens: readonly Screen[] = SCREENS,
): Screen[] {
  return screens.filter((s) => canSee(s, access));
}

export interface DockGroup extends Group {
  screens: Screen[];
}

/** Groups that have at least one screen this user can open, in dock order. */
export function dockGroups(
  access: Access | null,
  screens: readonly Screen[] = SCREENS,
): DockGroup[] {
  const visible = visibleScreens(access, screens);
  return GROUPS.map((g) => ({ ...g, screens: visible.filter((s) => s.group === g.id) })).filter(
    (g) => g.id === 'home' || g.screens.length > 0,
  );
}

/** Folds Arabic spelling variants and case so a search matches what people type. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // harakat
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function searchScreens(query: string, screens: Screen[]): Screen[] {
  const q = normalize(query);
  if (!q) return screens;
  const words = q.split(' ');
  return screens.filter((s) => {
    const hay = normalize([s.title, ...(s.keywords ?? [])].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

/** Which group a path belongs to, for the dock's "current" mark. */
export function groupOfPath(path: string, screens: readonly Screen[] = SCREENS): GroupId | null {
  let best: Screen | null = null;
  for (const s of screens) {
    const match = s.href === '/' ? path === '/' : path === s.href || path.startsWith(`${s.href}/`);
    if (match && (!best || s.href.length > best.href.length)) best = s;
  }
  return best?.group ?? null;
}

/** Only same-site paths may be used after sign-in, so a link cannot send people elsewhere. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  return next;
}

/** Owners hold every permission; everyone else needs it listed. */
export function can(access: Access, permission: string): boolean {
  return access.isOwner || access.permissions.includes(permission);
}
