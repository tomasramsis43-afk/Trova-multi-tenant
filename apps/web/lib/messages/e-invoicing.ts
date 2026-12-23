import { tr } from '../i18n';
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
  ETA_COUNTRY: 'الربط مع مصلحة الضرائب المصرية متاح للشركات المصرية فقط.',
  ETA_NOT_CONNECTED: 'الشركة غير مرتبطة بمصلحة الضرائب بعد.',
  ETA_CREDENTIALS_REFUSED: 'رفضت المصلحة بيانات الدخول. راجع Client ID وClient Secret.',
  ETA_UNREACHABLE: 'لم تستجب خوادم المصلحة. لم يُحفظ شيء. أعد المحاولة بعد قليل.',
  ETA_CODE_NOT_OURS:
    'كود EGS يبدأ بـ EG ثم رقم التسجيل الضريبي للشركة، مثل EG-123456789-ITEM1. لم يُحفظ شيء.',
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
  ETA_SELLER_NUMBER_INVALID: 'رقم التسجيل الضريبي للشركة ناقص أو غير صحيح (9 أرقام).',
  ETA_SELLER_ADDRESS_INCOMPLETE:
    'عنوان الشركة ناقص: المحافظة والمدينة أو المنطقة والشارع ورقم المبنى.',
  ETA_CURRENCY_UNSUPPORTED: 'الإرسال متاح للشركات التي عملتها الأساسية الجنيه المصري فقط.',
  ETA_SELLER_CHANGED: 'تغيّر رقم التسجيل الضريبي للشركة بعد الربط. أعد الربط بالرقم الجديد.',
  ETA_BUYER_NUMBER_INVALID: 'رقم التسجيل الضريبي للعميل غير صحيح (9 أرقام).',
  ETA_BUYER_ADDRESS_INCOMPLETE:
    'عنوان العميل ناقص: المحافظة والمدينة أو المنطقة والشارع ورقم المبنى.',
  ETA_BUYER_NATIONAL_ID_MISSING:
    'فاتورة لفرد بقيمة 25,000 جنيه أو أكثر تحتاج رقمه القومي (14 رقمًا).',
  ETA_EXPORT_UNSUPPORTED: 'فواتير العملاء خارج مصر (التصدير) لا تُرسل من البرنامج بعد.',
  ETA_ITEM_CODE_MISSING: 'صنف بدون كود لدى المصلحة',
  ETA_TAX_SUBTYPE_MISSING: 'رمز ضريبة بدون سبب إعفاء لدى المصلحة',
  ETA_ORIGINAL_NOT_ACCEPTED: 'الفاتورة الأصلية لم تقبلها المصلحة. أصلحها أولًا ثم أعد الإرسال.',
  ETA_NO_VERDICT: 'استلمتها المصلحة ولم تصل نتيجة الفحص. اضغط إعادة الإرسال للسؤال عنها مرة أخرى.',
  ETA_INVALID: 'رفضتها المصلحة بدون ذكر السبب. راجعها من بوابة الفاتورة الإلكترونية.',
  FUTURE_DATE: 'تاريخ المستند في المستقبل. أعد الإرسال في يومه.',
  QUANTITY_INVALID: 'في المستند كمية ليست أكبر من صفر.',
  FX_EINVOICE_UNSUPPORTED: 'فاتورة بعملة أجنبية: الإرسال للجهة الضريبية غير مدعوم لها حاليًا.',
  NOT_SENT: 'لم تصل الفاتورة إلى الجهة الضريبية بعد محاولات كثيرة.',
};

/** Our own codes are explained; ZATCA's are shown with the text it sent. */
export function problemText(p: Problem): string {
  if (p.code === 'NOT_SENT') return tr(PROBLEMS.NOT_SENT!);
  const known = PROBLEMS[p.code];
  if (known) return p.message ? `${tr(known)}: ${p.message}` : tr(known);
  return p.message ? `${p.message} (${p.code})` : p.code;
}
