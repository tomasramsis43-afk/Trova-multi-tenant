import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const NET: Column = { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' };
const EARNINGS: readonly Column[] = [
  NET,
  { key: 'cost', title: 'التكلفة', type: 'money' },
  { key: 'profit', title: 'الربح', type: 'money' },
  { key: 'margin', title: 'هامش الربح', type: 'percent' },
];
const STATUS_LABELS = {
  new: 'جديد',
  accepted: 'مقبول',
  shipped: 'تم الشحن',
  delivered: 'تم التسليم',
};
const PAYMENT: Column = {
  key: 'method',
  title: 'طريقة الدفع',
  labels: { cod: 'الدفع عند الاستلام', bank_transfer: 'تحويل بنكي' },
};
const ORDER: Column = {
  key: 'number',
  title: 'رقم الطلب',
  href: (r: Row) => `/shop/orders/${r.orderId}`,
};
const TIMES: readonly Column[] = [
  { key: 'toAccept', title: 'متوسط مدة القبول', type: 'duration' },
  { key: 'toShip', title: 'متوسط المدة حتى الشحن', type: 'duration' },
  { key: 'toDeliver', title: 'متوسط المدة حتى التسليم', type: 'duration' },
];

export const SHOP_REPORTS: readonly ReportInfo[] = [
  {
    id: 'shop-daily',
    title: 'الطلبات والمبيعات اليومية',
    about:
      'طلبات كل يوم بقيمتها شاملة الضريبة، والمبيعات من الفواتير المرحّلة قبل الضريبة بعد المرتجعات. المشتري الجديد من يطلب لأول مرة برقم جواله.',
    group: 'web',
    period: 'range',
    bar: 'net',
    figures: [
      { key: 'avgOrder', title: 'متوسط قيمة الطلب', type: 'money' },
      { key: 'avgUnits', title: 'متوسط القطع في الطلب', type: 'decimal' },
    ],
    columns: [
      DAY,
      { key: 'orders', title: 'الطلبات', type: 'count' },
      { key: 'ordered', title: 'قيمة الطلبات', type: 'money' },
      { key: 'units', title: 'القطع المطلوبة', type: 'count' },
      { key: 'newBuyers', title: 'مشترون جدد', type: 'count' },
      { key: 'delivered', title: 'المسلّمة', type: 'count' },
      { key: 'cancelled', title: 'الملغاة', type: 'count' },
      { key: 'sales', title: 'مبيعات البضاعة', type: 'money' },
      { key: 'fees', title: 'رسوم التوصيل', type: 'money' },
      { key: 'returns', title: 'المرتجعات', type: 'money' },
      NET,
    ],
  },
  {
    id: 'shop-products',
    title: 'مبيعات المنتجات وربحيتها',
    about:
      'مبيعات كل منتج من فواتير طلبات المتجر قبل الضريبة بعد المرتجعات، وتكلفته من حركة المخزون دون فروق التكلفة اللاحقة. لا تُحسب تكلفة المنتجات المصنّعة من قائمة مكونات عند البيع.',
    group: 'web',
    period: 'range',
    bar: 'net',
    columns: [
      { key: 'sku', title: 'رمز الصنف' },
      { key: 'product', title: 'المنتج' },
      { key: 'qty', title: 'الكمية المباعة', type: 'qty' },
      { key: 'returned', title: 'الكمية المرتجعة', type: 'qty' },
      ...EARNINGS,
    ],
  },
  {
    id: 'shop-categories',
    title: 'مبيعات المتجر حسب القسم',
    about:
      'مبيعات أقسام المتجر قبل الضريبة بعد المرتجعات وتكلفتها وربحها، حسب القسم الحالي للمنتج. لا يُحسب ربح قسم فيه منتج مصنّع من قائمة مكونات.',
    group: 'web',
    period: 'range',
    bar: 'net',
    columns: [
      { key: 'category', title: 'القسم', labels: { '-none-': 'بدون قسم' } },
      { key: 'products', title: 'عدد المنتجات', type: 'count' },
      { key: 'qty', title: 'صافي الكمية', type: 'qty' },
      { key: 'share', title: 'النسبة من المبيعات', type: 'percent' },
      ...EARNINGS,
    ],
  },
  {
    id: 'shop-delivery',
    title: 'التوصيل حسب الطريقة والمدينة',
    about:
      'الطلبات الواردة والملغاة والمسلّمة في الفترة، ومدة تنفيذ المسلّمة منها منذ ورود الطلب، وصافي المبيعات المفوترة قبل الضريبة شاملًا رسوم التوصيل. المدينة كما كتبها المشتري.',
    group: 'web',
    period: 'range',
    bar: 'net',
    figures: TIMES,
    columns: [
      { key: 'method', title: 'طريقة التوصيل' },
      { key: 'city', title: 'المدينة' },
      { key: 'orders', title: 'الطلبات', type: 'count' },
      { key: 'cancelled', title: 'الملغاة', type: 'count' },
      { key: 'delivered', title: 'المسلّمة', type: 'count' },
      ...TIMES,
      { key: 'fees', title: 'رسوم التوصيل', type: 'money' },
      NET,
    ],
  },
  {
    id: 'shop-payments',
    title: 'المبيعات والتحصيل حسب طريقة الدفع',
    about:
      'ما ورد من طلبات وما فُوتر وما حُصّل بسندات القبض خلال الفترة، بالمبالغ شاملة الضريبة. السند المقدم يُحتسب في تاريخ الفاتورة، وما لم يُخصص على فاتورة لا يظهر. المحصّل دون الضريبة المستقطعة، ولا تُخصم منه المبالغ المردودة للعملاء.',
    group: 'web',
    period: 'range',
    bar: 'collected',
    columns: [
      PAYMENT,
      { key: 'orders', title: 'الطلبات', type: 'count' },
      { key: 'ordered', title: 'قيمة الطلبات', type: 'money' },
      { key: 'invoiced', title: 'المفوتر', type: 'money' },
      { key: 'credited', title: 'الإشعارات الدائنة', type: 'money' },
      { key: 'collected', title: 'المحصّل', type: 'money' },
      { key: 'withheld', title: 'ضريبة مستقطعة', type: 'money' },
    ],
  },
  {
    id: 'shop-unpaid',
    title: 'طلبات لم تُحصّل',
    about:
      'الطلبات غير الملغاة التي بقي عليها مبلغ حتى اليوم، سواء فُوترت أو لم تُفوتر بعد، بالمبالغ شاملة الضريبة.',
    group: 'web',
    period: 'now',
    columns: [
      ORDER,
      { key: 'day', title: 'تاريخ الطلب', type: 'date' },
      { key: 'age', title: 'عمر الطلب بالأيام', type: 'count' },
      { key: 'status', title: 'حالة الطلب', labels: STATUS_LABELS },
      PAYMENT,
      { key: 'invoiced', title: 'صدرت له فاتورة', labels: { yes: 'نعم', no: 'لا' } },
      { key: 'total', title: 'قيمة الطلب', type: 'money' },
      { key: 'paid', title: 'المحصّل', type: 'money' },
      { key: 'due', title: 'المتبقي للتحصيل', type: 'money' },
    ],
  },
  {
    id: 'shop-coupons',
    title: 'استخدام الكوبونات',
    about:
      'الطلبات التي استُخدم فيها كل كوبون وخصمه كما سُجل على الطلب، وما أُلغي منها في الفترة. الخصم شامل الضريبة أو قبلها حسب طريقة تسعير المنتج.',
    group: 'web',
    period: 'range',
    bar: 'orders',
    columns: [
      { key: 'code', title: 'رمز الكوبون' },
      { key: 'orders', title: 'الطلبات', type: 'count' },
      { key: 'discount', title: 'قيمة الخصم', type: 'money' },
      { key: 'ordered', title: 'قيمة الطلبات', type: 'money' },
      { key: 'cancelled', title: 'الملغاة', type: 'count' },
      { key: 'returnedDiscount', title: 'خصم الطلبات الملغاة', type: 'money' },
    ],
  },
  {
    id: 'shop-cancellations',
    title: 'الطلبات الملغاة وأسبابها',
    about:
      'الطلبات التي أُلغيت في الفترة والمرحلة التي بلغتها قبل الإلغاء وقيمتها شاملة الضريبة. السبب نص اختياري يكتبه الموظف.',
    group: 'web',
    period: 'range',
    columns: [
      { key: 'day', title: 'تاريخ الإلغاء', type: 'date' },
      ORDER,
      {
        key: 'stage',
        title: 'أُلغي بعد',
        labels: { new: 'ورود الطلب', accepted: 'القبول', shipped: 'الشحن' },
      },
      { key: 'method', title: 'طريقة التوصيل' },
      { key: 'city', title: 'المدينة' },
      { key: 'total', title: 'قيمة الطلب', type: 'money' },
      { key: 'reason', title: 'سبب الإلغاء' },
    ],
  },
  {
    id: 'shop-buyers',
    title: 'المشترون الجدد والعائدون',
    about:
      'كل مشترٍ طلب أو فُوتر له في الفترة، ويُعرف برقم جواله. قيمة الطلبات شاملة الضريبة، والصافي من الفواتير المرحّلة قبل الضريبة بعد المرتجعات.',
    group: 'web',
    period: 'range',
    bar: 'net',
    figures: [
      { key: 'newBuyers', title: 'مشترون جدد', type: 'count' },
      { key: 'returning', title: 'مشترون عائدون', type: 'count' },
    ],
    columns: [
      { key: 'customer', title: 'المشتري' },
      { key: 'phone', title: 'الجوال' },
      { key: 'kind', title: 'النوع', labels: { new: 'جديد', returning: 'عائد' } },
      { key: 'firstOrder', title: 'تاريخ أول طلب', type: 'date' },
      { key: 'orders', title: 'الطلبات', type: 'count' },
      { key: 'ordered', title: 'قيمة الطلبات', type: 'money' },
      NET,
    ],
  },
  {
    id: 'shop-stock',
    title: 'منتجات نافدة أو لم تُبع',
    about:
      'المنتجات المنشورة التي لا رصيد متاحًا منها في مستودع المتجر، أو لم يرد عليها أي طلب غير ملغى منذ إضافتها. لا رصيد للخدمات ولما يُصنع عند الطلب.',
    group: 'web',
    period: 'now',
    columns: [
      { key: 'sku', title: 'رمز الصنف' },
      { key: 'product', title: 'المنتج' },
      {
        key: 'state',
        title: 'الحالة',
        labels: { out: 'نافد', never: 'لم يُبع', both: 'نافد ولم يُبع' },
      },
      { key: 'available', title: 'المتاح للبيع', type: 'qty' },
      { key: 'sold', title: 'الكمية المطلوبة سابقًا', type: 'qty' },
      { key: 'lastOrder', title: 'تاريخ آخر طلب', type: 'date' },
    ],
  },
];
