/** Error codes of the assets API, in the words the user reads. */
export const ASSETS_ERRORS: Record<string, string> = {
  CATEGORY_CODE_TAKEN: 'رمز الفئة مستخدم من قبل.',
  CATEGORY_NOT_FOUND: 'فئة الأصل غير موجودة.',
  ACCOUNT_INVALID: 'الحساب المختار غير صالح لهذه العملية. اختر حسابًا فرعيًا نشطًا من النوع المطلوب.',
  ASSET_CODE_TAKEN: 'رمز الأصل مستخدم من قبل.',
  ASSET_NOT_FOUND: 'الأصل غير موجود.',
  ASSET_DISPOSED: 'الأصل مستبعد بالفعل.',
  AMOUNT_INVALID:
    'راجع المبالغ: التكلفة أكبر من صفر، ولا تقل عن مجموع قيمة الخردة والإهلاك السابق، وبكسور تقبلها العملة.',
  OPENING_WITH_PURCHASE: 'الأصل المشترى الآن لا يقبل إهلاكًا سابقًا.',
  VAT_WITHOUT_PURCHASE: 'ضريبة القيمة المضافة تُسجَّل مع الشراء الجديد فقط.',
  OPENING_MONTHS_INVALID: 'عدد الأشهر المهلكة سابقًا يبلغ العمر الإنتاجي مع بقاء قيمة غير مهلكة.',
  START_BEFORE_ACQUISITION: 'بداية الإهلاك قبل تاريخ الاقتناء.',
  DEPRECIATION_GAP: 'يوجد شهر أقدم لم يُهلك بعد. شغّل الأشهر بالترتيب.',
  NOTHING_TO_DEPRECIATE: 'لا توجد أصول مستحقة للإهلاك في هذا الشهر.',
  PROCEEDS_ACCOUNT_INVALID: 'اختر حساب التحصيل عند وجود قيمة بيع، واتركه فارغًا دون قيمة.',
  DISPOSAL_EXISTS: 'يوجد استبعاد مسجل أو بانتظار الموافقة لهذا الأصل.',
  DISPOSAL_NOT_OPEN: 'طلب الاستبعاد ليس مفتوحًا.',
  DISPOSAL_BEFORE_ACQUISITION: 'تاريخ الاستبعاد قبل تاريخ الاقتناء.',
  DEPRECIATED_AFTER_DISPOSAL: 'سُجّل إهلاك في شهر الاستبعاد أو بعده. اختر تاريخًا لاحقًا.',
  DEPRECIATION_BEHIND: 'أكمل الإهلاك حتى الشهر السابق لتاريخ الاستبعاد أولًا.',
  CONTROL_ACCOUNT_MISSING: 'أحد حسابات الرقابة غير مُعدّ. أكمل إعداد المحاسبة أولًا.',
};
