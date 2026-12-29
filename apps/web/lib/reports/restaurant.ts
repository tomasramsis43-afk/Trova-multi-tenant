import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const KINDS = { dine_in: 'داخل المطعم', takeaway: 'سفري', delivery: 'توصيل' };
const KIND: Column = { key: 'kind', title: 'نوع الطلب', labels: KINDS };

const TAKINGS: readonly Column[] = [
  { key: 'orders', title: 'الطلبات', type: 'count' },
  { key: 'guests', title: 'الضيوف', type: 'count' },
  { key: 'sales', title: 'المبيعات', type: 'money' },
  { key: 'returns', title: 'المرتجعات', type: 'money' },
  { key: 'net', title: 'صافي الإيراد', type: 'money' },
  { key: 'avgOrder', title: 'متوسط الطلب', type: 'money' },
  { key: 'perGuest', title: 'متوسط الضيف', type: 'money' },
];

const COSTS: readonly Column[] = [
  { key: 'cost', title: 'تكلفة المواد الخام', type: 'money' },
  { key: 'margin', title: 'هامش الربح', type: 'money' },
  { key: 'costShare', title: 'نسبة التكلفة', type: 'percent' },
];

const PREPARED: readonly Column[] = [
  { key: 'qty', title: 'الكمية المحضرة', type: 'count' },
  { key: 'average', title: 'متوسط التحضير', type: 'duration' },
  { key: 'longest', title: 'أطول تحضير', type: 'duration' },
];

