/** Error codes of the CRM API, in the words the user reads. */
export const CRM_ERRORS: Record<string, string> = {
  LEAD_NOT_FOUND: 'الفرصة غير موجودة أو حُذفت.',
  LEAD_CLOSED: 'الفرصة مغلقة. أعد فتحها أولًا.',
  LEAD_OPEN: 'الفرصة مفتوحة بالفعل.',
  LEAD_OWNER_NOT_FOUND: 'المسؤول المختار ليس مستخدمًا نشطًا في الشركة.',
  LEAD_NEEDS_CUSTOMER: 'اربط الفرصة بعميل قبل إصدار عرض السعر.',
  LEAD_NEEDS_A_QUOTE: 'يصدر من الفرصة عرض سعر، ثم يُحوّل العرض إلى أمر بيع.',
  LEAD_CUSTOMER_MISMATCH: 'عميل عرض السعر يجب أن يكون عميل الفرصة نفسه.',
  LEAD_HAS_QUOTES: 'للفرصة عروض أسعار، فلا يمكن حذفها أو تغيير عميلها.',
  STAGE_NOT_FOUND: 'المرحلة غير موجودة. حدّث الصفحة.',
  STAGE_IN_USE: 'في المرحلة فرص. اختر مرحلة تنتقل إليها قبل الحذف.',
  LAST_STAGE: 'يجب أن تبقى مرحلة واحدة على الأقل.',
  STAGES_CHANGED: 'تغيّرت المراحل من مستخدم آخر. حدّث الصفحة ثم أعد المحاولة.',
  TOO_MANY_STAGES: 'وصلت إلى أقصى عدد من المراحل.',
  ACTIVITY_NOT_FOUND: 'المتابعة غير موجودة أو حُذفت.',
  NOTE_HAS_NO_DUE_DATE: 'الملاحظة ليس لها موعد.',
};
