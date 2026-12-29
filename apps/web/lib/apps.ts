// The app catalogue as customers see it: what there is, how it is grouped, and which
// apps suit which line of business. Keys of ready apps are the server's module keys
// (apps/api/src/billing/modules.ts); a test keeps the two in step.
import type { IconName } from '../components/icon';

export interface AppDef {
  key: string;
  name: string;
  hint: string;
  icon: IconName;
  /** Not built yet: shown so people know it is planned, but cannot be switched on. */
  soon?: boolean;
  /** Part of the core: works whatever the company picks. */
  always?: boolean;
  /** Apps whose data this one's screens read. Switched on with it. */
  needs?: readonly string[];
}

export interface AppGroup {
  id: string;
  title: string;
  apps: readonly AppDef[];
}

export const APP_GROUPS: readonly AppGroup[] = [
  {
    id: 'finance',
    title: 'المالية',
    apps: [
      {
        key: 'accounting',
        name: 'المحاسبة',
        hint: 'الحسابات والقيود والتقارير المالية',
        icon: 'accounting',
      },
      {
        key: 'e_invoicing',
        name: 'الفوترة الإلكترونية',
        hint: 'لا تُرسل الفواتير إلا بعد الربط مع الجهة الضريبية',
        icon: 'invoice',
        needs: ['sales'],
      },
      {
        key: 'fixed_assets',
        name: 'الأصول الثابتة',
        hint: 'سجل الأصول والإهلاك',
        icon: 'building',
        needs: ['accounting'],
      },
    ],
  },
  {
    id: 'sales',
    title: 'المبيعات والعملاء',
    apps: [
      {
        key: 'sales',
        name: 'المبيعات',
        hint: 'العروض والفواتير والتحصيل',
        icon: 'sales',
        needs: ['accounting', 'inventory'],
      },
      {
        key: 'pos',
        name: 'نقاط البيع',
        hint: 'كاشير يعمل بدون إنترنت',
        icon: 'till',
        needs: ['sales'],
      },
      {
        key: 'crm',
        name: 'العملاء المحتملون',
        hint: 'متابعة الفرص حتى البيع',
        icon: 'contacts',
      },
      {
        key: 'restaurant',
        name: 'المطاعم',
        hint: 'الطاولات وطلبات المطبخ',
        icon: 'meal',
        needs: ['pos'],
      },
    ],
  },
  {
    id: 'supply',
    title: 'المخزون والتشغيل',
    apps: [
      {
        key: 'inventory',
        name: 'المخزون',
        hint: 'الأصناف والخدمات والمستودعات والجرد',
        icon: 'inventory',
        needs: ['accounting'],
      },
      {
        key: 'purchases',
        name: 'المشتريات',
        hint: 'الموردون وأوامر الشراء والفواتير',
        icon: 'purchases',
        needs: ['accounting', 'inventory'],
      },
      {
        key: 'manufacturing',
        name: 'التصنيع',
        hint: 'قوائم المكونات وأوامر الإنتاج',
        icon: 'factory',
        needs: ['accounting', 'inventory'],
      },
      {
        key: 'distribution',
        name: 'التوزيع',
        hint: 'المناديب وسياراتهم وخطوط السير',
        icon: 'truck',
        needs: ['accounting', 'inventory', 'sales'],
      },
      {
        key: 'clinic',
        name: 'العيادات والمستشفيات',
        hint: 'المرضى والأطباء والمواعيد',
        icon: 'clinic',
      },
      {
        key: 'pharmacy',
        name: 'الصيدلية',
        hint: 'الأدوية وبدائلها وتواريخ الصلاحية',
        icon: 'clinic',
        needs: ['inventory'],
      },
      {
        key: 'real_estate',
        name: 'العقارات',
        hint: 'الوحدات وعقود الإيجار وتحصيل الأقساط',
        icon: 'building',
        needs: ['sales', 'accounting'],
      },
      {
        key: 'hotel',
        name: 'الفندق',
        hint: 'الغرف والحجوزات والنزلاء',
        icon: 'building',
        needs: ['sales', 'accounting'],
      },
      {
        key: 'fleet',
        name: 'النقل وتأجير السيارات',
        hint: 'السيارات والرحلات والحجز والتأجير',
        icon: 'truck',
        needs: ['sales', 'accounting'],
      },
      {
        key: 'school',
        name: 'المدارس والتدريب',
        hint: 'الفصول والطلاب والرسوم والحضور',
        icon: 'badge',
        needs: ['sales', 'accounting'],
      },
      {
        key: 'maintenance',
        name: 'الصيانة',
        hint: 'أعطال المعدات والصيانة الدورية',
        icon: 'wrench',
      },
    ],
  },
  {
    id: 'people',
    title: 'الموظفون',
    apps: [
      {
        key: 'hr',
        name: 'الموظفون',
        hint: 'ملفات الموظفين والإجازات',
        icon: 'badge',
      },
      {
        key: 'payroll',
        name: 'الرواتب',
        hint: 'المسيرات والتأمينات والسلف وقيودها',
        icon: 'wallet',
        needs: ['hr', 'accounting'],
      },
    ],
  },
  {
    id: 'work',
    title: 'المشاريع والتنظيم',
    apps: [
      {
        key: 'approvals',
        name: 'الموافقات',
        hint: 'اعتماد المستندات بمستويات وتفويض',
        icon: 'approvals',
        always: true,
      },
      {
        key: 'projects',
        name: 'المشاريع',
        hint: 'المهام والساعات وتكلفة كل مشروع وربحه',
        icon: 'board',
      },
    ],
  },
  {
    id: 'web',
    title: 'الموقع والتسويق',
    apps: [
      { key: 'website', name: 'الموقع', hint: 'موقع تعريفي لشركتك', icon: 'globe' },
      {
        key: 'shop',
        name: 'المتجر الإلكتروني',
        hint: 'بيع مربوط بالمخزون',
        icon: 'shop',
        needs: ['website', 'sales'],
      },
      {
        key: 'marketing',
        name: 'التسويق',
        hint: 'حملات ورسائل للعملاء',
        icon: 'megaphone',
      },
    ],
  },
];