export const RESTAURANT_REPORTS: readonly ReportInfo[] = [
  {
    id: 'rest-daily',
    title: 'حركة الطلبات اليومية',
    about:
      'الطلبات المدفوعة وضيوفها ومتوسطاتها لكل يوم، من فواتير الكاشير المرتبطة بها قبل الضريبة.',
    group: 'restaurant',
    period: 'range',
    bar: 'net',
    columns: [DAY, ...TAKINGS],
    figures: [
      { key: 'avgOrder', title: 'متوسط الطلب', type: 'money' },
      { key: 'perGuest', title: 'متوسط الضيف', type: 'money' },
      { key: 'mismatched', title: 'مبيعات لا تطابق طلبها، غير مشمولة', type: 'money' },
    ],
  },
  {
    id: 'rest-kinds',
    title: 'المبيعات حسب نوع الطلب',
    about: 'الصالة والسفري والتوصيل: عدد الطلبات المدفوعة وصافي إيرادها قبل الضريبة.',
    group: 'restaurant',
    period: 'range',
    bar: 'net',
    columns: [KIND, ...TAKINGS, { key: 'share', title: 'النسبة من الإيراد', type: 'percent' }],
  },
  {
    id: 'rest-menu',
    title: 'هندسة قائمة الطعام',
    about:
      'شعبية كل صنف وربحيته قبل الضريبة. التكلفة من حركات المخزون، وتُوزَّع المواد الخام للفاتورة حسب قائمة المكونات الحالية، دون فروق التكلفة اللاحقة، وما لا تُعرف تكلفته لا يُصنَّف. أقصى فترة سنة.',
    group: 'restaurant',
    period: 'range',
    bar: 'net',
    columns: [
      { key: 'name', title: 'الصنف' },
      { key: 'section', title: 'القسم' },
      { key: 'qty', title: 'الكمية المباعة', type: 'qty' },
      { key: 'net', title: 'صافي الإيراد', type: 'money' },
      ...COSTS,
      { key: 'unitMargin', title: 'هامش الوحدة', type: 'money' },
      {
        key: 'class',
        title: 'التصنيف',
        labels: {
          star: 'نجم: رائج ومربح',
          plowhorse: 'رائج منخفض الهامش',
          puzzle: 'مربح قليل الطلب',
          dog: 'قليل الطلب والربح',
        },
      },
    ],
  },
  {
    id: 'rest-sections',
    title: 'المبيعات حسب أقسام القائمة',
    about:
      'إيراد كل قسم وتكلفة مواده الخام قبل الضريبة، حسب أقسام القائمة الحالية. الهامش لما عُرفت تكلفته فقط. أقصى فترة سنة.',
    group: 'restaurant',
    period: 'range',
    bar: 'net',
    columns: [
      { key: 'section', title: 'القسم' },
      { key: 'qty', title: 'الكمية المباعة', type: 'qty' },
      { key: 'net', title: 'صافي الإيراد', type: 'money' },
      { key: 'share', title: 'النسبة من الإيراد', type: 'percent' },
      ...COSTS,
      { key: 'uncosted', title: 'إيراد بلا تكلفة معروفة', type: 'money' },
    ],
  },
  {
    id: 'rest-ingredients',
    title: 'استهلاك المواد الخام',
    about: 'ما صُرف من المخزون تلقائيًا حسب قوائم المكونات مع المبيعات، بتكلفته وقت الصرف.',
    group: 'restaurant',
    period: 'range',
    bar: 'cost',
    columns: [
      { key: 'sku', title: 'رمز الصنف' },
      { key: 'name', title: 'المادة الخام' },
      { key: 'unit', title: 'الوحدة' },
      { key: 'qty', title: 'الكمية المستهلكة', type: 'qty' },
      { key: 'cost', title: 'التكلفة', type: 'money' },
      { key: 'share', title: 'النسبة من التكلفة', type: 'percent' },
    ],
  },
  {
    id: 'rest-tables',
    title: 'دوران الطاولات',
    about:
      'طلبات كل طاولة المدفوعة وإيرادها قبل الضريبة، ومتوسط المدة من فتح الطلب حتى تسجيل سداده.',
    group: 'restaurant',
    period: 'range',
    bar: 'net',
    columns: [
      { key: 'area', title: 'المنطقة' },
      { key: 'table', title: 'الطاولة' },
      { key: 'seats', title: 'المقاعد', type: 'count' },
      ...TAKINGS,
      { key: 'minutes', title: 'متوسط مدة الجلسة', type: 'duration' },
    ],
  },
  {
    id: 'rest-hours',
    title: 'ساعات الذروة',
    about: 'الطلبات المفتوحة في كل ساعة من أيام الأسبوع، ومنها ما أُلغي لاحقًا.',
    group: 'restaurant',
    period: 'range',
    bar: 'orders',
    columns: [
      { key: 'hour', title: 'الساعة', type: 'time' },
      { key: 'orders', title: 'الطلبات', type: 'count' },
      { key: 'guests', title: 'الضيوف', type: 'count' },
      { key: 'share', title: 'النسبة من الطلبات', type: 'percent' },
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
    id: 'rest-waiters',
    title: 'أداء النادلين',
    about: 'الطلبات المدفوعة وإيرادها قبل الضريبة حسب المستخدم الذي فتح الطلب.',
    group: 'restaurant',
    period: 'range',
    bar: 'net',
    columns: [{ key: 'waiter', title: 'المستخدم' }, ...TAKINGS],
  },
  {
    id: 'rest-cancellations',
    title: 'الأصناف والطلبات الملغاة',
    about: 'كل إلغاء لصنف أُرسل إلى المطبخ أو لطلب كامل، بسببه ومن نفّذه.',
    group: 'restaurant',
    period: 'range',
    columns: [
      DAY,
      { key: 'time', title: 'الوقت', type: 'time' },
      {
        key: 'number',
        title: 'رقم الطلب',
        href: (r: Row) => `/restaurant/orders/${r.orderId}`,
      },
      KIND,
      { key: 'table', title: 'الطاولة' },
      { key: 'scope', title: 'الإلغاء', labels: { line: 'صنف', order: 'طلب كامل' } },
      { key: 'item', title: 'الصنف' },
      { key: 'qty', title: 'الكمية', type: 'count' },
      { key: 'sent', title: 'بعد الإرسال للمطبخ', labels: { yes: 'نعم', no: 'لا' } },
      { key: 'reason', title: 'السبب' },
      { key: 'by', title: 'المستخدم' },
    ],
  },
  {
    id: 'rest-kitchen-stations',
    title: 'زمن التحضير حسب محطة المطبخ',
    about: 'المدة من إرسال الصنف إلى المطبخ حتى تعليمه جاهزًا، لطلبات الفترة.',
    group: 'restaurant',
    period: 'range',
    bar: 'average',
    columns: [{ key: 'station', title: 'المحطة' }, ...PREPARED],
  },
  {
    id: 'rest-kitchen-items',
    title: 'الأصناف الأبطأ تحضيرًا',
    about: 'أصناف المطبخ مرتبة من الأطول في متوسط زمن التحضير.',
    group: 'restaurant',
    period: 'range',
    bar: 'average',
    columns: [{ key: 'name', title: 'الصنف' }, { key: 'station', title: 'المحطة' }, ...PREPARED],
  },
  {
    id: 'rest-reservations',
    title: 'الحجوزات وعدم الحضور',
    about: 'حجوزات كل يوم وما حضر منها وما أُلغي وما لم يحضر أصحابه، بحالتها الحالية.',
    group: 'restaurant',
    period: 'range',
    columns: [
      DAY,
      { key: 'reservations', title: 'الحجوزات', type: 'count' },
      { key: 'seated', title: 'حضر', type: 'count' },
      { key: 'cancelled', title: 'ملغاة', type: 'count' },
      { key: 'noShow', title: 'لم يحضر', type: 'count' },
      { key: 'waiting', title: 'لم تُحدَّد حالته', type: 'count' },
      { key: 'guests', title: 'ضيوف الحاضرين', type: 'count' },
      { key: 'noShowShare', title: 'نسبة عدم الحضور', type: 'percent' },
    ],
  },
];
