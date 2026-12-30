// Starting chart of accounts (docs/ACCOUNTING_RULES.md section 2). The company can rename,
// add and switch off accounts afterwards. Group accounts hold no lines.
// [مفتوح] To be reviewed by the licensed accountant before launch.

export type AccountTypeKey = 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
export type ControlKind = 'ar' | 'ap' | 'inventory' | 'vat_output' | 'vat_input' | 'grni';

export interface TemplateAccount {
  code: string;
  parent?: string;
  nameAr: string;
  nameEn: string;
  type: AccountTypeKey;
  group?: boolean;
  control?: ControlKind;
}

const COMMON: TemplateAccount[] = [
  { code: '1', nameAr: 'الأصول', nameEn: 'Assets', type: 'asset', group: true },
  {
    code: '11',
    parent: '1',
    nameAr: 'الأصول المتداولة',
    nameEn: 'Current assets',
    type: 'asset',
    group: true,
  },
  { code: '1101', parent: '11', nameAr: 'الصندوق', nameEn: 'Cash on hand', type: 'asset' },
  { code: '1102', parent: '11', nameAr: 'البنك', nameEn: 'Bank', type: 'asset' },
  {
    code: '1103',
    parent: '11',
    nameAr: 'العملاء',
    nameEn: 'Accounts receivable',
    type: 'asset',
    control: 'ar',
  },
  {
    code: '1104',
    parent: '11',
    nameAr: 'المخزون',
    nameEn: 'Inventory',
    type: 'asset',
    control: 'inventory',
  },
  {
    code: '1105',
    parent: '11',
    nameAr: 'ضريبة القيمة المضافة - مدخلات',
    nameEn: 'VAT input',
    type: 'asset',
    control: 'vat_input',
  },
  {
    code: '1106',
    parent: '11',
    nameAr: 'مصروفات مدفوعة مقدمًا',
    nameEn: 'Prepaid expenses',
    type: 'asset',
  },
  {
    code: '1107',
    parent: '11',
    nameAr: 'سلف الموظفين',
    nameEn: 'Employee advances',
    type: 'asset',
  },
  {
    code: '1108',
    parent: '11',
    nameAr: 'إنتاج تحت التشغيل',
    nameEn: 'Work in progress',
    type: 'asset',
  },
  {
    code: '1109',
    parent: '11',
    nameAr: 'تسوية بطاقات الهدايا',
    nameEn: 'Gift card clearing',
    type: 'asset',
  },
  {
    code: '12',
    parent: '1',
    nameAr: 'الأصول غير المتداولة',
    nameEn: 'Non-current assets',
    type: 'asset',
    group: true,
  },
  { code: '1201', parent: '12', nameAr: 'الأصول الثابتة', nameEn: 'Fixed assets', type: 'asset' },
  {
    code: '1202',
    parent: '12',
    nameAr: 'مجمع الإهلاك',
    nameEn: 'Accumulated depreciation',
    type: 'asset',
  },

  { code: '2', nameAr: 'الالتزامات', nameEn: 'Liabilities', type: 'liability', group: true },
  {
    code: '21',
    parent: '2',
    nameAr: 'الالتزامات المتداولة',
    nameEn: 'Current liabilities',
    type: 'liability',
    group: true,
  },
  {
    code: '2101',
    parent: '21',
    nameAr: 'الموردون',
    nameEn: 'Accounts payable',
    type: 'liability',
    control: 'ap',
  },
  {
    code: '2102',
    parent: '21',
    nameAr: 'ضريبة القيمة المضافة - مخرجات',
    nameEn: 'VAT output',
    type: 'liability',
    control: 'vat_output',
  },
  {
    code: '2103',
    parent: '21',
    nameAr: 'بضاعة مستلمة لم تُفوتر',
    nameEn: 'Goods received not invoiced',
    type: 'liability',
    control: 'grni',
  },
  {
    code: '2104',
    parent: '21',
    nameAr: 'مصروفات مستحقة',
    nameEn: 'Accrued expenses',
    type: 'liability',
  },
  {
    code: '2105',
    parent: '21',
    nameAr: 'رواتب مستحقة',
    nameEn: 'Salaries payable',
    type: 'liability',
  },
  {
    code: '2115',
    parent: '21',
    nameAr: 'أمانات ملاك العقارات',
    nameEn: 'Funds held for property owners',
    type: 'liability',
  },
  {
    code: '2116',
    parent: '21',
    nameAr: 'مبالغ ضمان المستأجرين',
    nameEn: 'Tenant security deposits',
    type: 'liability',
  },
  {
    code: '2117',
    parent: '21',
    nameAr: 'ضريبة دفعات العملاء المقدمة',
    nameEn: 'VAT on customer advances',
    type: 'liability',
  },
  {
    code: '2118',
    parent: '21',
    nameAr: 'أرصدة بطاقات الهدايا المدفوعة مقدمًا',
    nameEn: 'Gift card balances',
    type: 'liability',
  },
  {
    code: '22',
    parent: '2',
    nameAr: 'الالتزامات غير المتداولة',
    nameEn: 'Non-current liabilities',
    type: 'liability',
    group: true,
  },
  {
    code: '2201',
    parent: '22',
    nameAr: 'قروض طويلة الأجل',
    nameEn: 'Long-term loans',
    type: 'liability',
  },

  { code: '3', nameAr: 'حقوق الملكية', nameEn: 'Equity', type: 'equity', group: true },
  { code: '3101', parent: '3', nameAr: 'رأس المال', nameEn: 'Capital', type: 'equity' },
  {
    code: '3102',
    parent: '3',
    nameAr: 'الأرباح المحتجزة',
    nameEn: 'Retained earnings',
    type: 'equity',
  },
  {
    code: '3103',
    parent: '3',
    nameAr: 'جاري الشركاء',
    nameEn: "Owners' current account",
    type: 'equity',
  },

  { code: '4', nameAr: 'الإيرادات', nameEn: 'Revenue', type: 'revenue', group: true },
  { code: '4101', parent: '4', nameAr: 'المبيعات', nameEn: 'Sales', type: 'revenue' },
  {
    code: '4102',
    parent: '4',
    nameAr: 'مردودات المبيعات',
    nameEn: 'Sales returns',
    type: 'revenue',
  },
  { code: '4103', parent: '4', nameAr: 'إيرادات أخرى', nameEn: 'Other income', type: 'revenue' },
  {
    code: '4104',
    parent: '4',
    nameAr: 'فروق صرف محققة',
    nameEn: 'Realised FX differences',
    type: 'revenue',
  },
  {
    code: '4110',
    parent: '4',
    nameAr: 'أرباح فروق صرف غير محققة',
    nameEn: 'Unrealised FX gains',
    type: 'revenue',
  },

  { code: '5', nameAr: 'المصروفات', nameEn: 'Expenses', type: 'expense', group: true },
  { code: '5101', parent: '5', nameAr: 'تكلفة المبيعات', nameEn: 'Cost of sales', type: 'expense' },
  {
    code: '5102',
    parent: '5',
    nameAr: 'الرواتب والأجور',
    nameEn: 'Salaries and wages',
    type: 'expense',
  },
  { code: '5103', parent: '5', nameAr: 'الإيجار', nameEn: 'Rent', type: 'expense' },
  { code: '5104', parent: '5', nameAr: 'الكهرباء والمياه', nameEn: 'Utilities', type: 'expense' },
  {
    code: '5105',
    parent: '5',
    nameAr: 'مصروف الإهلاك',
    nameEn: 'Depreciation expense',
    type: 'expense',
  },
  { code: '5106', parent: '5', nameAr: 'رسوم بنكية', nameEn: 'Bank charges', type: 'expense' },
  {
    code: '5107',
    parent: '5',
    nameAr: 'فروق التقريب',
    nameEn: 'Rounding differences',
    type: 'expense',
  },
  {
    code: '5108',
    parent: '5',
    nameAr: 'مصروفات عمومية وإدارية',
    nameEn: 'General and administrative',
    type: 'expense',
  },
  {
    code: '5110',
    parent: '5',
    nameAr: 'تكاليف تصنيع محمّلة على الإنتاج',
    nameEn: 'Manufacturing costs absorbed',
    type: 'expense',
  },
  {
    code: '5111',
    parent: '5',
    nameAr: 'فروق التصنيع',
    nameEn: 'Manufacturing variances',
    type: 'expense',
  },
  {
    code: '5112',
    parent: '5',
    nameAr: 'صيانة وإصلاح',
    nameEn: 'Maintenance and repairs',
    type: 'expense',
  },
  {
    code: '5113',
    parent: '5',
    nameAr: 'خسائر فروق صرف غير محققة',
    nameEn: 'Unrealised FX losses',
    type: 'expense',
  },
  {
    code: '5114',
    parent: '5',
    nameAr: 'هالك وتالف المخزون',
    nameEn: 'Inventory waste and spoilage',
    type: 'expense',
  },
];

