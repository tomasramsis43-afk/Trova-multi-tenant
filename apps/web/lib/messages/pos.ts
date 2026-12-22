/** Error codes of the POS API: why a sale did not post or was refused, in the words a manager reads. */
export const POS_ERRORS: Record<string, string> = {
  DEVICE_REVOKED: 'الجهاز موقوف.',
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
  NUMBER_NOT_RESERVED: 'رقم البيعة خارج الأرقام المحجوزة للجهاز.',
};

/** Accepted, but someone should look. */
export const POS_FLAG: Record<string, string> = {
  PRICE_DIFFERS: 'السعر يخالف سعر الصنف',
  DISCOUNT_HIGH: 'خصم أعلى من 10%',
};