export const APPS: readonly AppDef[] = APP_GROUPS.flatMap((g) => g.apps);
export const READY: readonly AppDef[] = APPS.filter((a) => !a.soon);
const BY_KEY = new Map(APPS.map((a) => [a.key, a]));

export const appName = (key: string): string => BY_KEY.get(key)?.name ?? key;
export const isOn = (app: AppDef, modules: Iterable<string>): boolean =>
  Boolean(app.always) || [...modules].includes(app.key);

/** The apps plus everything they need, and everything those need. */
export function withNeeds(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const add = (key: string) => {
    if (out.has(key)) return;
    out.add(key);
    BY_KEY.get(key)?.needs?.forEach(add);
  };
  for (const k of keys) add(k);
  return out;
}

/**
 * Switches one app on or off. On brings what it needs; off takes away what cannot
 * work without it. `also` lists the other apps that changed.
 */
export function toggleApp(
  current: ReadonlySet<string>,
  key: string,
): { next: Set<string>; on: boolean; also: string[] } {
  const on = !current.has(key);
  const next = on
    ? new Set([...current, ...withNeeds([key])])
    : new Set([...current].filter((k) => !withNeeds([k]).has(key)));
  const changed = on
    ? [...next].filter((k) => !current.has(k))
    : [...current].filter((k) => !next.has(k));
  return { next, on, also: changed.filter((k) => k !== key) };
}

export interface Industry {
  key: string;
  name: string;
  /** Ready apps to switch on. What they need is added by `presetOf`. */
  apps: readonly string[];
  /** Planned apps that will suit this business. */
  later: readonly string[];
}

export interface IndustryGroup {
  title: string;
  items: readonly Industry[];
}

// The building blocks most presets share.
const SHOP = ['pos', 'purchases', 'e_invoicing'];
const TRADE = ['sales', 'purchases', 'fixed_assets', 'e_invoicing'];
const SERVICE = ['sales', 'e_invoicing'];

const industry = (
  key: string,
  name: string,
  apps: readonly string[],
  later: readonly string[] = [],
): Industry => ({ key, name, apps, later });

