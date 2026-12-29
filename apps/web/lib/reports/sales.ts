import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const CUSTOMER: Column = { key: 'customer', title: 'العميل' };
const PHONE: Column = { key: 'phone', title: 'الجوال' };
const ITEM: Column = { key: 'item', title: 'الصنف' };
const UNIT: Column = { key: 'unit', title: 'الوحدة' };
const ACCOUNT: Column = { key: 'account', title: 'الحساب' };
const INVOICES: Column = { key: 'invoices', title: 'الفواتير', type: 'count' };
const SALES: Column = { key: 'sales', title: 'المبيعات قبل الضريبة', type: 'money' };
const RETURNS: Column = { key: 'returns', title: 'المرتجعات قبل الضريبة', type: 'money' };
const NET: Column = { key: 'netSales', title: 'صافي المبيعات', type: 'money' };
const AVERAGE: Column = { key: 'avgInvoice', title: 'متوسط الفاتورة', type: 'money' };
const AGE: Column = { key: 'age', title: 'العمر بالأيام', type: 'count' };
const RETURN_RATE: Column = { key: 'returnRate', title: 'نسبة المرتجعات', type: 'percent' };
const DISCOUNT_RATE: Column = { key: 'rate', title: 'نسبة الخصم', type: 'percent' };
const ORDER_NUMBER: Column = {
  key: 'number',
  title: 'رقم المستند',
  href: (row: Row) => `/sales/orders/${row.id}?kind=order`,
};