const BY_COUNTRY: Record<string, TemplateAccount[]> = {
  SA: [
    {
      code: '2106',
      parent: '21',
      nameAr: 'الزكاة المستحقة',
      nameEn: 'Zakat payable',
      type: 'liability',
    },
    {
      code: '2107',
      parent: '21',
      nameAr: 'التأمينات الاجتماعية (GOSI) المستحقة',
      nameEn: 'GOSI payable',
      type: 'liability',
    },
    { code: '5109', parent: '5', nameAr: 'مصروف الزكاة', nameEn: 'Zakat expense', type: 'expense' },
  ],
  EG: [
    {
      code: '2106',
      parent: '21',
      nameAr: 'ضريبة الدخل المستحقة',
      nameEn: 'Income tax payable',
      type: 'liability',
    },
    {
      code: '2107',
      parent: '21',
      nameAr: 'التأمينات الاجتماعية المستحقة',
      nameEn: 'Social insurance payable',
      type: 'liability',
    },
    {
      code: '2108',
      parent: '21',
      nameAr: 'ضريبة المرتبات المستحقة',
      nameEn: 'Salary tax payable',
      type: 'liability',
    },
    {
      code: '5109',
      parent: '5',
      nameAr: 'مصروف ضريبة الدخل',
      nameEn: 'Income tax expense',
      type: 'expense',
    },
  ],
};

export function chartTemplate(countryCode: string): TemplateAccount[] {
  return [...COMMON, ...(BY_COUNTRY[countryCode] ?? [])];
}
