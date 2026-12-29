import { normalize } from '../nav';
import type { SheetRow } from './table';

// What each kind of file holds. `aliases` are the headings other systems and people use, so a file
// exported elsewhere maps itself. The server checks every value (apps/api/src/imports).

export type ImportKind =
  | 'accounts'
  | 'customers'
  | 'suppliers'
  | 'items'
  | 'assets'
  | 'opening-stock'
  | 'opening-balances'
  | 'employees'
  | 'leads'
  // Not on the import screen: the bank reconciliation screen reads statements itself.
  | 'bank-statement';

export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  hint?: string;
  aliases: string[];
  /** Shown in the template's sample row. */
  example: string;
  /** A column only holders of this may write; others do not see it. */
  permission?: string;
}

export interface ImportType {
  kind: ImportKind;
  title: string;
  about: string;
  permission: string;
  module: string;
  maxRows: number;
  /** Opening files take a date and an equity account, and make drafts to post. */
  opening?: boolean;
  /** Takes the first day on Trova, without making drafts. */
  dated?: boolean;
  /** Where the new records are listed. */
  href: string;
  fields: ImportField[];
}

/** A price column that does not say whether tax is inside; see `withPriceMeaning`. */
const PLAIN_PRICE = [
  'سعر البيع',
  'السعر',
  'سعر الوحدة',
  'selling price',
  'sale price',
  'price',
  'unit price',
];

const NAME_AR = [
  'الاسم',
  'الاسم بالعربي',
  'الاسم العربي',
  'اسم عربي',
  'name',
  'name ar',
  'arabic name',
];
const NAME_EN = ['الاسم بالانجليزي', 'الاسم الانجليزي', 'اسم انجليزي', 'name en', 'english name'];

const party = (who: string, whoEn: string[]): ImportField[] => [
  {
    key: 'code',
    label: 'الرمز',
    hint: 'حروف لاتينية وأرقام. إذا كان الحقل فارغًا يعطيه البرنامج رمزًا تلقائيًا.',
    aliases: [
      'الكود',
      'الرقم',
      `رقم ${who}`,
      `كود ${who}`,
      `رمز ${who}`,
      'الرقم المرجعي',
      'الرقم التعريفي',
      'code',
      'number',
      'reference',
      ...whoEn.flatMap((w) => [`${w} number`, `${w} code`, `${w} id`]),
    ],
    example: who === 'العميل' ? 'C001' : 'S001',
  },
  {
    key: 'nameAr',
    label: 'الاسم بالعربية',
    required: true,
    aliases: [
      `اسم ${who}`,
      ...NAME_AR,
      'الاسم التجاري',
      'اسم الشركة',
      'اسم المنشاة',
      'business name',
      'company name',
      ...whoEn.map((w) => `${w} name`),
    ],
    example: 'شركة النور للتجارة',
  },
  { key: 'nameEn', label: 'الاسم بالإنجليزية', aliases: NAME_EN, example: 'Al Noor Trading' },
  {
    key: 'vatNumber',
    label: 'الرقم الضريبي',
    aliases: [
      'رقم التسجيل الضريبي',
      'رقم ضريبة القيمة المضافة',
      'رقم التعريف الضريبي',
      'رقم الضريبة',
      'vat number',
      'vat',
      'tax number',
      'tax id',
      'tax registration number',
      'trn',
    ],
    example: '300000000000003',
  },
  {
    key: 'email',
    label: 'البريد الإلكتروني',
    aliases: ['البريد', 'الايميل', 'ايميل', 'email', 'email address', 'e mail'],
    example: 'info@example.com',
  },
  {
    key: 'phone',
    label: 'الجوال',
    aliases: [
      'رقم الجوال',
      'الهاتف',
      'رقم الهاتف',
      'التليفون',
      'الموبايل',
      'رقم الموبايل',
      'phone',
      'phone number',
      'mobile',
      'telephone',
      'primary phone number',
    ],
    example: '0500000000',
  },
  {
    key: 'address',
    label: 'العنوان',
    aliases: ['عنوان الشارع', 'address', 'street address', 'billing address', 'address 1'],
    example: 'الرياض، حي العليا',
  },
  {
    key: 'paymentTermsDays',
    label: 'مهلة السداد (أيام)',
    aliases: ['مهلة السداد', 'مدة السداد', 'شروط الدفع', 'payment terms', 'payment terms days'],
    example: '30',
  },
];

