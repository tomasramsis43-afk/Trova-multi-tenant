import { ApiError } from './api';

// What a person reads when a call fails. Codes come from the API (docs/API_CONVENTIONS.md).
const MESSAGES: Record<string, string> = {
  NETWORK_ERROR: 'تعذّر الاتصال بالخادم. تحقق من الإنترنت ثم أعد المحاولة.',
  SERVER_ERROR: 'حدث خطأ في الخادم. أعد المحاولة بعد قليل.',
  REQUEST_FAILED: 'لم يكتمل الطلب. أعد المحاولة.',
  VALIDATION_FAILED: 'بعض البيانات غير صحيحة. راجع الحقول ثم أعد المحاولة.',
  RATE_LIMITED: 'محاولات كثيرة في وقت قصير. انتظر بضع دقائق ثم أعد المحاولة.',
  NOT_SIGNED_IN: 'انتهت الجلسة. سجّل الدخول من جديد.',
  SESSION_EXPIRED: 'انتهت الجلسة. سجّل الدخول من جديد.',
  CSRF_CHECK_FAILED: 'انتهت صلاحية الصفحة. أعد تحميلها ثم حاول مرة أخرى.',
  INVALID_CREDENTIALS: 'البريد الإلكتروني أو كلمة المرور غير صحيحة.',
  EMAIL_NOT_VERIFIED: 'لم يتم تأكيد بريدك الإلكتروني بعد. افتح رسالة التأكيد أو اطلب رسالة جديدة.',
  TOKEN_INVALID_OR_EXPIRED: 'الرابط غير صالح أو انتهت صلاحيته. اطلب رابطًا جديدًا.',
  MFA_REQUIRED: 'أدخل رمز التحقق من تطبيق المصادقة لإكمال الدخول.',
  MFA_CODE_INVALID: 'الرمز غير صحيح أو انتهت صلاحيته. أدخل الرمز الظاهر الآن في التطبيق.',
  MFA_ALREADY_ENABLED: 'التحقق بخطوتين مفعّل بالفعل على حسابك.',
  MFA_NO_PENDING_SETUP: 'ابدأ الإعداد من جديد ثم أدخل الرمز.',
  MFA_SETUP_REQUIRED: 'فعّل التحقق بخطوتين أولًا، فهو مطلوب لمالك الشركة.',
  NO_ACTIVE_COMPANY: 'اختر شركة أو أنشئ شركة جديدة أولًا.',
  NOT_A_MEMBER: 'لست عضوًا في هذه الشركة.',
  PERMISSION_DENIED: 'ليست لديك صلاحية لهذا الإجراء. اطلبها من مالك الشركة.',
  MODULE_DISABLED: 'هذه الوحدة غير مفعّلة في اشتراك الشركة.',
  SUBSCRIPTION_INACTIVE: 'الاشتراك غير نشط، لذلك يمكنك العرض والتصدير فقط.',
  NOT_FOUND: 'العنصر غير موجود أو تم حذفه.',
  INVITATION_INVALID: 'الدعوة غير صالحة أو انتهت صلاحيتها.',
};

export function messageFor(err: unknown): string {
  if (err instanceof ApiError) return MESSAGES[err.code] ?? MESSAGES.REQUEST_FAILED!;
  return MESSAGES.REQUEST_FAILED!;
}