export const INDUSTRY_GROUPS: readonly IndustryGroup[] = [
  {
    title: 'التجزئة',
    items: [
      industry('grocery', 'بقالة أو سوبرماركت', [...SHOP, 'hr', 'shop']),
      industry('clothing', 'ملابس وأحذية', [...SHOP, 'shop']),
      industry('electronics', 'إلكترونيات وجوالات', [...SHOP, 'shop']),
      industry('furniture', 'أثاث ومفروشات', [...SHOP, 'manufacturing', 'shop']),
      industry('hardware', 'مواد بناء وعدد', [...SHOP, 'crm']),
      industry('bookstore', 'مكتبة وقرطاسية', [...SHOP, 'shop']),
      industry('ecommerce', 'متجر إلكتروني', [
        'sales',
        'purchases',
        'e_invoicing',
        'website',
        'shop',
      ]),
    ],
  },
  {
    title: 'الأغذية والضيافة',
    items: [
      industry('restaurant', 'مطعم', [
        ...SHOP,
        'restaurant',
        'manufacturing',
        'fixed_assets',
        'payroll',
      ]),
      industry('cafe', 'مقهى', [...SHOP, 'restaurant', 'manufacturing', 'fixed_assets', 'hr']),
      industry('bakery', 'مخبز أو حلويات', [...SHOP, 'manufacturing', 'fixed_assets', 'shop']),
      industry('hotel', 'فندق أو شقق مفروشة', [...TRADE, 'hr', 'maintenance', 'website', 'hotel']),
    ],
  },
  {
    title: 'الصحة والعناية',
    items: [
      industry('pharmacy', 'صيدلية', [...SHOP, 'hr', 'shop', 'pharmacy']),
      industry('clinic', 'عيادة أو مركز طبي', [...TRADE, 'payroll', 'clinic']),
      industry('hospital', 'مستشفى', [...TRADE, 'payroll', 'clinic', 'maintenance', 'pharmacy']),
      industry('optics', 'نظارات وبصريات', [...SHOP, 'crm', 'shop']),
      industry('salon', 'صالون أو مركز تجميل', [...SHOP, 'hr']),
      industry('gym', 'نادٍ رياضي', [...SHOP, 'fixed_assets', 'crm', 'maintenance']),
    ],
  },
  {
    title: 'المقاولات والعقارات',
    items: [
      industry('contracting', 'مقاولات', [...TRADE, 'payroll', 'projects']),
      industry('engineering', 'مكتب هندسي', [...SERVICE, 'crm', 'projects']),
      industry('real_estate', 'إدارة أو تسويق عقارات', [
        ...SERVICE,
        'fixed_assets',
        'crm',
        'maintenance',
        'website',
        'real_estate',
      ]),
    ],
  },
  {
    title: 'الجملة والتصنيع',
    items: [
      industry('wholesale', 'تجارة جملة', [...TRADE, 'pos', 'crm', 'hr']),
      industry('distribution', 'شركة توزيع (مناديب وسيارات)', [...TRADE, 'hr', 'distribution']),
      industry('factory', 'مصنع', [...TRADE, 'manufacturing', 'payroll', 'maintenance']),
      industry('workshop', 'ورشة', [...TRADE, 'manufacturing', 'maintenance']),
    ],
  },
  {
    title: 'النقل والتأجير',
    items: [
      industry('transport', 'نقل وشحن', [...TRADE, 'hr', 'payroll', 'fleet']),
      industry('car_rental', 'تأجير سيارات', [...SERVICE, 'crm', 'website', 'fleet']),
    ],
  },
  {
    title: 'التعليم',
    items: [
      industry('school', 'مدرسة أو حضانة', [...TRADE, 'payroll', 'website', 'school']),
      industry('training', 'مركز تدريب أو دروس', [...SERVICE, 'hr', 'crm', 'website', 'school']),
    ],
  },
  {
    title: 'الخدمات',
    items: [
      industry('consulting', 'محاسبة أو استشارات', [...SERVICE, 'crm', 'projects']),
      industry('law', 'محاماة', [...SERVICE, 'crm', 'projects']),
      industry('agency', 'تسويق أو تصميم', [...SERVICE, 'crm', 'projects', 'marketing']),
      industry('field_service', 'صيانة ونظافة', [...SERVICE, 'purchases', 'hr', 'maintenance']),
      industry('nonprofit', 'جمعية غير ربحية', ['purchases', 'fixed_assets', 'hr', 'projects']),
      industry(
        'other',
        'نشاط آخر',
        READY.map((a) => a.key),
      ),
    ],
  },
];

const INDUSTRIES = new Map(INDUSTRY_GROUPS.flatMap((g) => g.items).map((i) => [i.key, i]));

// Apps that belong to particular lines of business. The rest are shared by every company.
const SPECIALTY = new Set([
  'pos',
  'restaurant',
  'shop',
  'manufacturing',
  'maintenance',
  'projects',
  'clinic',
  'distribution',
  'pharmacy',
  'real_estate',
  'hotel',
  'school',
  'fleet',
]);

/**
 * The apps a company is offered: the shared ones, its line of business's own, and whatever it
 * already has on (so that it can still be switched off).
 */
export function offeredTo(i: Industry | null, on: Iterable<string> = []): Set<string> {
  const shared = APPS.filter((a) => !SPECIALTY.has(a.key)).map((a) => a.key);
  return withNeeds([...shared, ...(i ? presetOf(i) : []), ...on]);
}

/** The company's `sector` is one of our keys, or free text typed before there was a list. */
export const industryOf = (sector: string | null | undefined): Industry | null =>
  (sector && INDUSTRIES.get(sector)) || null;

/** Everything a line of business starts with, the always-on apps included. */
export function presetOf(i: Industry): Set<string> {
  return withNeeds([...READY.filter((a) => a.always).map((a) => a.key), ...i.apps]);
}