const PAY_DATA = 'payroll.runs.manage';

export const IMPORT_TYPES: readonly ImportType[] = [
  {
    kind: 'accounts',
    title: 'دليل الحسابات',
    about: 'يضيف حساباتك تحت دليل الحسابات الموجود. الحساب الأب من الدليل أو من نفس الملف.',
    permission: 'accounting.accounts.manage',
    module: 'accounting',
    maxRows: 5000,
    href: '/accounting/accounts',
    fields: [
      {
        key: 'code',
        label: 'رمز الحساب',
        required: true,
        aliases: [
          'الرمز',
          'الكود',
          'رقم الحساب',
          'كود الحساب',
          'code',
          'account code',
          'account number',
        ],
        example: '110201',
      },
      {
        key: 'nameAr',
        label: 'اسم الحساب بالعربية',
        required: true,
        aliases: ['اسم الحساب', 'الحساب', ...NAME_AR, 'account name', 'account'],
        example: 'بنك الراجحي',
      },
      {
        key: 'nameEn',
        label: 'اسم الحساب بالإنجليزية',
        aliases: [...NAME_EN, 'account name en'],
        example: 'Al Rajhi Bank',
      },
      {
        key: 'type',
        label: 'النوع',
        hint: 'أصول، التزامات، حقوق ملكية، إيرادات، أو مصروفات. إذا كان الحقل فارغًا يأخذ نوع الحساب الأب.',
        aliases: ['نوع الحساب', 'التصنيف', 'type', 'account type'],
        example: 'أصول',
      },
      {
        key: 'parentCode',
        label: 'رمز الحساب الأب',
        aliases: [
          'الحساب الاب',
          'الحساب الرئيسي',
          'رمز الحساب الرئيسي',
          'رقم الحساب الرئيسي',
          'كود الحساب الرئيسي',
          'parent',
          'parent code',
          'parent account',
          'parent account code',
        ],
        example: '11',
      },
      {
        key: 'isGroup',
        label: 'حساب تجميعي',
        hint: 'نعم أو لا. الحساب الذي تحته حسابات في الملف يصبح تجميعيًا تلقائيًا.',
        aliases: ['تجميعي', 'رئيسي', 'group', 'is group'],
        example: 'لا',
      },
      {
        key: 'currency',
        label: 'العملة',
        hint: 'لحساب بعملة واحدة فقط، مثل USD.',
        aliases: ['عملة الحساب', 'currency'],
        example: '',
      },
    ],
  },
  {
    kind: 'customers',
    title: 'العملاء',
    about: 'يضيف العملاء ببياناتهم. الأرصدة لها ملف منفصل.',
    permission: 'sales.customers.manage',
    module: 'sales',
    maxRows: 5000,
    href: '/sales/customers',
    fields: [
      ...party('العميل', ['client', 'customer', 'contact']),
      {
        key: 'creditLimit',
        label: 'الحد الائتماني',
        aliases: ['حد الائتمان', 'credit limit'],
        example: '10000',
      },
    ],
  },
  {
    kind: 'suppliers',
    title: 'الموردون',
    about: 'يضيف الموردين ببياناتهم. الأرصدة لها ملف منفصل.',
    permission: 'purchases.suppliers.manage',
    module: 'purchases',
    maxRows: 5000,
    href: '/purchases/suppliers',
    fields: party('المورد', ['supplier', 'vendor', 'contact']),
  },
  {
    kind: 'items',
    title: 'الأصناف',
    about: 'يضيف الأصناف والخدمات بأسعارها. الكميات لها ملف منفصل.',
    permission: 'inventory.items.manage',
    module: 'inventory',
    maxRows: 5000,
    href: '/inventory/items',
    fields: [
      {
        key: 'sku',
        label: 'رمز الصنف',
        required: true,
        hint: 'حروف لاتينية وأرقام و . _ - بدون مسافات.',
        aliases: [
          'الرمز',
          'الكود',
          'كود الصنف',
          'كود المنتج',
          'رمز المنتج',
          'رقم الصنف',
          'الرقم التسلسلي',
          'رمز التخزين',
          'sku',
          'code',
          'item code',
          'product code',
          'serial number',
        ],
        example: 'A-001',
      },
      {
        key: 'nameAr',
        label: 'الاسم بالعربية',
        required: true,
        aliases: [
          'اسم الصنف',
          'اسم المنتج',
          'الصنف',
          'المنتج',
          ...NAME_AR,
          'product name',
          'item name',
        ],
        example: 'قهوة عربية 250 جم',
      },
      {
        key: 'nameEn',
        label: 'الاسم بالإنجليزية',
        aliases: [...NAME_EN, 'product name in english'],
        example: 'Arabic coffee 250 g',
      },
      {
        key: 'barcode',
        label: 'الباركود',
        aliases: ['باركود', 'barcode', 'gtin', 'ean', 'upc'],
        example: '6280000000001',
      },
      {
        key: 'baseUnit',
        label: 'الوحدة',
        hint: 'إذا تُرك فارغًا يصبح «قطعة».',
        aliases: [
          'وحدة القياس',
          'الوحدة الاساسية',
          'unit',
          'unit of measure',
          'unit of measurement',
          'uom',
        ],
        example: 'قطعة',
      },
      {
        key: 'isStocked',
        label: 'مخزني',
        hint: 'نعم أو لا، أو منتج وخدمة. إذا كان الحقل فارغًا يعتبر مخزنيًا.',
        aliases: [
          'نوع الصنف',
          'نوع المنتج',
          'النوع',
          'تتبع المخزون',
          'item type',
          'product type',
          'type',
        ],
        example: 'نعم',
      },
      {
        key: 'tracking',
        label: 'التتبع',
        hint: 'بدون، تشغيلات، أو أرقام تسلسلية.',
        aliases: ['نوع التتبع', 'tracking'],
        example: 'بدون',
      },
      {
        key: 'salePrice',
        label: 'سعر البيع قبل الضريبة',
        hint: 'للأسعار غير شاملة الضريبة. املأ عمود سعر واحد فقط لكل صنف.',
        aliases: [
          ...PLAIN_PRICE,
          'السعر قبل الضريبة',
          'السعر بدون ضريبة',
          'سعر البيع بدون ضريبة',
          'price before tax',
          'price before vat',
          'price excl vat',
          'price excluding vat',
          'price excl tax',
        ],
        example: '25.50',
      },
      {
        key: 'salePriceGross',
        label: 'سعر البيع شامل الضريبة',
        hint: 'السعر الذي يدفعه العميل، ويحسب البرنامج الضريبة المتضمنة فيه.',
        aliases: [
          'السعر شامل الضريبة',
          'شامل الضريبة',
          'السعر مع الضريبة',
          'سعر البيع مع الضريبة',
          'السعر شامل ضريبة القيمة المضافة',
          'شامل ضريبة القيمة المضافة',
          'price incl vat',
          'price including vat',
          'price incl tax',
          'price including tax',
          'price with vat',
          'price with tax',
          'sale price incl vat',
          'selling price incl vat',
          'vat inclusive price',
          'tax inclusive price',
        ],
        example: '',
      },
      {
        key: 'taxCode',
        label: 'رمز الضريبة',
        hint: 'رمز ضريبة مسجل في البرنامج، أو نسبتها مثل 15%.',
        aliases: ['الضريبة', 'نسبة الضريبة', 'tax', 'tax code', 'tax rate', 'vat'],
        example: '',
      },
      {
        key: 'reorderLevel',
        label: 'حد الطلب',
        aliases: [
          'حد اعادة الطلب',
          'الحد الادنى',
          'reorder level',
          'low stock threshold',
          'minimum stock',
        ],
        example: '10',
      },
    ],
  },
  {
    kind: 'assets',
    title: 'الأصول الثابتة',
    about:
      'الأصول التي تملكها الشركة قبل البرنامج، بإهلاكها السابق. تُسجَّل في سجل الأصول بدون قيد، فأدخل رصيد حساب الأصل ومجمع الإهلاك من ملف الأرصدة الافتتاحية. أنشئ فئات الأصول أولًا.',
    permission: 'fixed_assets.assets.manage',
    module: 'fixed_assets',
    maxRows: 5000,
    dated: true,
    href: '/assets',
    fields: [
      {
        key: 'code',
        label: 'رمز الأصل',
        required: true,
        aliases: [
          'الرمز',
          'الكود',
          'كود الأصل',
          'رقم الأصل',
          'code',
          'asset code',
          'asset number',
          'asset id',
        ],
        example: 'FA-001',
      },
      {
        key: 'name',
        label: 'اسم الأصل',
        required: true,
        aliases: ['الأصل', ...NAME_AR, 'asset name', 'asset'],
        example: 'سيارة نقل',
      },
      {
        key: 'category',
        label: 'الفئة',
        required: true,
        hint: 'رمز الفئة أو اسمها كما في «فئات الأصول».',
        aliases: ['فئة الأصل', 'التصنيف', 'نوع الأصل', 'category', 'asset category', 'asset type'],
        example: 'CARS',
      },
      {
        key: 'branch',
        label: 'الفرع',
        hint: 'رمز الفرع أو اسمه. مطلوب إذا كان لديك أكثر من فرع.',
        aliases: ['رمز الفرع', 'اسم الفرع', 'branch', 'branch code'],
        example: '',
      },
      {
        key: 'acquisitionDate',
        label: 'تاريخ الاقتناء',
        required: true,
        aliases: ['تاريخ الشراء', 'تاريخ التملك', 'purchase date', 'acquisition date'],
        example: '2024-01-15',
      },
      {
        key: 'cost',
        label: 'التكلفة',
        required: true,
        aliases: [
          'تكلفة الأصل',
          'سعر الشراء',
          'قيمة الشراء',
          'cost',
          'purchase price',
          'purchase value',
          'acquisition cost',
        ],
        example: '60000',
      },
      {
        key: 'openingAccumulated',
        label: 'مجمع الإهلاك',
        hint: 'الإهلاك حتى نهاية الشهر السابق للبدء. اكتب 0 إذا لم يُهلك الأصل.',
        aliases: ['الإهلاك المتراكم', 'مجمع الاستهلاك', 'accumulated depreciation'],
        example: '35000',
      },
      {
        key: 'salvageValue',
        label: 'القيمة المتبقية',
        aliases: ['القيمة التخريدية', 'قيمة الخردة', 'salvage value', 'residual value'],
        example: '0',
      },
      {
        key: 'usefulLifeYears',
        label: 'العمر بالسنوات',
        hint: 'إذا لم تربط العمر بالسنوات أو بالأشهر يُستخدم عمر الفئة.',
        aliases: ['العمر الإنتاجي بالسنوات', 'عدد سنوات الإهلاك', 'useful life years'],
        example: '5',
      },
      {
        key: 'usefulLifeMonths',
        label: 'العمر بالأشهر',
        aliases: ['العمر الإنتاجي بالأشهر', 'العمر بالشهور', 'useful life months'],
        example: '',
      },
      {
        key: 'openingMonths',
        label: 'الأشهر المهلكة سابقًا',
        hint: 'إذا كان الحقل فارغًا يُحسب من تاريخ الاقتناء.',
        aliases: ['عدد الأشهر المهلكة', 'months depreciated'],
        example: '',
      },
    ],
  },
  {
    kind: 'leads',
    title: 'فرص البيع',
    about: 'يضيف فرص بيع مفتوحة. المرحلة باسمها المسجل لديك، والمسؤول ببريده.',
    permission: 'crm.leads.manage',
    module: 'crm',
    maxRows: 5000,
    href: '/crm',
    fields: [
      {
        key: 'title',
        label: 'عنوان الفرصة',
        required: true,
        aliases: ['العنوان', 'الفرصة', 'title', 'opportunity', 'subject'],
        example: 'توريد أجهزة',
      },
      {
        key: 'contactName',
        label: 'جهة الاتصال',
        aliases: ['اسم العميل', 'العميل', 'contact', 'contact name'],
        example: 'سارة',
      },
      {
        key: 'phone',
        label: 'الجوال',
        aliases: ['رقم الجوال', 'الهاتف', 'phone', 'mobile'],
        example: '0500000000',
      },
      { key: 'email', label: 'البريد الإلكتروني', aliases: ['البريد', 'email'], example: '' },
      { key: 'source', label: 'المصدر', aliases: ['source', 'lead source'], example: 'معرض' },
      {
        key: 'expectedValue',
        label: 'القيمة المتوقعة',
        aliases: ['القيمة', 'expected value', 'value', 'amount'],
        example: '5000',
      },
      {
        key: 'expectedClose',
        label: 'الإغلاق المتوقع',
        aliases: ['تاريخ الإغلاق المتوقع', 'expected close', 'close date'],
        example: '2027-03-01',
      },
      { key: 'stage', label: 'المرحلة', aliases: ['stage'], example: '' },
      {
        key: 'owner',
        label: 'المسؤول',
        hint: 'بريد المستخدم. إذا كان الحقل فارغًا تكون الفرصة لك.',
        aliases: ['بريد المسؤول', 'owner', 'owner email'],
        example: '',
      },
      { key: 'notes', label: 'ملاحظات', aliases: ['ملاحظة', 'notes'], example: '' },
    ],
  },
  {
    kind: 'employees',
    title: 'الموظفون',
    about: 'يضيف موظفين جددًا ببياناتهم. أعمدة الراتب والبنك تظهر لمن له صلاحية تعديل الرواتب فقط.',
    permission: 'hr.employees.manage',
    module: 'hr',
    maxRows: 5000,
    href: '/hr',
    fields: [
      {
        key: 'code',
        label: 'رقم الموظف',
        required: true,
        aliases: [
          'الرمز',
          'الكود',
          'كود الموظف',
          'employee number',
          'employee code',
          'employee id',
          'code',
        ],
        example: 'E001',
      },
      {
        key: 'nameAr',
        label: 'الاسم بالعربية',
        required: true,
        aliases: ['اسم الموظف', 'الاسم', 'الاسم العربي', 'employee name', 'name', 'arabic name'],
        example: 'أحمد علي',
      },
      {
        key: 'nameEn',
        label: 'الاسم بالإنجليزية',
        aliases: ['الاسم بالانجليزي', 'الاسم الانجليزي', 'english name', 'name en'],
        example: 'Ahmed Ali',
      },
      {
        key: 'branch',
        label: 'الفرع',
        hint: 'رمز الفرع أو اسمه. مطلوب إذا كان لديك أكثر من فرع.',
        aliases: ['رمز الفرع', 'اسم الفرع', 'branch', 'branch code'],
        example: '',
      },
      {
        key: 'hireDate',
        label: 'تاريخ التعيين',
        required: true,
        aliases: ['تاريخ المباشرة', 'تاريخ الالتحاق', 'hire date', 'joining date', 'start date'],
        example: '2024-01-01',
      },
      {
        key: 'nationalId',
        label: 'رقم الهوية / الإقامة',
        aliases: [
          'رقم الهوية',
          'الهوية',
          'الاقامة',
          'رقم الإقامة',
          'الرقم القومي',
          'national id',
          'iqama',
          'id number',
        ],
        example: '1012345678',
      },
      {
        key: 'nationality',
        label: 'الجنسية',
        hint: 'رمز الدولة بحرفين مثل SA أو EG.',
        aliases: ['nationality'],
        example: 'SA',
      },
      {
        key: 'birthDate',
        label: 'تاريخ الميلاد',
        aliases: ['الميلاد', 'birth date', 'date of birth'],
        example: '',
      },
      {
        key: 'phone',
        label: 'الجوال',
        aliases: ['رقم الجوال', 'الهاتف', 'الموبايل', 'phone', 'mobile'],
        example: '0500000000',
      },
      {
        key: 'email',
        label: 'البريد الإلكتروني',
        aliases: ['البريد', 'الايميل', 'email'],
        example: '',
      },
      {
        key: 'jobTitle',
        label: 'المسمى الوظيفي',
        aliases: ['الوظيفة', 'job title', 'position'],
        example: 'محاسب',
      },
      {
        key: 'department',
        label: 'القسم',
        aliases: ['الادارة', 'department'],
        example: '',
      },
      {
        key: 'contractType',
        label: 'نوع العقد',
        hint: 'محدد المدة أو غير محدد المدة. إذا كان الحقل فارغًا يعتبر غير محدد.',
        aliases: ['العقد', 'contract type'],
        example: '',
      },
      {
        key: 'contractEnd',
        label: 'نهاية العقد',
        aliases: ['تاريخ نهاية العقد', 'contract end'],
        example: '',
      },
      {
        key: 'annualLeaveDays',
        label: 'الإجازة السنوية (أيام)',
        hint: 'إذا كان الحقل فارغًا تحسب حسب النظام.',
        aliases: ['ايام الاجازة السنوية', 'annual leave days'],
        example: '',
      },
      {
        key: 'openingLeaveDays',
        label: 'رصيد إجازات سابق',
        aliases: ['رصيد الاجازات', 'leave balance', 'opening leave days'],
        example: '',
      },
      {
        key: 'openingLeaveDate',
        label: 'الرصيد حتى تاريخ',
        aliases: ['تاريخ رصيد الاجازات', 'leave balance date'],
        example: '',
      },
      {
        key: 'notes',
        label: 'ملاحظات',
        aliases: ['notes'],
        example: '',
      },
      {
        key: 'basic',
        label: 'الراتب الأساسي',
        hint: 'يسري من تاريخ التعيين.',
        aliases: ['الأساسي', 'الراتب', 'basic', 'basic salary'],
        example: '5000',
        permission: PAY_DATA,
      },
      {
        key: 'housing',
        label: 'بدل السكن',
        aliases: ['السكن', 'housing', 'housing allowance'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'transport',
        label: 'بدل النقل',
        aliases: ['النقل', 'transport', 'transport allowance'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'other',
        label: 'بدلات أخرى',
        aliases: ['other allowances'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'payMethod',
        label: 'طريقة الدفع',
        hint: 'تحويل أو نقدًا. إذا كان الحقل فارغًا يعتبر تحويلًا.',
        aliases: ['payment method', 'pay method'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'bankName',
        label: 'البنك',
        aliases: ['اسم البنك', 'bank', 'bank name'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'iban',
        label: 'رقم الآيبان',
        aliases: ['الآيبان', 'ايبان', 'iban'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'insuranceScheme',
        label: 'التأمينات الاجتماعية',
        hint: 'sa_old أو sa_new أو sa_expat أو eg أو غير مشترك. مطلوب مع بيانات البنك.',
        aliases: ['نظام التأمينات', 'insurance scheme'],
        example: '',
        permission: PAY_DATA,
      },
      {
        key: 'insuredWage',
        label: 'الأجر المسجل في التأمينات',
        aliases: ['الأجر التأميني', 'insured wage'],
        example: '',
        permission: PAY_DATA,
      },
    ],
  },
  {
    kind: 'opening-stock',
    title: 'رصيد المخزون الافتتاحي',
    about: 'كمية وتكلفة كل صنف في كل مستودع. يُحفظ كمسودات تراجعها ثم ترحّلها.',
    permission: 'inventory.adjustments.create',
    module: 'inventory',
    maxRows: 2000,
    opening: true,
    href: '/inventory/adjustments',
    fields: [
      {
        key: 'sku',
        label: 'رمز الصنف',
        required: true,
        aliases: [
          'الرمز',
          'الكود',
          'كود الصنف',
          'كود المنتج',
          'رمز المنتج',
          'رقم الصنف',
          'sku',
          'code',
          'item code',
          'product code',
        ],
        example: 'A-001',
      },
      {
        key: 'warehouseCode',
        label: 'رمز المستودع',
        hint: 'مطلوب إذا كان لديك أكثر من مستودع.',
        aliases: [
          'المستودع',
          'المخزن',
          'كود المستودع',
          'كود المخزن',
          'warehouse',
          'warehouse code',
          'store',
        ],
        example: 'MAIN',
      },
      {
        key: 'qty',
        label: 'الكمية',
        required: true,
        aliases: [
          'الرصيد',
          'الكمية المتاحة',
          'كمية',
          'المخزون',
          'quantity',
          'qty',
          'stock',
          'on hand',
          'stock balance',
        ],
        example: '100',
      },
      {
        key: 'unitCost',
        label: 'تكلفة الوحدة',
        required: true,
        aliases: [
          'التكلفة',
          'سعر التكلفة',
          'سعر الشراء',
          'متوسط التكلفة',
          'cost',
          'unit cost',
          'average cost',
          'purchase price',
          'buying price',
        ],
        example: '18.75',
      },
      {
        key: 'lotCode',
        label: 'التشغيلة / الرقم التسلسلي',
        hint: 'للأصناف المتتبعة فقط.',
        aliases: [
          'التشغيلة',
          'رقم التشغيلة',
          'الدفعة',
          'رقم الدفعة',
          'الرقم التسلسلي',
          'lot',
          'batch',
          'batch number',
          'serial number',
        ],
        example: '',
      },
      {
        key: 'expiryDate',
        label: 'تاريخ الانتهاء',
        aliases: ['تاريخ الصلاحية', 'الصلاحية', 'expiry', 'expiry date', 'expiration date'],
        example: '',
      },
    ],
  },
  {
    kind: 'opening-balances',
    title: 'الأرصدة الافتتاحية',
    about: 'أرصدة الحسابات والعملاء والموردين في قيد افتتاحي واحد. يُحفظ كمسودة تراجعها ثم ترحّلها.',
    permission: 'accounting.journal.create',
    module: 'accounting',
    maxRows: 2000,
    opening: true,
    href: '/accounting/journal',
    fields: [
      {
        key: 'accountCode',
        label: 'رمز الحساب',
        required: true,
        aliases: [
          'الرمز',
          'الكود',
          'رقم الحساب',
          'كود الحساب',
          'code',
          'account code',
          'account number',
        ],
        example: '1101',
      },
      {
        key: 'debit',
        label: 'مدين',
        required: true,
        aliases: ['المدين', 'رصيد مدين', 'الرصيد المدين', 'debit', 'dr', 'debit balance'],
        example: '5000',
      },
      {
        key: 'credit',
        label: 'دائن',
        required: true,
        aliases: ['الدائن', 'رصيد دائن', 'الرصيد الدائن', 'credit', 'cr', 'credit balance'],
        example: '',
      },
      {
        key: 'partyCode',
        label: 'رمز العميل / المورد',
        hint: 'مطلوب لحسابات العملاء والموردين: سطر لكل عميل أو مورد.',
        aliases: [
          'العميل',
          'المورد',
          'رمز العميل',
          'رمز المورد',
          'كود العميل',
          'كود المورد',
          'customer code',
          'supplier code',
          'party code',
        ],
        example: '',
      },
      {
        key: 'description',
        label: 'البيان',
        aliases: ['الوصف', 'ملاحظات', 'description', 'memo', 'notes'],
        example: 'رصيد أول المدة',
      },
    ],
  },
];

/** Field key to column index. */
export type Mapping = Record<string, number>;

/** Headings compared without case, Arabic spelling variants, brackets or punctuation. */
export function headingKey(text: string): string {
  return normalize(
    text
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[*:_./\\|-]+/g, ' '),
  );
}

const column = (key: string, label: string, aliases: string[]): ImportField => ({
  key,
  label,
  aliases,
  example: '',
});

/** The columns of a bank statement. The bank's debit is money out of the account. */
export const BANK_STATEMENT: ImportType = {
  kind: 'bank-statement',
  title: 'كشف البنك',
  about: '',
  permission: 'accounting.journal.post',
  module: 'accounting',
  maxRows: 5000,
  href: '/accounting/bank-reconciliation',
  fields: [
    column('date', 'التاريخ', [
      'تاريخ العملية',
      'تاريخ الحركة',
      'تاريخ القيمة',
      'date',
      'transaction date',
      'value date',
      'posting date',
    ]),
    column('description', 'البيان', [
      'الوصف',
      'التفاصيل',
      'تفاصيل العملية',
      'description',
      'details',
      'narrative',
      'transaction details',
    ]),
    column('amount', 'المبلغ', ['قيمة العملية', 'amount', 'transaction amount']),
    column('debit', 'سحب (مدين)', [
      'مدين',
      'سحب',
      'المبلغ المدين',
      'debit',
      'debit amount',
      'withdrawal',
      'withdrawals',
    ]),
    column('credit', 'إيداع (دائن)', [
      'دائن',
      'إيداع',
      'المبلغ الدائن',
      'credit',
      'credit amount',
      'deposit',
      'deposits',
    ]),
  ],
};

/**
 * A shop's plain «السعر» is what its shopper pays; elsewhere it is the price before tax. The
 * template's sample row fills one of the two price columns only, as a file must.
 */
export function withPriceMeaning(type: ImportType, taxInside: boolean): ImportType {
  if (type.kind !== 'items' || !taxInside) return type;
  return {
    ...type,
    fields: type.fields.map((f) => {
      if (f.key === 'salePrice') {
        return { ...f, aliases: f.aliases.filter((a) => !PLAIN_PRICE.includes(a)), example: '' };
      }
      if (f.key !== 'salePriceGross') return f;
      return { ...f, aliases: [...f.aliases, ...PLAIN_PRICE], example: '29.50' };
    }),
  };
}

/** Like `headingKey`, with the words in brackets kept: «السعر (شامل الضريبة)» says which price. */
const fullKey = (text: string) => headingKey(text.replace(/[()[\]]/g, ' '));

export function autoMap(type: ImportType, headings: string[]): Mapping {
  const used = new Set<number>();
  const map: Mapping = {};
  let keyOf = fullKey;
  let keys = headings.map(keyOf);
  const take = (field: ImportField, name: string) => {
    const at = keys.findIndex((k, i) => k !== '' && k === keyOf(name) && !used.has(i));
    if (at < 0 || field.key in map) return;
    map[field.key] = at;
    used.add(at);
  };
  for (const f of type.fields) for (const name of [f.label, ...f.aliases]) take(f, name);
  keyOf = headingKey;
  keys = headings.map(keyOf);
  // Every field's own label first, so another field's alias cannot take its column.
  for (const f of type.fields) take(f, f.label);
  for (const f of type.fields) for (const a of f.aliases) take(f, a);
  return map;
}

/** Exports often start with a title. The heading row is the one that names the most fields. */
export function findHeader(type: ImportType, rows: SheetRow[]): number {
  let best = 0;
  let score = 0;
  rows.slice(0, 15).forEach((r, i) => {
    const found = Object.keys(autoMap(type, r.cells)).length;
    if (found > score) {
      best = i;
      score = found;
    }
  });
  return best;
}

export interface MappedRow {
  row: number;
  values: Record<string, string>;
}

/** The mapped cells of every row under the heading; rows with nothing mapped are left out. */
export function mapRows(rows: SheetRow[], header: number, mapping: Mapping): MappedRow[] {
  const out: MappedRow[] = [];
  for (const r of rows.slice(header + 1)) {
    const values: Record<string, string> = {};
    for (const [key, at] of Object.entries(mapping)) {
      const v = r.cells[at] ?? '';
      // The longest field the server takes is 500 characters: a longer one is still refused there.
      if (v.trim() !== '') values[key] = v.slice(0, 1000);
    }
    if (Object.keys(values).length > 0) out.push({ row: r.n, values });
  }
  return out;
}

/** The template a user downloads: headings, and one sample row to replace. */
export function templateRows(type: ImportType): string[][] {
  return [type.fields.map((f) => f.label), type.fields.map((f) => f.example)];
}

// A mapping corrected by hand is remembered on this device for the next file with the same headings.
// Only headings and field names are kept, never the file's data.
const storeKey = (type: ImportType, headings: string[]) =>
  // Items are on a second key: a price column remembered before tax-inside prices must not stick.
  `trova.import.${type.kind === 'items' ? 'items2' : type.kind}.${headings.map(headingKey).join('|')}`.slice(
    0,
    2000,
  );

export function savedMapping(type: ImportType, headings: string[]): Mapping | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storeKey(type, headings)) ?? 'null');
    if (!raw || typeof raw !== 'object') return null;
    const known = new Set(type.fields.map((f) => f.key));
    return Object.fromEntries(
      Object.entries(raw).filter(
        ([k, v]) => known.has(k) && Number.isInteger(v) && v >= 0 && v < headings.length,
      ),
    );
  } catch {
    return null;
  }
}

export function saveMapping(type: ImportType, headings: string[], mapping: Mapping): void {
  try {
    localStorage.setItem(storeKey(type, headings), JSON.stringify(mapping));
  } catch {
    // Private mode or a full store: the mapping is simply not remembered.
  }
}
