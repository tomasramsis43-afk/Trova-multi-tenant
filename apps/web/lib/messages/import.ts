/** Error codes of the import API that refuse the whole file. */
export const IMPORT_ERRORS: Record<string, string> = {
  IMPORT_HAS_ERRORS: 'في الملف صفوف فيها أخطاء، فلم يُحفظ شيء. صحّحها ثم أعد الفحص.',
  IMPORT_NOTHING_TO_ADD: 'لا توجد صفوف جديدة لإضافتها.',
  IMPORT_CONFLICT: 'أضاف مستخدم آخر أحد هذه الرموز أثناء الاستيراد، فلم يُحفظ شيء. أعد الفحص.',
  ACCOUNTING_NOT_SET_UP: 'أكمل الإعداد الأولي للمحاسبة من شاشة دليل الحسابات أولًا.',
  OPENING_ENTRY_EXISTS:
    'يوجد قيد أرصدة افتتاحية بالفعل. احذفه لو كان مسودة، أو اعكسه لو كان مرحّلًا، ثم أعد الاستيراد.',
  OPENING_ENTRY_LOCKED: 'قيد الأرصدة الافتتاحية لا يُعدّل يدويًا. احذفه وأعد استيراد الملف.',
  OPENING_OFFSET_MUST_BE_EQUITY: 'الحساب المقابل يجب أن يكون من حقوق الملكية ويقبل الترحيل.',
  OFFSET_ACCOUNT_REQUIRED: 'اختر الحساب المقابل.',
  FILE_TOO_LARGE: 'الملف كبير جدًا. قسّمه إلى أكثر من ملف.',
};

/** What is wrong with one cell. */
export const ROW_ERRORS: Record<string, string> = {
  REQUIRED: 'القيمة مطلوبة',
  VALUE_INVALID: 'قيمة غير مقبولة',
  CODE_INVALID: 'الرمز يقبل حروفًا إنجليزية وأرقامًا والعلامات . _ - فقط، بدون مسافات',
  NUMBER_INVALID: 'ليست رقمًا صحيحًا',
  NEGATIVE_NOT_ALLOWED: 'لا تقبل قيمة سالبة',
  WORD_UNKNOWN: 'كلمة غير معروفة',
  DUPLICATE_IN_FILE: 'مكرر في الملف',
  ALREADY_EXISTS: 'موجود في البرنامج من قبل',
  BARCODE_TAKEN: 'الباركود مستخدم لصنف آخر',
  TAX_CODE_NOT_FOUND: 'رمز الضريبة غير موجود أو موقوف',
  PARENT_NOT_FOUND: 'الحساب الأب غير موجود في الدليل ولا في الملف',
  PARENT_HAS_ERRORS: 'الحساب الأب فيه خطأ أو يشير إلى حساب تحته',
  PARENT_MUST_BE_GROUP: 'الحساب الأب ليس تجميعيًا',
  PARENT_TYPE_MISMATCH: 'النوع يخالف نوع الحساب الأب',
  ITEM_NOT_FOUND: 'الصنف غير موجود. استورد الأصناف أولًا',
  ITEM_NOT_STOCKABLE: 'الصنف موقوف أو غير مخزني',
  WAREHOUSE_NOT_FOUND: 'المستودع غير موجود أو موقوف',
  LOT_NOT_TRACKED: 'الصنف غير متتبع بتشغيلات',
  LOT_REQUIRED: 'الصنف متتبع ويحتاج تشغيلة أو رقمًا تسلسليًا',
  SERIAL_QTY_MUST_BE_ONE: 'كمية الرقم التسلسلي يجب أن تكون 1',
  OPENING_STOCK_EXISTS: 'للصنف رصيد افتتاحي في هذا المستودع من قبل',
  BOTH_SIDES: 'السطر فيه مدين ودائن معًا',
  ACCOUNT_NOT_FOUND: 'الحساب غير موجود في الدليل',
  ACCOUNT_NOT_POSTABLE: 'الحساب تجميعي أو موقوف',
  USE_OPENING_STOCK: 'رصيد المخزون يُستورد من ملف «رصيد المخزون الافتتاحي»',
  FOREIGN_CURRENCY_ACCOUNT: 'حساب بعملة أجنبية، سجّل رصيده بقيد يدوي',
  PARTY_REQUIRED: 'اكتب رمز العميل أو المورد',
  PARTY_NOT_FOUND: 'العميل أو المورد غير موجود',
  PARTY_NOT_ALLOWED: 'الرمز يُكتب مع حسابات العملاء والموردين فقط',
};

export const FILE_ERRORS: Record<string, string> = {
  OLD_XLS: 'الملف بصيغة Excel قديمة أو محمي بكلمة مرور. احفظه بصيغة ‎.xlsx ثم ارفعه.',
  NOT_A_TABLE: 'الملف ليس جدول Excel أو CSV. افتحه في Excel واحفظه بصيغة ‎.xlsx ثم ارفعه.',
  FILE_BROKEN: 'تعذّرت قراءة الملف. افتحه في Excel واحفظه من جديد ثم ارفعه.',
  FILE_TOO_LARGE: 'حجم الملف أكبر من 20 ميجابايت.',
};
