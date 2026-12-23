/** Error codes of recurring documents, in the words the user reads. */
export const RECURRING_ERRORS: Record<string, string> = {
  RECURRING_NOT_FOUND: 'القالب غير موجود.',
  RECURRING_TEMPLATE_INVALID: 'بيانات القالب غير مكتملة أو غير صحيحة.',
  RECURRING_END_BEFORE_START: 'تاريخ النهاية لا يسبق تاريخ البداية.',
  RECURRING_DATE_OUT_OF_RANGE:
    'تاريخ البداية أو النهاية خارج المدى المسموح (من قبل سنتين حتى 2100).',
  RECURRING_HAS_PENDING: 'للقالب سندات تنتظر التأكيد. أكّدها أو تخطّها قبل حذفه.',
  RECURRING_TEMPLATE_CHANGED: 'عُدّل القالب بعد عرضه. راجع المبلغ ثم أكّد من جديد.',
  RECURRING_SOURCE_UNSUPPORTED: 'هذا المستند لا يمكن تكراره.',
  RECURRING_OWNER_NOT_ALLOWED:
    'من حفظ القالب لم تعد له صلاحية إنشاء هذا المستند. احفظ القالب من جديد بحساب له الصلاحية.',
  OCCURRENCE_ALREADY_HANDLED: 'هذا الموعد تم التعامل معه بالفعل. حدّث الصفحة.',
  FX_RECURRING_UNSUPPORTED: 'المستندات المتكررة بعملة الشركة فقط.',
  GENERATION_FAILED: 'تعذّر إنشاء المستند. راجع سطور القالب واحفظه من جديد.',
};
