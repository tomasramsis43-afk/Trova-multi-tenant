import { NO_SALE_REASONS } from '../messages/distribution';
import type { Column, ReportInfo } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const REP: Column = { key: 'rep', title: 'المندوب' };
const CUSTOMER: Column = { key: 'customer', title: 'العميل' };
const PHONE: Column = { key: 'phone', title: 'الجوال' };
const ITEM: Column = { key: 'item', title: 'الصنف' };
const UNIT: Column = { key: 'unit', title: 'الوحدة' };
const OUTCOME: Column = {
  key: 'outcome',
  title: 'نتيجة الزيارة',
  labels: {
    sold: 'تم البيع',
    visited: 'تمت الزيارة',
    no_sale: 'لم يتم البيع',
    closed: 'المحل مغلق',
  },
};

const REASON: Column = { key: 'reason', title: 'السبب', labels: NO_SALE_REASONS };

const ACTIVITY: readonly Column[] = [
  { key: 'visits', title: 'الزيارات', type: 'count' },
  { key: 'productive', title: 'الزيارات المثمرة', type: 'count' },
  { key: 'invoices', title: 'الفواتير', type: 'count' },
  { key: 'sales', title: 'المبيعات قبل الضريبة', type: 'money' },
  { key: 'returns', title: 'المرتجعات قبل الضريبة', type: 'money' },
  { key: 'netSales', title: 'صافي المبيعات', type: 'money' },
  { key: 'collected', title: 'التحصيل', type: 'money' },
];

const STRIKE: Column = { key: 'strikeRate', title: 'نسبة الزيارات المثمرة', type: 'percent' };
const AVERAGE: Column = { key: 'avgInvoice', title: 'متوسط الفاتورة', type: 'money' };
const COVERAGE: Column = { key: 'coverage', title: 'نسبة التغطية', type: 'percent' };
const RATE: Column = { key: 'rate', title: 'نسبة التحصيل', type: 'percent' };

