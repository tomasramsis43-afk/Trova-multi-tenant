import type { Column, ReportInfo } from './types';

const SKU: Column = { key: 'sku', title: 'الكود' };
const ITEM: Column = { key: 'item', title: 'الصنف' };
const UNIT: Column = { key: 'unit', title: 'الوحدة' };
const ITEM_COLUMNS = [SKU, ITEM, UNIT] as const;

export const INVENTORY_REPORTS: readonly ReportInfo[] = [
  {
    id: 'inv-reorder',
    title: 'اقتراح إعادة الطلب',
    about:
      'الأصناف عند حد الطلب أو دونه. المقترح: حد الطلب مع صرف آخر 30 يومًا، ناقص الرصيد والمطلوب بأوامر الشراء المؤكدة. القيمة بآخر سعر شراء قبل الضريبة.',
    group: 'inventory',
    period: 'now',
    columns: [
      ...ITEM_COLUMNS,
      { key: 'onHand', title: 'الرصيد', type: 'qty' },
      { key: 'level', title: 'حد الطلب', type: 'qty' },
      { key: 'used', title: 'المنصرف في 30 يومًا', type: 'qty' },
      { key: 'onOrder', title: 'تحت التوريد', type: 'qty' },
      { key: 'suggested', title: 'الكمية المقترحة', type: 'qty' },
      { key: 'price', title: 'آخر سعر شراء', type: 'money' },
      { key: 'value', title: 'القيمة التقديرية', type: 'money' },
    ],
  },
  {
    id: 'inv-overstock',
    title: 'المخزون الزائد وأيام التغطية',
    about:
      'أصناف يكفي رصيدها أكثر من 90 يومًا بمعدل البيع والصرف في آخر 90 يومًا. لا يشمل ما لم يُصرف منه شيء، ولا الأصناف الأحدث من 30 يومًا.',
    group: 'inventory',
    period: 'now',
    bar: 'excessValue',
    columns: [
      ...ITEM_COLUMNS,
      { key: 'onHand', title: 'الرصيد', type: 'qty' },
      { key: 'used', title: 'المنصرف في 90 يومًا', type: 'qty' },
      { key: 'cover', title: 'أيام التغطية', type: 'count' },
      { key: 'excess', title: 'الكمية الزائدة', type: 'qty' },
      { key: 'value', title: 'قيمة الرصيد', type: 'money' },
      { key: 'excessValue', title: 'قيمة الزائد', type: 'money' },
    ],
  },
  {
    id: 'inv-movement',
    title: 'حركة الأصناف خلال فترة',
    about:
      'رصيد أول المدة والوارد والمنصرف ورصيد آخرها لكل صنف، بالكمية وبالتكلفة، حسب تاريخ الحركة. التحويلات في عمود مستقل.',
    group: 'inventory',
    period: 'range',
    columns: [
      ...ITEM_COLUMNS,
      { key: 'openingQty', title: 'رصيد أول المدة', type: 'qty' },
      { key: 'openingValue', title: 'قيمة أول المدة', type: 'money' },
      { key: 'inQty', title: 'الوارد', type: 'qty' },
      { key: 'inValue', title: 'قيمة الوارد', type: 'money' },
      { key: 'outQty', title: 'المنصرف', type: 'qty' },
      { key: 'outValue', title: 'قيمة المنصرف', type: 'money' },
      { key: 'transferQty', title: 'صافي التحويلات', type: 'qty' },
      { key: 'transferValue', title: 'قيمة التحويلات', type: 'money' },
      { key: 'costValue', title: 'تسويات التكلفة', type: 'money' },
      { key: 'closingQty', title: 'رصيد آخر المدة', type: 'qty' },
      { key: 'closingValue', title: 'قيمة آخر المدة', type: 'money' },
    ],
  },
  {
    id: 'inv-transfers',
    title: 'التحويلات بين المستودعات',
    about:
      'كميات كل صنف المحولة من مستودع إلى آخر وتكلفتها. يظهر للمستخدم المقيد بفرع ما كان طرفاه ضمن فروعه فقط.',
    group: 'inventory',
    period: 'range',
    columns: [
      { key: 'from', title: 'من مستودع' },
      { key: 'to', title: 'إلى مستودع' },
      ...ITEM_COLUMNS,
      { key: 'transfers', title: 'عدد التحويلات', type: 'count' },
      { key: 'qty', title: 'الكمية', type: 'qty' },
      { key: 'value', title: 'التكلفة', type: 'money' },
    ],
  },
  {
    id: 'inv-adjustments',
    title: 'التسويات وفروق الجرد',
    about:
      'الزيادة والنقص من التسويات المرحلة وفروق الجرد بتكلفتها، والسبب هو الحساب المقابل للقيد. لا تشمل الأرصدة الافتتاحية.',
    group: 'inventory',
    period: 'range',
    columns: [
      { key: 'reason', title: 'السبب (الحساب المقابل)' },
      { key: 'source', title: 'المصدر', labels: { count: 'جرد', manual: 'تسوية يدوية' } },
      ...ITEM_COLUMNS,
      { key: 'documents', title: 'المستندات', type: 'count' },
      { key: 'inQty', title: 'كمية الزيادة', type: 'qty' },
      { key: 'outQty', title: 'كمية النقص', type: 'qty' },
      { key: 'inValue', title: 'قيمة الزيادة', type: 'money' },
      { key: 'outValue', title: 'قيمة النقص', type: 'money' },
      { key: 'net', title: 'صافي الأثر', type: 'money' },
    ],
  },
  {
    id: 'inv-abc',
    title: 'تصنيف الأصناف ABC',
    about:
      'ترتيب الأصناف المخزنية حسب صافي مبيعاتها قبل الضريبة بعد الإشعارات الدائنة: الفئة A أول 80%، وB التالية 15%، وC الباقي.',
    group: 'inventory',
    period: 'range',
    bar: 'net',
    figures: [
      { key: 'a', title: 'أصناف الفئة A', type: 'count' },
      { key: 'b', title: 'أصناف الفئة B', type: 'count' },
      { key: 'c', title: 'أصناف الفئة C', type: 'count' },
    ],
    columns: [
      { key: 'class', title: 'فئة ABC', labels: { A: 'الفئة A', B: 'الفئة B', C: 'الفئة C' } },
      ...ITEM_COLUMNS,
      { key: 'qty', title: 'الكمية المباعة', type: 'qty' },
      { key: 'net', title: 'صافي المبيعات', type: 'money' },
      { key: 'share', title: 'النسبة', type: 'percent' },
      { key: 'cumulative', title: 'النسبة التراكمية', type: 'percent' },
    ],
  },
  {
    id: 'inv-purchase-prices',
    title: 'تغير أسعار شراء الأصناف',
    about:
      'أقل وأعلى ومتوسط وأول وآخر سعر للوحدة الأساسية في فواتير الشراء المرحلة، قبل الضريبة وبعد الخصم. المرتجعات لا تغير السعر.',
    group: 'inventory',
    period: 'range',
    columns: [
      ...ITEM_COLUMNS,
      { key: 'invoices', title: 'الفواتير', type: 'count' },
      { key: 'qty', title: 'الكمية', type: 'qty' },
      { key: 'net', title: 'قيمة المشتريات', type: 'money' },
      { key: 'lowest', title: 'أقل سعر', type: 'money' },
      { key: 'highest', title: 'أعلى سعر', type: 'money' },
      { key: 'average', title: 'متوسط السعر', type: 'money' },
      { key: 'first', title: 'أول سعر', type: 'money' },
      { key: 'last', title: 'آخر سعر', type: 'money' },
      { key: 'change', title: 'نسبة التغير', type: 'percent' },
      { key: 'lastDay', title: 'آخر شراء', type: 'date' },
    ],
  },
];
