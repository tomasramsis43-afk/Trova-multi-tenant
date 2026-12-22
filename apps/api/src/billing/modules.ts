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
