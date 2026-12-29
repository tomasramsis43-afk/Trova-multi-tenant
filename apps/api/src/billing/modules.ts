// Module catalogue (docs/REQUIREMENTS.md). Core is always on; the rest are switched
// on per company by its plan or, during the trial, by the company itself.

export interface ModuleDef {
  key: string;
  nameAr: string;
  nameEn: string;
}

export const MODULES: readonly ModuleDef[] = [
  { key: 'accounting', nameAr: 'المحاسبة', nameEn: 'Accounting' },
  { key: 'sales', nameAr: 'المبيعات', nameEn: 'Sales' },
  { key: 'purchases', nameAr: 'المشتريات', nameEn: 'Purchases' },
  { key: 'inventory', nameAr: 'المخزون', nameEn: 'Inventory' },
  { key: 'manufacturing', nameAr: 'التصنيع', nameEn: 'Manufacturing' },
  { key: 'pos', nameAr: 'نقاط البيع', nameEn: 'Point of sale' },
  { key: 'restaurant', nameAr: 'المطاعم', nameEn: 'Restaurants' },
  { key: 'crm', nameAr: 'العملاء المحتملون', nameEn: 'CRM' },
  { key: 'marketing', nameAr: 'التسويق', nameEn: 'Marketing' },
  { key: 'hr', nameAr: 'الموظفون', nameEn: 'Employees' },
  { key: 'payroll', nameAr: 'الرواتب', nameEn: 'Payroll' },
  { key: 'projects', nameAr: 'المشاريع', nameEn: 'Projects' },
  { key: 'fixed_assets', nameAr: 'الأصول الثابتة', nameEn: 'Fixed assets' },
  { key: 'maintenance', nameAr: 'الصيانة', nameEn: 'Maintenance' },
  { key: 'clinic', nameAr: 'العيادات والمستشفيات', nameEn: 'Clinics and hospitals' },
  { key: 'distribution', nameAr: 'التوزيع', nameEn: 'Distribution' },
  { key: 'pharmacy', nameAr: 'الصيدليات', nameEn: 'Pharmacies' },
  { key: 'real_estate', nameAr: 'العقارات', nameEn: 'Real estate' },
  { key: 'hotel', nameAr: 'الفنادق والشقق المفروشة', nameEn: 'Hotels and furnished apartments' },
  { key: 'school', nameAr: 'المدارس ومراكز التدريب', nameEn: 'Schools and training centers' },
  { key: 'fleet', nameAr: 'النقل وتأجير السيارات', nameEn: 'Transport and car rental' },
  { key: 'approvals', nameAr: 'الموافقات', nameEn: 'Approvals' },
  { key: 'e_invoicing', nameAr: 'الفوترة الإلكترونية', nameEn: 'E-invoicing' },
  { key: 'website', nameAr: 'الموقع الإلكتروني', nameEn: 'Website' },
  { key: 'shop', nameAr: 'المتجر الإلكتروني', nameEn: 'Online shop' },
] as const;

export const MODULE_KEYS = new Set(MODULES.map((m) => m.key));

export const TRIAL_DAYS = 14;
/** Days after the paid period ends before the company is suspended. */
export const GRACE_DAYS = 7;
/** Days after suspension before the company's data is deleted (owner's decision). */
export const RETENTION_DAYS = 90;

// Modules that belong to particular lines of business; every company is offered the rest.
export const SPECIALTY_MODULES: ReadonlySet<string> = new Set([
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

// The specialty modules of each line of business (Tenant.sector). Same choices as
// INDUSTRY_GROUPS in apps/web/lib/apps.ts; a web test keeps the two in step.
export const SECTOR_MODULES: Readonly<Record<string, readonly string[]>> = {
  grocery: ['pos', 'shop'],
  clothing: ['pos', 'shop'],
  electronics: ['pos', 'shop'],
  furniture: ['pos', 'manufacturing', 'shop'],
  hardware: ['pos'],
  bookstore: ['pos', 'shop'],
  ecommerce: ['shop'],
  restaurant: ['pos', 'restaurant', 'manufacturing'],
  cafe: ['pos', 'restaurant', 'manufacturing'],
  bakery: ['pos', 'manufacturing', 'shop'],
  hotel: ['hotel', 'maintenance'],
  pharmacy: ['pos', 'shop', 'pharmacy'],
  clinic: ['clinic'],
  hospital: ['clinic', 'maintenance', 'pharmacy'],
  optics: ['pos', 'shop'],
  salon: ['pos'],
  gym: ['pos', 'maintenance'],
  contracting: ['projects'],
  engineering: ['projects'],
  real_estate: ['real_estate', 'maintenance'],
  wholesale: ['pos'],
  distribution: ['distribution'],
  factory: ['manufacturing', 'maintenance'],
  workshop: ['manufacturing', 'maintenance'],
  consulting: ['projects'],
  law: ['projects'],
  agency: ['projects'],
  field_service: ['maintenance'],
  nonprofit: ['projects'],
  school: ['school'],
  training: ['school'],
  transport: ['fleet'],
  car_rental: ['fleet'],
  other: [...SPECIALTY_MODULES],
};

/**
 * What a plan switches on for one company: the plan's modules without those of other lines of
 * business. What the company already uses stays if the plan has it. A company without a known
 * line of business gets the whole plan.
 */
export function modulesFor(
  planModules: readonly string[],
  sector: string | null,
  on: Iterable<string>,
): string[] {
  const own = sector !== null && Object.hasOwn(SECTOR_MODULES, sector) && SECTOR_MODULES[sector];
  if (!own) return [...planModules];
  const keep = new Set([...own, ...on]);
  return planModules.filter((m) => !SPECIALTY_MODULES.has(m) || keep.has(m));
}
