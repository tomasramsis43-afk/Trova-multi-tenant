import { ApiError } from '../api';

const BUSY = 'محاولات كثيرة في وقت قصير. انتظر بضع دقائق ثم أعد المحاولة.';

const MESSAGES: Record<string, string> = {
  SITE_NOT_FOUND: 'هذا الموقع غير متاح حاليًا.',
  SHOP_CLOSED: 'المتجر لا يستقبل طلبات حاليًا.',
  CART_CHANGED: 'تغيّر توفر بعض المنتجات. راجع السلة ثم أكد الطلب من جديد.',
  PRICE_CHANGED: 'تغيّر السعر منذ أن فتحت الصفحة. راجع الإجمالي الجديد ثم أكد الطلب.',
  COUPON_NOT_USABLE: 'الكوبون لم يعد صالحًا. راجع الإجمالي ثم أعد المحاولة.',
  BELOW_MINIMUM: 'قيمة المنتجات أقل من الحد الأدنى للطلب.',
  ADDRESS_NEEDED: 'اكتب المدينة والعنوان ليصلك الطلب.',
  PAYMENT_METHOD_OFF: 'طريقة الدفع هذه لم تعد متاحة. اختر طريقة أخرى.',
  VALIDATION_FAILED: 'بعض البيانات غير صحيحة. راجع الحقول ثم أعد المحاولة.',
  DELIVERY_METHOD_NOT_FOUND: 'طريقة الاستلام هذه لم تعد متاحة. اختر طريقة أخرى.',
  DELIVERY_UNAVAILABLE: 'التوصيل غير متاح الآن. اختر طريقة استلام أخرى.',
  APPOINTMENTS_OFF: 'استقبال طلبات المواعيد متوقف حاليًا. تواصل معنا بطريقة أخرى.',
  REQUESTS_FULL: 'تعذر استقبال الطلب الآن. اتصل بالمنشأة لتحديد موعدك.',
  DATE_RANGE: 'اختر يومًا من اليوم وحتى 60 يومًا.',
  PROVIDER_NOT_FOUND: 'هذا الطبيب لم يعد متاحًا. اختر غيره.',
  DEPARTMENT_NOT_FOUND: 'هذا القسم لم يعد متاحًا. اختر غيره.',
  BOOKING_OFF: 'استقبال طلبات الحجز متوقف حاليًا. تواصل معنا بطريقة أخرى.',
  TOO_MANY_GUESTS: 'عدد الأشخاص أكبر من سعة هذا النوع.',
  ROOM_TYPE_NOT_FOUND: 'هذا النوع لم يعد متاحًا. اختر غيره.',
  CONTACT_FORM_OFF: 'استقبال الرسائل متوقف حاليًا. تواصل معنا بطريقة أخرى.',
  ORDER_NOT_FOUND: 'لم نجد هذا الطلب. تأكد من الرابط.',
  NOT_FOUND: 'لم نجد المطلوب. ربما حُذف أو تغيّر.',
  RATE_LIMITED: BUSY,
  TOO_MANY_ATTEMPTS: BUSY,
  NETWORK_ERROR: 'تعذر الاتصال. تأكد من الإنترنت ثم أعد المحاولة.',
  SERVER_ERROR: 'الخدمة لا تستجيب الآن. أعد المحاولة بعد دقيقة.',
};

export function visitorError(e: unknown): string {
  const code = e instanceof ApiError ? (e.status === 429 ? 'RATE_LIMITED' : e.code) : '';
  return MESSAGES[code] ?? 'تعذر إتمام العملية. أعد المحاولة.';
}
