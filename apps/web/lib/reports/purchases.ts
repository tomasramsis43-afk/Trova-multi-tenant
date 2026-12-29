import type { Column, ReportInfo } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const SUPPLIER: Column = { key: 'supplier', title: 'المورد' };
const ITEM: Column = { key: 'item', title: 'الصنف' };
const UNIT: Column = { key: 'unit', title: 'الوحدة' };
const ACCOUNT: Column = { key: 'account', title: 'الحساب' };
const ORDER_NUMBER: Column = { key: 'number', title: 'رقم الأمر' };
const EXPECTED: Column = { key: 'expected', title: 'تاريخ التوريد المتوقع', type: 'date' };
const LATE_DAYS: Column = { key: 'daysLate', title: 'أيام التأخير', type: 'count' };
const AGE: Column = { key: 'age', title: 'العمر بالأيام', type: 'count' };
const WAIT: Column = { key: 'avgWait', title: 'متوسط مدة البت', type: 'duration' };

const PURCHASES: readonly Column[] = [
  { key: 'invoices', title: 'الفواتير', type: 'count' },
  { key: 'purchases', title: 'المشتريات قبل الضريبة', type: 'money' },
  { key: 'returns', title: 'المرتجعات قبل الضريبة', type: 'money' },
  { key: 'netPurchases', title: 'صافي المشتريات', type: 'money' },
];

