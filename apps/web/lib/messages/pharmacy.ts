/** Error codes of the pharmacy API, in the words the user reads. */
export const PHARMACY_ERRORS: Record<string, string> = {
  REQUEST_ID_REUSED: 'الدواء اتحفظ قبل كده باسم مختلف. اقفل النافذة وراجع القايمة.',
  DRUG_NOT_FOUND: 'بيانات الدواء غير موجودة.',
  ITEM_NOT_FOUND: 'الصنف غير موجود.',
  SKU_TAKEN: 'كود الصنف مستخدم.',
  BARCODE_TAKEN: 'الباركود مستخدم لصنف آخر.',
  TAX_CODE_NOT_FOUND: 'رمز الضريبة غير موجود.',
};