export const SALES_REPORTS: readonly ReportInfo[] = [
  {
    id: 'sales-days',
    title: 'المبيعات اليومية',
    about:
      'فواتير كل يوم ومبيعاتها قبل الضريبة، ناقص الإشعارات الدائنة في يومها، ثم الضريبة والإجمالي. تصحيح الفاتورة يُخصم من المبيعات لا من المرتجعات، ولا تُعد الفاتورة البديلة فاتورة إضافية. لا تشمل فواتير الإفراج عن محتجزات المشروعات.',
    group: 'sales',
    period: 'range',
    bar: 'netSales',
    figures: [AVERAGE],
    columns: [
      DAY,
      INVOICES,
      SALES,
      RETURNS,
      NET,
      { key: 'tax', title: 'ضريبة القيمة المضافة', type: 'money' },
      { key: 'total', title: 'الصافي شامل الضريبة', type: 'money' },
      AVERAGE,
    ],
  },
  {
    id: 'sales-salespeople',
    title: 'أداء مندوبي المبيعات',
    about:
      'مبيعات كل مندوب ومرتجعاتها قبل الضريبة، وما حُصّل من فواتيره نقدًا أو بشيك حسب تاريخ سند القبض دون الضريبة المستقطعة. الدفعة المقدمة المخصصة لاحقًا تُحتسب بتاريخ سندها. تصحيح الفاتورة يُخصم من المبيعات لا من المرتجعات، ويلغي تخصيص المقبوض عليها إلى أن تُرحَّل البديلة، فقد يتغير تحصيل فترات سابقة.',
    group: 'sales',
    screen: 'sales-commissions',
    period: 'range',
    bar: 'netSales',
    figures: [RETURN_RATE, AVERAGE],
    columns: [
      { key: 'salesperson', title: 'مندوب المبيعات' },
      INVOICES,
      SALES,
      RETURNS,
      NET,
      { key: 'collected', title: 'التحصيل', type: 'money' },
      RETURN_RATE,
      AVERAGE,
    ],
  },
  {
    id: 'sales-quotes',
    title: 'عروض الأسعار ونسبة التحويل',
    about:
      'العروض المؤكدة المؤرخة في الفترة وحالتها اليوم: المقبول منها ما تحول إلى أمر بيع، والقريب من الانتهاء ما بقي له سبعة أيام أو أقل. القيم قبل الضريبة.',
    group: 'sales',
    screen: 'sales-orders',
    period: 'range',
    figures: [
      { key: 'issued', title: 'العروض الصادرة', type: 'count' },
      { key: 'accepted', title: 'العروض المقبولة', type: 'count' },
      { key: 'rate', title: 'نسبة التحويل', type: 'percent' },
      { key: 'acceptedValue', title: 'قيمة العروض المقبولة', type: 'money' },
    ],
    columns: [
      { ...ORDER_NUMBER, href: (row: Row) => `/sales/orders/${row.id}?kind=quote` },
      DAY,
      CUSTOMER,
      { key: 'value', title: 'القيمة قبل الضريبة', type: 'money' },
      { key: 'validUntil', title: 'صالح حتى', type: 'date' },
      { key: 'daysLeft', title: 'الأيام المتبقية', type: 'count' },
      {
        key: 'state',
        title: 'الحالة',
        labels: {
          open: 'بانتظار الرد',
          expiring: 'قارب على الانتهاء',
          accepted: 'مقبول',
          expired: 'منتهي الصلاحية',
          cancelled: 'ملغى',
        },
      },
    ],
  },
  {
    id: 'sales-open-orders',
    title: 'أوامر البيع المفتوحة',
    about:
      'الكميات التي لم تُفوتر بعد من أوامر البيع المؤكدة وقيمتها قبل الضريبة. الفواتير المسودة تُحتسب مفوترة، وتسليم البضاعة يتم بترحيل الفاتورة.',
    group: 'sales',
    screen: 'sales-orders',
    period: 'now',
    columns: [
      ORDER_NUMBER,
      DAY,
      AGE,
      CUSTOMER,
      ITEM,
      UNIT,
      { key: 'ordered', title: 'الكمية المطلوبة', type: 'qty' },
      { key: 'invoiced', title: 'الكمية المفوترة', type: 'qty' },
      { key: 'remaining', title: 'الكمية المتبقية', type: 'qty' },
      { key: 'value', title: 'قيمة المتبقي', type: 'money' },
    ],
  },
  {
    id: 'sales-receipts',
    title: 'المقبوضات حسب اليوم والحساب',
    about:
      'المبالغ المقبوضة من العملاء في كل صندوق أو بنك، ناقص السندات الملغاة والمبالغ المردودة كلٌّ في يومه. الضريبة المستقطعة تظهر منفصلة وليست نقدًا. الشيكات تُحتسب يوم سند القبض على حساب «شيكات تحت التحصيل» ولو لم تُحصَّل بعد.',
    group: 'sales',
    period: 'range',
    bar: 'netReceived',
    columns: [
      DAY,
      ACCOUNT,
      { key: 'receipts', title: 'سندات القبض', type: 'count' },
      { key: 'received', title: 'المقبوض', type: 'money' },
      { key: 'withheld', title: 'الضريبة المستقطعة', type: 'money' },
      { key: 'reversed', title: 'الملغى', type: 'money' },
      { key: 'refunded', title: 'المردود', type: 'money' },
      { key: 'netReceived', title: 'صافي المقبوضات', type: 'money' },
    ],
  },
  {
    id: 'sales-advances',
    title: 'الدفعات المقدمة غير المخصصة من العملاء',
    about:
      'سندات قبض بعملة المنشأة بقي منها مبلغ لم يُخصص لفاتورة ولم يُرد، وتشمل مبالغ الضمان والحجوزات. لا تشمل الأرصدة الناشئة عن الإشعارات الدائنة.',
    group: 'sales',
    period: 'now',
    bar: 'unallocated',
    columns: [
      { key: 'number', title: 'رقم السند', href: (row: Row) => `/sales/receipts/${row.id}` },
      DAY,
      CUSTOMER,
      { key: 'amount', title: 'مبلغ السند', type: 'money' },
      { key: 'unallocated', title: 'غير المخصص', type: 'money' },
      AGE,
      { key: 'cheque', title: 'الشيك', labels: { pending: 'لم يُحصّل بعد' } },
    ],
  },
  {
    id: 'sales-returns',
    title: 'مرتجعات المبيعات حسب السبب والصنف',
    about:
      'ما أُثبت في الإشعارات الدائنة المرحّلة قبل الضريبة، حسب السبب كما كُتب والصنف، ولا تشمل إشعارات تصحيح الفواتير.',
    group: 'sales',
    period: 'range',
    bar: 'value',
    columns: [
      { key: 'reason', title: 'السبب' },
      ITEM,
      UNIT,
      { key: 'notes', title: 'الإشعارات الدائنة', type: 'count' },
      { key: 'qty', title: 'الكمية المرتجعة', type: 'qty' },
      { key: 'value', title: 'القيمة قبل الضريبة', type: 'money' },
    ],
  },
  {
    id: 'sales-discounts',
    title: 'الخصومات الممنوحة',
    about:
      'خصومات بنود الفواتير قبل الضريبة لكل صنف، ناقص نصيب المرتجع منها. تشمل خصم العروض لأن الفاتورة لا تميّزه عن الخصم اليدوي.',
    group: 'sales',
    period: 'range',
    bar: 'discount',
    figures: [DISCOUNT_RATE],
    columns: [
      ITEM,
      { key: 'gross', title: 'المبيعات قبل الخصم', type: 'money' },
      { key: 'discount', title: 'الخصم', type: 'money' },
      NET,
      DISCOUNT_RATE,
    ],
  },
  {
    id: 'sales-dormant',
    title: 'العملاء المنقطعون عن الشراء',
    about:
      'العملاء النشطون الذين اشتروا قبل الفترة ولم يشتروا خلالها، مع مشترياتهم في الاثني عشر شهرًا السابقة لها. عند تقييد الفرع تُحتسب مشترياتهم منه فقط.',
    group: 'sales',
    period: 'range',
    bar: 'value',
    columns: [
      CUSTOMER,
      PHONE,
      { key: 'lastPurchase', title: 'آخر شراء', type: 'date' },
      { key: 'sincePurchase', title: 'أيام منذ آخر شراء', type: 'count' },
      INVOICES,
      { key: 'value', title: 'القيمة قبل الضريبة', type: 'money' },
    ],
  },
  {
    id: 'sales-credit-limit',
    title: 'العملاء المتجاوزون للحد الائتماني',
    about:
      'العملاء الذين يزيد رصيدهم في حساب العملاء بجميع الفروع على حدهم الائتماني، وهو الرصيد الذي تُراجع عليه الفاتورة الجديدة.',
    group: 'sales',
    period: 'now',
    bar: 'excess',
    columns: [
      CUSTOMER,
      PHONE,
      { key: 'creditLimit', title: 'الحد الائتماني', type: 'money' },
      { key: 'balance', title: 'الرصيد المستحق', type: 'money' },
      { key: 'excess', title: 'مبلغ التجاوز', type: 'money' },
      { key: 'used', title: 'نسبة استخدام الحد', type: 'percent' },
    ],
  },
];
