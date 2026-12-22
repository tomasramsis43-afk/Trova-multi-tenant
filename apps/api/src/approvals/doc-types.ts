// Documents that can go through approval. Each module adds its own when it lands;
// the module then calls ApprovalsService.submit() and reacts to the decision.

export interface DocTypeDef {
  key: string;
  module: string;
  nameAr: string;
  nameEn: string;
}

export const DOC_TYPES: readonly DocTypeDef[] = [
  { key: 'sales.quote', module: 'sales', nameAr: 'عرض سعر', nameEn: 'Sales quote' },
  { key: 'sales.order', module: 'sales', nameAr: 'أمر بيع', nameEn: 'Sales order' },
  { key: 'sales.invoice', module: 'sales', nameAr: 'فاتورة مبيعات', nameEn: 'Sales invoice' },
  { key: 'sales.credit_note', module: 'sales', nameAr: 'إشعار دائن', nameEn: 'Credit note' },
  { key: 'purchases.order', module: 'purchases', nameAr: 'أمر شراء', nameEn: 'Purchase order' },
  {
    key: 'purchases.invoice',
    module: 'purchases',
    nameAr: 'فاتورة مشتريات',
    nameEn: 'Purchase invoice',
  },
  {
    key: 'purchases.return',
    module: 'purchases',
    nameAr: 'مرتجع مشتريات',
    nameEn: 'Purchase return',
  },
  { key: 'payments.payment', module: 'accounting', nameAr: 'سند صرف', nameEn: 'Payment' },
  { key: 'accounting.journal', module: 'accounting', nameAr: 'قيد يومية', nameEn: 'Journal entry' },
  {
    key: 'inventory.adjustment',
    module: 'inventory',
    nameAr: 'تسوية مخزون',
    nameEn: 'Stock adjustment',
  },
  { key: 'payroll.run', module: 'payroll', nameAr: 'مسير رواتب', nameEn: 'Payroll' },
  {
    key: 'fixed_assets.disposal',
    module: 'fixed_assets',
    nameAr: 'استبعاد أصل',
    nameEn: 'Asset disposal',
  },
] as const;

export const DOC_TYPE_KEYS = new Set(DOC_TYPES.map((d) => d.key));
