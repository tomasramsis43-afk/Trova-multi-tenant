import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const DEVICE: Column = { key: 'device', title: 'الجهاز' };
const CASHIER: Column = { key: 'cashier', title: 'الكاشير' };
const RECEIPT: Column = { key: 'receipt', title: 'رقم الإيصال' };
const METHOD: Column = { key: 'method', title: 'طريقة الدفع', labels: { _cash: 'نقدًا' } };
const MOVED_IN: Column = { key: 'movedIn', title: 'نقد مُضاف', type: 'money' };
const MOVED_OUT: Column = { key: 'movedOut', title: 'نقد مسحوب', type: 'money' };
const AVERAGE: Column = { key: 'average', title: 'متوسط الفاتورة', type: 'money' };

const TOTALS: readonly Column[] = [
  { key: 'tickets', title: 'عدد الفواتير', type: 'count' },
  { key: 'sales', title: 'إجمالي المبيعات', type: 'money' },
  { key: 'returnCount', title: 'عدد المرتجعات', type: 'count' },
  { key: 'returned', title: 'قيمة المرتجعات', type: 'money' },
  { key: 'total', title: 'صافي المبيعات شامل الضريبة', type: 'money' },
  AVERAGE,
];

export const POS_REPORTS: readonly ReportInfo[] = [
  {
    id: 'pos-daily',
    title: 'المبيعات اليومية لنقاط البيع',
    about:
      'فواتير كل يوم ومرتجعاته وصافيه، والنقد وغير النقد المقبوض من الأجهزة بعد المردود. تشمل العمليات المرحَّلة فقط.',
    group: 'pos',
    period: 'range',
    bar: 'total',
    figures: [AVERAGE],
    columns: [
      DAY,
      ...TOTALS,
      { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' },
      { key: 'tax', title: 'الضريبة', type: 'money' },
      { key: 'cash', title: 'المقبوض نقدًا', type: 'money' },
      { key: 'nonCash', title: 'المقبوض بغير النقد', type: 'money' },
    ],
  },
  {
    id: 'pos-hours',
    title: 'ساعات ذروة البيع',
    about: 'عدد الفواتير في كل ساعة وكل يوم من أيام الأسبوع، وقيمتها شاملة الضريبة قبل المرتجعات.',
    group: 'pos',
    period: 'range',
    bar: 'tickets',
    columns: [
      { key: 'hour', title: 'الساعة', type: 'time' },
      { key: 'tickets', title: 'عدد الفواتير', type: 'count' },
      { key: 'share', title: 'النسبة', type: 'percent' },
      { key: 'sales', title: 'إجمالي المبيعات', type: 'money' },
      { key: 'sun', title: 'الأحد', type: 'count' },
      { key: 'mon', title: 'الاثنين', type: 'count' },
      { key: 'tue', title: 'الثلاثاء', type: 'count' },
      { key: 'wed', title: 'الأربعاء', type: 'count' },
      { key: 'thu', title: 'الخميس', type: 'count' },
      { key: 'fri', title: 'الجمعة', type: 'count' },
      { key: 'sat', title: 'السبت', type: 'count' },
    ],
  },
  {
    id: 'pos-cashiers',
    title: 'المبيعات حسب الكاشير',
    about:
      'مبيعات ومرتجعات كل مستخدم أرسل العمليات من الجهاز، شاملة الضريبة. لا تشمل الإشعارات الدائنة الصادرة من شاشة المبيعات.',
    group: 'pos',
    period: 'range',
    bar: 'total',
    columns: [CASHIER, ...TOTALS, { key: 'flagged', title: 'عمليات عليها ملاحظات', type: 'count' }],
  },
  {
    id: 'pos-payments',
    title: 'المقبوضات حسب طريقة الدفع',
    about: 'ما قبضته الأجهزة وما ردّته بكل طريقة دفع في العمليات المرحَّلة.',
    group: 'pos',
    period: 'range',
    bar: 'net',
    columns: [
      METHOD,
      { key: 'sales', title: 'عمليات البيع', type: 'count' },
      { key: 'taken', title: 'المقبوض', type: 'money' },
      { key: 'returns', title: 'عمليات الرد', type: 'count' },
      { key: 'back', title: 'المردود', type: 'money' },
      { key: 'net', title: 'الصافي', type: 'money' },
      { key: 'share', title: 'النسبة من المقبوض', type: 'percent' },
    ],
  },
  {
    id: 'pos-shifts',
    title: 'الورديات وفروق النقدية',
    about:
      'الورديات المغلقة حسب يوم الإغلاق: النقد المتوقع والمعدود والفرق. ترحيل عملية وصلت بعد الإغلاق يعدّل المتوقع.',
    group: 'pos',
    period: 'range',
    columns: [
      DAY,
      DEVICE,
      { key: 'openedBy', title: 'فتحها' },
      { key: 'closedBy', title: 'أغلقها' },
      { key: 'opening', title: 'رصيد البداية', type: 'money' },
      { key: 'cashSales', title: 'مبيعات نقدية', type: 'money' },
      { key: 'cashReturns', title: 'مرتجعات نقدية', type: 'money' },
      MOVED_IN,
      MOVED_OUT,
      { key: 'expected', title: 'النقد المتوقع', type: 'money' },
      { key: 'counted', title: 'النقد المعدود', type: 'money' },
      { key: 'difference', title: 'الفرق', type: 'money' },
      {
        key: 'booked',
        title: 'قيد الفرق',
        labels: { posted: 'مرحَّل', open: 'لم يُرحَّل' },
      },
    ],
  },
  {
    id: 'pos-cash-moves',
    title: 'النقد المُضاف والمسحوب من الأدراج',
    about: 'كل مبلغ أُضيف إلى درج أو سُحب منه خلال الوردية، والحساب المقابل وسببه.',
    group: 'pos',
    period: 'range',
    columns: [
      DAY,
      DEVICE,
      MOVED_IN,
      MOVED_OUT,
      { key: 'account', title: 'الحساب المقابل' },
      { key: 'note', title: 'البيان' },
      { key: 'by', title: 'المستخدم' },
    ],
  },
  {
    id: 'pos-items',
    title: 'الأصناف الأكثر مبيعًا في نقاط البيع',
    about:
      'المبيعات قبل الضريبة بعد المرتجعات، والتكلفة كما خرجت من المخزون دون تسويات التكلفة اللاحقة. الأصناف غير المخزنية بلا تكلفة.',
    group: 'pos',
    period: 'range',
    bar: 'net',
    figures: [{ key: 'margin', title: 'هامش الربح للأصناف المخزنية', type: 'percent' }],
    columns: [
      { key: 'sku', title: 'رمز الصنف' },
      { key: 'item', title: 'الصنف' },
      { key: 'qty', title: 'الكمية المباعة', type: 'qty' },
      { key: 'returnedQty', title: 'الكمية المرتجعة', type: 'qty' },
      { key: 'netQty', title: 'صافي الكمية', type: 'qty' },
      { key: 'net', title: 'صافي المبيعات', type: 'money' },
      { key: 'cost', title: 'التكلفة', type: 'money' },
      { key: 'profit', title: 'مجمل الربح', type: 'money' },
      { key: 'margin', title: 'هامش الربح', type: 'percent' },
    ],
  },
  {
    id: 'pos-returns',
    title: 'مرتجعات نقاط البيع',
    about:
      'الإشعارات الدائنة المرحَّلة على فواتير نقاط البيع، ومنها الصادرة من شاشة المبيعات (بلا كاشير).',
    group: 'pos',
    period: 'range',
    columns: [
      DAY,
      {
        key: 'number',
        title: 'رقم الإشعار',
        href: (r: Row) => `/sales/credit-notes/${r.id}`,
      },
      { ...RECEIPT, title: 'إيصال البيع' },
      CASHIER,
      METHOD,
      { key: 'reason', title: 'السبب' },
      { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' },
      { key: 'tax', title: 'الضريبة', type: 'money' },
      { key: 'total', title: 'الإجمالي', type: 'money' },
    ],
  },
  {
    id: 'pos-discounts',
    title: 'الخصومات في نقاط البيع',
    about:
      'فواتير البيع التي عليها خصم، قبل الضريبة، ويشمل العروض ونقاط الولاء. المرتجعات لا تُخصم هنا.',
    group: 'pos',
    period: 'range',
    figures: [{ key: 'share', title: 'نسبة الخصم في الفواتير المعروضة', type: 'percent' }],
    columns: [
      DAY,
      RECEIPT,
      CASHIER,
      { key: 'before', title: 'القيمة قبل الخصم', type: 'money' },
      { key: 'discount', title: 'الخصم', type: 'money' },
      { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' },
      { key: 'share', title: 'نسبة الخصم', type: 'percent' },
      { key: 'points', title: 'نقاط مستبدلة', type: 'count' },
    ],
  },
  {
    id: 'pos-review',
    title: 'عمليات تحتاج إلى مراجعة',
    about:
      'العمليات التي عليها ملاحظة أو لم تُرحَّل بعد، بسطر لكل سبب وبحالتها الآن. لا تشمل العمليات المرفوضة عند الاستلام.',
    group: 'pos',
    period: 'range',
    columns: [
      DAY,
      { key: 'time', title: 'الوقت', type: 'time' },
      RECEIPT,
      { key: 'kind', title: 'النوع', labels: { sale: 'بيع', return: 'مرتجع' } },
      CASHIER,
      {
        key: 'reason',
        title: 'السبب',
        labels: {
          PRICE_DIFFERS: 'سعر مختلف عن المعتمد',
          DISCOUNT_HIGH: 'خصم مرتفع',
          LOYALTY_OVERDRAWN: 'نقاط ولاء تتجاوز الرصيد',
          RETURN_OVER_LIMIT: 'مرتجعات تتجاوز حد الوردية',
          GIFT_CARD_SHORT: 'رصيد البطاقة لا يكفي',
          GIFT_CARD_CASHED: 'رد مبلغ بطاقة هدية بغيرها',
          GIFT_CARD_UNKNOWN: 'بطاقة هدية غير معروفة',
          RX_MISSING: 'دواء مراقب بدون بيانات الوصفة',
          ORDER_MISMATCH: 'لا تطابق طلب المطعم',
          ORDER_PAID_TWICE: 'طلب مدفوع مرتين',
          NOT_POSTED: 'لم تُرحَّل',
        },
      },
      { key: 'total', title: 'المبلغ', type: 'money' },
      {
        key: 'state',
        title: 'الحالة',
        labels: { open: 'بانتظار المراجعة', approved: 'تمت المراجعة', unposted: 'غير مرحَّلة' },
      },
      { key: 'approvedBy', title: 'راجعها' },
    ],
  },
  {
    id: 'pos-devices',
    title: 'المبيعات حسب الفرع والجهاز',
    about: 'مبيعات ومرتجعات كل جهاز بيع في فرعه، شاملة الضريبة.',
    group: 'pos',
    period: 'range',
    bar: 'total',
    columns: [{ key: 'branch', title: 'الفرع' }, DEVICE, ...TOTALS],
  },
];