export const PURCHASES_REPORTS: readonly ReportInfo[] = [
  {
    id: 'pur-months',
    title: 'المشتريات الشهرية',
    about:
      'فواتير كل شهر ومشترياتها قبل الضريبة، ناقص مرتجعات المشتريات في تاريخها، ثم الضريبة والإجمالي. لا تشمل فواتير الإفراج عن المحتجز.',
    group: 'purchases',
    period: 'range',
    bar: 'netPurchases',
    columns: [
      { key: 'month', title: 'الشهر' },
      ...PURCHASES,
      { key: 'tax', title: 'ضريبة القيمة المضافة', type: 'money' },
      { key: 'total', title: 'الصافي شامل الضريبة', type: 'money' },
    ],
  },
  {
    id: 'pur-suppliers',
    title: 'حصص الموردين وتركّز المشتريات',
    about:
      'صافي المشتريات من كل مورد قبل الضريبة، وحصته من الإجمالي، والحصة التراكمية من الأكبر إلى الأصغر.',
    group: 'purchases',
    period: 'range',
    bar: 'netPurchases',
    figures: [
      { key: 'suppliers', title: 'عدد الموردين', type: 'count' },
      { key: 'topShare', title: 'حصة أكبر مورد', type: 'percent' },
      { key: 'topFiveShare', title: 'حصة أكبر خمسة موردين', type: 'percent' },
    ],
    columns: [
      SUPPLIER,
      ...PURCHASES,
      { key: 'share', title: 'الحصة', type: 'percent' },
      { key: 'cumulative', title: 'الحصة التراكمية', type: 'percent' },
    ],
  },
  {
    id: 'pur-open-orders',
    title: 'أوامر الشراء المفتوحة',
    about:
      'الأصناف المخزنية التي لم تُستلم بعد من أوامر الشراء المؤكدة وقيمتها قبل الضريبة. لا تشمل بنود الخدمات.',
    group: 'purchases',
    period: 'now',
    columns: [
      ORDER_NUMBER,
      DAY,
      EXPECTED,
      LATE_DAYS,
      SUPPLIER,
      ITEM,
      UNIT,
      { key: 'ordered', title: 'الكمية المطلوبة', type: 'qty' },
      { key: 'received', title: 'الكمية المستلمة', type: 'qty' },
      { key: 'remaining', title: 'الكمية المتبقية', type: 'qty' },
      { key: 'value', title: 'قيمة المتبقي', type: 'money' },
    ],
  },
  {
    id: 'pur-late',
    title: 'التوريدات المتأخرة',
    about:
      'أوامر الشراء المحدد توريدها في الفترة التي اكتمل استلامها بعد الموعد، أو فات موعدها ولم يكتمل. تقيس الأصناف المخزنية، ونسبة الالتزام على الأوامر التي حان الحكم عليها.',
    group: 'purchases',
    period: 'range',
    figures: [
      { key: 'judged', title: 'الأوامر المقيَّمة', type: 'count' },
      { key: 'late', title: 'الأوامر المتأخرة', type: 'count' },
      { key: 'onTime', title: 'نسبة الالتزام بالموعد', type: 'percent' },
    ],
    columns: [
      ORDER_NUMBER,
      SUPPLIER,
      DAY,
      EXPECTED,
      { key: 'lastReceipt', title: 'آخر استلام', type: 'date' },
      LATE_DAYS,
      {
        key: 'state',
        title: 'الحالة',
        labels: {
          late: 'اكتمل متأخرًا',
          waiting: 'بانتظار التوريد',
          short: 'أُغلق قبل اكتماله',
        },
      },
    ],
  },
  {
    id: 'pur-unbilled',
    title: 'بضاعة مستلمة لم تُفوتر',
    about:
      'سندات الاستلام المرحّلة التي لم تكتمل فوترتها وقيمة المتبقي منها قبل الضريبة، كما يحمله حساب البضاعة المستلمة غير المفوترة.',
    group: 'purchases',
    period: 'now',
    bar: 'remaining',
    columns: [
      { key: 'number', title: 'رقم سند الاستلام' },
      DAY,
      AGE,
      SUPPLIER,
      { key: 'order', title: 'أمر الشراء' },
      { key: 'value', title: 'قيمة الاستلام', type: 'money' },
      { key: 'billed', title: 'المفوتر', type: 'money' },
      { key: 'remaining', title: 'غير المفوتر', type: 'money' },
    ],
  },
  {
    id: 'pur-requests',
    title: 'طلبات الشراء ومدة اعتمادها',
    about:
      'طلبات الشراء المؤرخة في الفترة حسب حالتها اليوم دون المسودات، والمدة من إنشاء الطلب إلى اعتماده أو رفضه.',
    group: 'purchases',
    period: 'range',
    bar: 'requests',
    figures: [WAIT],
    columns: [
      {
        key: 'status',
        title: 'الحالة',
        labels: {
          submitted: 'بانتظار الاعتماد',
          approved: 'معتمد',
          ordered: 'صدر به أمر شراء',
          rejected: 'مرفوض',
          cancelled: 'ملغى',
        },
      },
      { key: 'requests', title: 'عدد الطلبات', type: 'count' },
      { key: 'decided', title: 'ما تم البت فيه', type: 'count' },
      WAIT,
      { key: 'longest', title: 'أطول مدة', type: 'duration' },
    ],
  },
  {
    id: 'pur-payments',
    title: 'المدفوعات للموردين حسب اليوم والحساب',
    about:
      'المبالغ المدفوعة للموردين من كل صندوق أو بنك، ناقص السندات الملغاة وما رده المورد كلٌّ في يومه. الضريبة المستقطعة تظهر منفصلة وليست نقدًا. الشيكات تُحتسب يوم سند الصرف على حساب «شيكات تحت الدفع» ولو لم تُصرف بعد.',
    group: 'purchases',
    period: 'range',
    bar: 'netPaid',
    columns: [
      DAY,
      ACCOUNT,
      { key: 'payments', title: 'سندات الصرف', type: 'count' },
      { key: 'paid', title: 'المدفوع', type: 'money' },
      { key: 'withheld', title: 'الضريبة المستقطعة', type: 'money' },
      { key: 'reversed', title: 'الملغى', type: 'money' },
      { key: 'refunded', title: 'المردود', type: 'money' },
      { key: 'netPaid', title: 'صافي المدفوعات', type: 'money' },
    ],
  },
  {
    id: 'pur-advances',
    title: 'الدفعات المقدمة غير المخصصة للموردين',
    about:
      'سندات صرف بعملة المنشأة بقي منها مبلغ لم يُخصص لفاتورة ولم يرده المورد. لا تشمل الأرصدة الناشئة عن المرتجعات.',
    group: 'purchases',
    period: 'now',
    bar: 'unallocated',
    columns: [
      { key: 'number', title: 'رقم السند' },
      DAY,
      SUPPLIER,
      { key: 'amount', title: 'مبلغ السند', type: 'money' },
      { key: 'unallocated', title: 'غير المخصص', type: 'money' },
      AGE,
      { key: 'cheque', title: 'الشيك', labels: { pending: 'لم يُصرف بعد' } },
    ],
  },
  {
    id: 'pur-returns',
    title: 'مرتجعات المشتريات حسب المورد والسبب',
    about:
      'مرتجعات المشتريات المرحّلة قبل الضريبة لكل مورد وسبب وصنف، وتشمل تخفيضات السعر دون إرجاع بضاعة.',
    group: 'purchases',
    period: 'range',
    bar: 'value',
    columns: [
      SUPPLIER,
      { key: 'reason', title: 'السبب' },
      ITEM,
      UNIT,
      { key: 'notes', title: 'المرتجعات', type: 'count' },
      { key: 'qty', title: 'الكمية المرتجعة', type: 'qty' },
      { key: 'value', title: 'القيمة قبل الضريبة', type: 'money' },
    ],
  },
];
