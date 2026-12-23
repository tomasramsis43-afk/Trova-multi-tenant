/** Error codes of the marketing API, in the words the user reads. */
export const MARKETING_ERRORS: Record<string, string> = {
  CAMPAIGN_NOT_FOUND: 'الحملة غير موجودة أو حُذفت.',
  CAMPAIGN_NOT_DRAFT: 'الحملة لم تعد مسودة. حدّث الصفحة.',
  CAMPAIGN_NOT_ACTIVE: 'الحملة ليست قيد الإرسال. حدّث الصفحة.',
  RECIPIENT_NOT_FOUND: 'هذا المستلم تم التعامل معه بالفعل. حدّث الصفحة.',
  SUBJECT_REQUIRED: 'اكتب عنوان الرسالة.',
  NO_RECIPIENTS: 'لا يوجد من تصله الرسالة: تأكد من أن للعملاء عناوين صالحة لهذه القناة.',
  TOO_MANY_RECIPIENTS: 'عدد المستلمين أكبر من الحد المسموح للحملة الواحدة (2000).',
  SCHEDULE_IN_PAST: 'اختر موعدًا في المستقبل.',
  MAIL_REJECTED: 'رفض مزود البريد الإرسال. بدون دومين موثّق لا يصل البريد إلا لصاحب حساب الإرسال.',
  EMAIL_ONLY: 'رسالة التجربة للبريد فقط.',
  BAD_ADDRESS: 'العنوان غير صحيح.',
  MODULE_DISABLED: 'القسم المطلوب لهذا الجمهور غير مفعّل لشركتك.',
  LINK_NOT_FOUND: 'الرابط غير صحيح.',
};
