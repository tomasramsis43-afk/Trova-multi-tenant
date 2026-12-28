/** Error codes of the POS API: why a sale did not post or was refused, in the words a manager reads. */
export const POS_ERRORS: Record<string, string> = {
  DEVICE_REVOKED: 'الجهاز موقوف.',
  DEVICE_RETIRED: 'كانت على جهاز أُوقف قبل إرسالها.',
  DEVICE_NOT_FOUND: 'الجهاز غير موجود.',
  SALE_NOT_FOUND: 'البيعة غير موجودة.',
  SHIFT_NOT_FOUND: 'البيعة غير مرتبطة بوردية معروفة.',
  POST_FAILED: 'خطأ غير متوقع أثناء الترحيل.',
  TOTAL_MISMATCH: 'إجمالي البيعة على الجهاز يخالف حساب الخادم.',
  BAD_SIGNATURE: 'توقيع البيعة لا يطابق الجهاز.',
  BAD_PAYLOAD: 'محتوى البيعة غير مقروء.',
  WRONG_DEVICE: 'البيعة موقّعة لجهاز آخر.',
  TXN_REUSED: 'رقم العملية مستخدم في بيعة أخرى بمحتوى مختلف.',
  CHAIN_BROKEN: 'تسلسل المبيعات مقطوع: توجد بيعة ناقصة أو معدّلة قبلها.',
  ORIGINAL_NOT_FOUND: 'البيعة الأصلية للمرتجع غير موجودة.',
  ORIGINAL_NOT_POSTED: 'البيعة الأصلية لم تُرحّل بعد. يرحّلها المدير أولًا من إدارة نقاط البيع.',
  RETURN_EXCEEDS_SOLD: 'الكمية المرتجعة أكبر من المتبقي من البيعة.',
  RETURN_OTHER_WAREHOUSE: 'البيعة خرجت من مستودع آخر، ويتم إرجاعها على جهاز من نفس المستودع.',
  RETURN_NEEDS_NETWORK: 'هذه الفاتورة ليست محفوظة على هذا الجهاز. اتصل بالإنترنت للبحث عنها.',
  RECEIPT_NUMBER_INVALID: 'رقم الفاتورة غير صحيح. اكتبه كما هو على الإيصال.',
  PAYMENT_METHOD_NOT_FOUND: 'طريقة الدفع غير موجودة.',
  PAYMENT_METHOD_NAME_TAKEN: 'توجد طريقة دفع بهذا الاسم.',
  ACCOUNT_INVALID: 'الحساب غير صالح: اختر حسابًا نشطًا يقبل الترحيل ومن النوع المطلوب.',
  LOT_REQUIRED: 'الصنف متتبع، والبيعة بدون رقم تشغيلة أو رقم تسلسلي.',
  LOT_NOT_TRACKED: 'البيعة عليها رقم تشغيلة، والصنف لم يعد متتبعًا.',
  LOT_INSUFFICIENT:
    'رصيد التشغيلة أو الرقم التسلسلي لا يكفي. راجع المخزون ثم أعد الترحيل، فقد يكون بيع على جهاز آخر.',
  SERIAL_QTY_MUST_BE_ONE: 'كمية الرقم التسلسلي يجب أن تكون 1.',
  SERIAL_IN_STOCK: 'الرقم التسلسلي موجود في المخزون بالفعل.',
  CASH_DIFFERENCE_ACCOUNT_MISSING: 'اختر حساب فروق الصندوق من «طرق الدفع وفروق الصندوق» أولًا.',
  SHIFT_NOT_CLOSED: 'الوردية ما زالت مفتوحة.',
  NO_CASH_DIFFERENCE: 'لا يوجد فرق في هذه الوردية.',
  NUMBER_NOT_RESERVED: 'رقم البيعة خارج الأرقام المحجوزة للجهاز.',
};

/** Accepted, but someone should look. */
export const POS_FLAG: Record<string, string> = {
  PRICE_DIFFERS: 'السعر يخالف سعر الصنف',
  DISCOUNT_HIGH: 'خصم أعلى من 10%',
  RETURN_OVER_LIMIT: 'مرتجعات تتجاوز حد الكاشير',
  ORDER_PAID_TWICE: 'أصناف الطلب دُفعت أكثر من مرة',
  ORDER_MISMATCH: 'طلب المطعم المرتبط بالبيعة غير موجود',
  LOYALTY_OVERDRAWN: 'صرف نقاط أكثر من رصيد العميل',
};
