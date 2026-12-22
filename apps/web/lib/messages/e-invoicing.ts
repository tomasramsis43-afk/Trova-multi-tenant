/** Error codes of the e-invoicing API, in the words the user reads. */
export const E_INVOICING_ERRORS: Record<string, string> = {
  E_INVOICING_NOT_AVAILABLE: 'الربط بهذه البيئة غير متاح على خادم Trova حاليًا.',
  COUNTRY_NOT_SUPPORTED: 'الربط مع الهيئة متاح للشركات السعودية فقط.',
  SELLER_INCOMPLETE: 'أكمل بيانات الشركة أولًا.',
  SWITCH_OFF_FIRST:
    'الشركة مرتبطة بالبيئة الفعلية وتُصدر فواتير. أوقف الإرسال قبل الربط ببيئة تجربة.',
  CONNECT_BUSY: 'يوجد ربط آخر جارٍ لنفس الشركة. حدّث الصفحة ثم أعد المحاولة.',
  ZATCA_REFUSED: 'رفضت الهيئة الطلب.',
  ZATCA_UNREACHABLE: 'لم تستجب خوادم الهيئة. لم يُحفظ شيء. أعد المحاولة برمز جديد.',
  UNIT_MISSING: 'الشركة غير مرتبطة بالهيئة بعد.',
  CERTIFICATE_EXPIRED: 'انتهت شهادة الربط. أعد الربط برمز جديد.',
  ACK_REQUIRED: 'أكد أنك على علم بنتيجة الإيقاف.',
  E_INVOICING_OFF: 'الإرسال متوقف. شغّله أولًا.',
  E_INVOICE_NOT_FOUND: 'الفاتورة الإلكترونية غير موجودة.',
  NOT_RETRYABLE: 'لا يحتاج هذا المستند إلى إعادة إرسال، أو أُعيد إرساله من قبل.',
  EXEMPTION_INVALID: 'سبب الإعفاء لا يناسب فئة هذه الضريبة.',
};

export interface Problem {
  code: string;
  message?: string;
}

const PROBLEMS: Record<string, string> = {
  SELLER_VAT_INVALID: 'الرقم الضريبي للشركة ناقص أو غير صحيح (15 رقمًا يبدأ وينتهي بالرقم 3).',
  SELLER_CR_MISSING: 'السجل التجاري للشركة ناقص أو غير صحيح.',
  SELLER_ADDRESS_INCOMPLETE:
    'العنوان الوطني للشركة ناقص: الشارع والحي والمدينة ورقم المبنى (4 أرقام) والرمز البريدي (5 أرقام).',
  SELLER_VAT_CHANGED: 'تغيّر الرقم الضريبي للشركة بعد الربط. أعد الربط بالرقم الجديد.',
  UNIT_MISSING: 'الشركة غير مرتبطة بالهيئة.',
  CERTIFICATE_EXPIRED: 'انتهت شهادة الربط. أعد الربط برمز جديد.',
  CERTIFICATE_MISMATCH: 'الشهادة التي أرسلتها الهيئة لا تخص هذا الطلب. أعد المحاولة.',
  BUYER_VAT_INVALID: 'الرقم الضريبي للعميل غير صحيح (15 رقمًا يبدأ وينتهي بالرقم 3).',
  BUYER_IS_SELLER: 'الرقم الضريبي للعميل هو نفسه رقم الشركة.',
  BUYER_ADDRESS_INCOMPLETE: 'عنوان العميل ناقص.',
  BUYER_NATIONAL_ID_MISSING: 'هذا الإعفاء يحتاج رقم الهوية الوطنية للعميل.',
  EXEMPTION_MISSING: 'رمز ضريبة بدون سبب إعفاء',
  TAX_RATE_INVALID: 'نسبة ضريبة لا تقبلها الهيئة (15% أو 5%)',
  FUTURE_DATE: 'تاريخ المستند في المستقبل. أعد الإرسال في يومه.',
  QUANTITY_INVALID: 'في المستند كمية ليست أكبر من صفر.',
  NOT_SENT: 'لم تصل الفاتورة إلى الهيئة بعد محاولات كثيرة.',
};

/** Our own codes are explained; ZATCA's are shown with the text it sent. */
export function problemText(p: Problem): string {
  if (p.code === 'NOT_SENT') return PROBLEMS.NOT_SENT!;
  const known = PROBLEMS[p.code];
  if (known) return p.message ? `${known}: ${p.message}` : known;
  return p.message ? `${p.message} (${p.code})` : p.code;
}