export const DISTRIBUTION_REPORTS: readonly ReportInfo[] = [
  {
    id: 'dist-performance',
    title: 'أداء المناديب',
    about: 'زيارات كل مندوب ومبيعاته المسجلة باسمه قبل الضريبة، ومرتجعاتها، وما دخل عهدته النقدية.',
    group: 'distribution',
    period: 'range',
    bar: 'netSales',
    figures: [STRIKE, AVERAGE],
    columns: [REP, ...ACTIVITY, STRIKE, AVERAGE],
  },
  {
    id: 'dist-rep-days',
    title: 'الحركة اليومية للمناديب',
    about: 'زيارات كل مندوب ومبيعاته قبل الضريبة وتحصيله لكل يوم.',
    group: 'distribution',
    period: 'range',
    bar: 'netSales',
    columns: [DAY, REP, ...ACTIVITY],
  },
  {
    id: 'dist-coverage',
    title: 'تغطية خطوط السير',
    about:
      'المحلات المخططة حسب يوم الأسبوع مقابل ما تمت زيارته، وفق الخطوط ومحلاتها الحالية منذ إنشاء الخط.',
    group: 'distribution',
    period: 'range',
    bar: 'coverage',
    figures: [COVERAGE],
    columns: [
      REP,
      { key: 'route', title: 'خط السير' },
      {
        key: 'weekday',
        title: 'يوم الأسبوع',
        labels: {
          '0': 'الأحد',
          '1': 'الاثنين',
          '2': 'الثلاثاء',
          '3': 'الأربعاء',
          '4': 'الخميس',
          '5': 'الجمعة',
          '6': 'السبت',
        },
      },
      { key: 'stops', title: 'محلات الخط', type: 'count' },
      { key: 'days', title: 'عدد الأيام', type: 'count' },
      { key: 'planned', title: 'الزيارات المخططة', type: 'count' },
      { key: 'visited', title: 'الزيارات المنفذة', type: 'count' },
      { key: 'sold', title: 'الزيارات المثمرة', type: 'count' },
      COVERAGE,
    ],
  },
  {
    id: 'dist-outcomes',
    title: 'نتائج الزيارات',
    about: 'توزيع زيارات كل مندوب حسب نتيجتها، وعدد ما سُجلت له ملاحظة.',
    group: 'distribution',
    period: 'range',
    columns: [
      REP,
      OUTCOME,
      { key: 'visits', title: 'الزيارات', type: 'count' },
      { key: 'share', title: 'النسبة من زياراته', type: 'percent' },
      { key: 'noted', title: 'بملاحظة', type: 'count' },
    ],
  },
  {
    id: 'dist-no-sale',
    title: 'الزيارات بدون بيع',
    about: 'كل زيارة لم ينتج عنها بيع من الهاتف، مع سبب عدم البيع وملاحظة المندوب.',
    group: 'distribution',
    period: 'range',
    columns: [DAY, REP, CUSTOMER, PHONE, OUTCOME, REASON, { key: 'note', title: 'ملاحظة المندوب' }],
  },
  {
    id: 'dist-quiet-customers',
    title: 'عملاء بلا زيارة أو شراء مؤخرًا',
    about:
      'عملاء خطوط السير الذين مضى على آخر زيارة أو شراء لهم أكثر من 30 يومًا، والمتبقي على فواتيرهم دون خصم الدفعات غير الموزعة.',
    group: 'distribution',
    period: 'now',
    columns: [
      CUSTOMER,
      PHONE,
      REP,
      { key: 'lastVisit', title: 'آخر زيارة', type: 'date' },
      { key: 'sinceVisit', title: 'أيام منذ الزيارة', type: 'count' },
      { key: 'lastPurchase', title: 'آخر شراء', type: 'date' },
      { key: 'sincePurchase', title: 'أيام منذ الشراء', type: 'count' },
      { key: 'open', title: 'الرصيد المفتوح', type: 'money' },
    ],
  },
  {
    id: 'dist-items',
    title: 'مبيعات المناديب حسب الصنف',
    about: 'الكميات المباعة والمرتجعة وقيمتها قبل الضريبة لكل صنف ومندوب.',
    group: 'distribution',
    period: 'range',
    bar: 'netSales',
    columns: [
      REP,
      ITEM,
      UNIT,
      { key: 'sold', title: 'الكمية المباعة', type: 'qty' },
      { key: 'returned', title: 'الكمية المرتجعة', type: 'qty' },
      { key: 'sales', title: 'المبيعات قبل الضريبة', type: 'money' },
      { key: 'returns', title: 'المرتجعات قبل الضريبة', type: 'money' },
      { key: 'netSales', title: 'صافي المبيعات', type: 'money' },
    ],
  },
  {
    id: 'dist-collections',
    title: 'تحصيل المناديب مقابل المبيعات',
    about:
      'ما دخل عهدة كل مندوب ناقص الملغى والمردود، مقابل مبيعاته شاملة الضريبة بعد المرتجعات؛ وقد تتجاوز النسبة 100% بتحصيل ديون سابقة.',
    group: 'distribution',
    period: 'range',
    bar: 'collected',
    figures: [RATE],
    columns: [
      REP,
      { key: 'receipts', title: 'سندات القبض', type: 'count' },
      { key: 'sameDay', title: 'على فواتير اليوم نفسه', type: 'money' },
      { key: 'other', title: 'ديون سابقة ودفعات مقدمة', type: 'money' },
      { key: 'back', title: 'ملغى أو مردود', type: 'money' },
      { key: 'collected', title: 'صافي التحصيل', type: 'money' },
      { key: 'billed', title: 'المبيعات شاملة الضريبة', type: 'money' },
      RATE,
      { key: 'handed', title: 'المورَّد في التسويات', type: 'money' },
    ],
  },
  {
    id: 'dist-settlements',
    title: 'تسويات المناديب',
    about:
      'النقد المطلوب من المندوب وقت كل تسوية وما ورّده والمتبقي في عهدته، وعدد أصناف العجز والزيادة في السيارة.',
    group: 'distribution',
    period: 'range',
    columns: [
      DAY,
      REP,
      { key: 'expected', title: 'النقد المطلوب', type: 'money' },
      { key: 'received', title: 'النقد المورَّد', type: 'money' },
      { key: 'remaining', title: 'المتبقي في العهدة', type: 'money' },
      { key: 'short', title: 'أصناف بها عجز', type: 'count' },
      { key: 'over', title: 'أصناف بها زيادة', type: 'count' },
      { key: 'note', title: 'ملاحظات' },
    ],
  },
  {
    id: 'dist-stock-differences',
    title: 'فروقات جرد سيارات المناديب',
    about:
      'ما اختلف فيه المعدود عن الرصيد الدفتري عند التسوية؛ ولا يتغير المخزون إلا باعتماد الجرد.',
    group: 'distribution',
    period: 'range',
    columns: [
      DAY,
      REP,
      ITEM,
      { key: 'lot', title: 'رقم التشغيلة' },
      { key: 'book', title: 'الرصيد الدفتري', type: 'qty' },
      { key: 'counted', title: 'المعدود', type: 'qty' },
      { key: 'difference', title: 'الفرق', type: 'qty' },
    ],
  },
  {
    id: 'dist-loads',
    title: 'طلبات التحميل وما تم تحميله',
    about:
      'المطلوب من كل صنف حسب تاريخ الطلب وما حُمّل منه، والتحميل المباشر بدون طلب حسب تاريخ التحويل.',
    group: 'distribution',
    period: 'range',
    columns: [
      REP,
      ITEM,
      UNIT,
      { key: 'requests', title: 'الطلبات', type: 'count' },
      { key: 'asked', title: 'الكمية المطلوبة', type: 'qty' },
      { key: 'loaded', title: 'المحمَّل من الطلبات', type: 'qty' },
      { key: 'short', title: 'النقص عن المطلوب', type: 'qty' },
      { key: 'rejected', title: 'المرفوض', type: 'qty' },
      { key: 'waiting', title: 'بانتظار التحميل', type: 'qty' },
      { key: 'direct', title: 'تحميل مباشر', type: 'qty' },
    ],
  },
  {
    id: 'dist-van-stock',
    title: 'مخزون سيارات المناديب',
    about: 'الأصناف الموجودة الآن في كل سيارة وقيمتها بالتكلفة.',
    group: 'distribution',
    period: 'now',
    bar: 'value',
    columns: [
      REP,
      { key: 'sku', title: 'رمز الصنف' },
      ITEM,
      UNIT,
      { key: 'qty', title: 'الكمية', type: 'qty' },
      { key: 'value', title: 'القيمة بالتكلفة', type: 'money' },
    ],
  },
];
