import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const RAISED: Column = { key: 'day', title: 'تاريخ فتح الأمر', type: 'date' };
const FINISHED_ON: Column = { key: 'day', title: 'تاريخ الإنهاء', type: 'date' };
const NUMBER: Column = {
  key: 'number',
  title: 'أمر الصيانة',
  href: (r: Row) => `/maintenance/orders/${r.id}`,
};
const CODE: Column = { key: 'code', title: 'رمز المعدة' };
const EQUIPMENT: Column = { key: 'equipment', title: 'المعدة أو الجهاز' };
const TECHNICIAN: Column = { key: 'technician', title: 'الفني' };
const TITLE: Column = { key: 'title', title: 'موضوع الأمر' };
const OWNER: Column = {
  key: 'owner',
  title: 'ملكية المعدة',
  labels: { own: 'معدات المنشأة', customer: 'أجهزة العملاء' },
};
const KIND: Column = {
  key: 'kind',
  title: 'نوع الأمر',
  labels: { corrective: 'إصلاح عطل', preventive: 'صيانة دورية' },
};
const STATUS: Column = {
  key: 'status',
  title: 'الحالة',
  labels: { open: 'مفتوح', in_progress: 'قيد التنفيذ', done: 'منتهٍ', cancelled: 'ملغى' },
};
const TURNAROUND: Column = { key: 'turnaround', title: 'متوسط أيام الإنجاز', type: 'decimal' };
const WORK_DAYS: Column = { key: 'workDays', title: 'متوسط أيام الإصلاح', type: 'decimal' };
const MONEY = (key: string, title: string): Column => ({ key, title, type: 'money' });

export const MAINTENANCE_REPORTS: readonly ReportInfo[] = [
  {
    id: 'maint-daily',
    title: 'حركة أوامر الصيانة اليومية',
    about:
      'ما فُتح كل يوم بحالته الحالية وما انتهى فيه. الإنجاز للأعطال من البلاغ حتى الإنهاء، والإصلاح من بدء العمل حتى الإنهاء بالأيام، ويُعد البدء يوم الإنهاء إن لم يُسجل.',
    group: 'maintenance',
    period: 'range',
    columns: [
      DAY,
      { key: 'opened', title: 'الأوامر الجديدة', type: 'count' },
      { key: 'corrective', title: 'منها أعطال', type: 'count' },
      { key: 'preventive', title: 'منها دورية', type: 'count' },
      { key: 'urgent', title: 'منها عاجلة', type: 'count' },
      { key: 'stillOpen', title: 'لم تنته بعد', type: 'count' },
      { key: 'cancelled', title: 'أُلغيت', type: 'count' },
      { key: 'finished', title: 'المنتهية في اليوم', type: 'count' },
      TURNAROUND,
      WORK_DAYS,
    ],
    figures: [TURNAROUND, WORK_DAYS],
  },
  {
    id: 'maint-technicians',
    title: 'أداء الفنيين',
    about:
      'ما أنهاه كل فني، وما تكرر عطله خلال 30 يومًا من إصلاحه، والأوامر المسندة إليه حاليًا. الإنجاز للأعطال فقط، ويُعد بدء العمل يوم الإنهاء إن لم يُسجل.',
    group: 'maintenance',
    period: 'range',
    bar: 'finished',
    columns: [
      TECHNICIAN,
      { key: 'finished', title: 'الأوامر المنتهية', type: 'count' },
      { key: 'corrective', title: 'منها أعطال', type: 'count' },
      { key: 'preventive', title: 'منها دورية', type: 'count' },
      TURNAROUND,
      WORK_DAYS,
      { key: 'onTime', title: 'المنتهي في موعده', type: 'percent' },
      { key: 'repeated', title: 'أعطال متكررة بعد الإصلاح', type: 'count' },
      { key: 'openNow', title: 'مفتوحة الآن', type: 'count' },
      { key: 'overdueNow', title: 'متأخرة الآن', type: 'count' },
    ],
  },
  {
    id: 'maint-open',
    title: 'أوامر الصيانة المفتوحة وأعمارها',
    about: 'كل أمر لم ينته، وعمره بالأيام منذ البلاغ، وتأخره عن موعده، ومدة التوقف المستمر.',
    group: 'maintenance',
    period: 'now',
    bar: 'age',
    figures: [{ key: 'age', title: 'متوسط العمر بالأيام', type: 'decimal' }],
    columns: [
      RAISED,
      NUMBER,
      { key: 'age', title: 'العمر بالأيام', type: 'count' },
      STATUS,
      KIND,
      { key: 'urgent', title: 'عاجل', labels: { yes: 'نعم', no: 'لا' } },
      OWNER,
      EQUIPMENT,
      TITLE,
      TECHNICIAN,
      { key: 'due', title: 'الموعد المطلوب', type: 'date' },
      { key: 'lateDays', title: 'أيام التأخير', type: 'count' },
      { key: 'down', title: 'مدة التوقف حتى الآن', type: 'duration' },
    ],
  },
  {
    id: 'maint-equipment',
    title: 'أعطال المعدات وتوقفها',
    about:
      'لمعدات المنشأة: الأعطال المبلغ عنها، ومدة التوقف داخل الفترة، ومتوسط مدة التوقف حتى الإصلاح، ومتوسط الأيام بين عطلين في الفترة.',
    group: 'maintenance',
    period: 'range',
    bar: 'down',
    columns: [
      CODE,
      { ...EQUIPMENT, href: (r: Row) => `/maintenance/equipment/${r.id}` },
      { key: 'category', title: 'التصنيف' },
      { key: 'breakdowns', title: 'الأعطال', type: 'count' },
      { key: 'down', title: 'مدة التوقف', type: 'duration' },
      { key: 'mttr', title: 'متوسط مدة التوقف للعطل', type: 'duration' },
      { key: 'between', title: 'متوسط الأيام بين الأعطال', type: 'decimal' },
      { key: 'last', title: 'آخر عطل', type: 'date' },
    ],
  },
  {
    id: 'maint-compliance',
    title: 'الالتزام بالصيانة الدورية',
    about:
      'أوامر الخطط المستحقة في الفترة: المنفذ في موعده من مجموع ما حل موعده. الموعد الذي لم يصدر له أمر لا يُحتسب.',
    group: 'maintenance',
    period: 'range',
    figures: [{ key: 'compliance', title: 'نسبة الالتزام', type: 'percent' }],
    columns: [
      CODE,
      EQUIPMENT,
      { key: 'plan', title: 'خطة الصيانة' },
      { key: 'due', title: 'المستحقة', type: 'count' },
      { key: 'onTime', title: 'في الموعد', type: 'count' },
      { key: 'late', title: 'بعد الموعد', type: 'count' },
      { key: 'overdue', title: 'متأخرة لم تنفذ', type: 'count' },
      { key: 'skipped', title: 'أُلغيت', type: 'count' },
      { key: 'compliance', title: 'نسبة الالتزام', type: 'percent' },
    ],
  },
  {
    id: 'maint-repeats',
    title: 'الأعطال المتكررة بعد الإصلاح',
    about: 'أعطال أُبلغ عنها خلال 30 يومًا من إنهاء إصلاح سابق للمعدة نفسها، ومن أصلحها.',
    group: 'maintenance',
    period: 'range',
    columns: [
      RAISED,
      NUMBER,
      EQUIPMENT,
      OWNER,
      TITLE,
      {
        key: 'previous',
        title: 'الإصلاح السابق',
        href: (r: Row) => `/maintenance/orders/${r.previousId}`,
      },
      { key: 'since', title: 'الأيام بعد الإصلاح', type: 'count' },
      TECHNICIAN,
    ],
  },
  {
    id: 'maint-warranty',
    title: 'أوامر الصيانة خلال فترة الضمان',
    about:
      'أوامر فُتحت والمعدة أو الجهاز ما زال في الضمان حسب تاريخ انتهائه المسجل، لمطالبة المورد.',
    group: 'maintenance',
    period: 'range',
    columns: [
      RAISED,
      NUMBER,
      EQUIPMENT,
      { key: 'serial', title: 'الرقم التسلسلي' },
      OWNER,
      KIND,
      STATUS,
      TITLE,
      { key: 'until', title: 'نهاية الضمان', type: 'date' },
      { key: 'vendor', title: 'جهة الصيانة الخارجية' },
    ],
  },
  {
    id: 'maint-parts',
    title: 'قطع الغيار المستهلكة وتكلفتها',
    about:
      'المصروف على أوامر الصيانة ناقص المرتجع، كلٌّ في يومه، وتكلفته من حركة المخزون لمعدات المنشأة ولأجهزة العملاء.',
    group: 'maintenance',
    period: 'range',
    bar: 'cost',
    columns: [
      { key: 'sku', title: 'رمز الصنف' },
      { key: 'part', title: 'قطعة الغيار' },
      { key: 'unit', title: 'الوحدة' },
      { key: 'orders', title: 'أوامر الصيانة', type: 'count' },
      { key: 'issued', title: 'المصروف', type: 'qty' },
      { key: 'returned', title: 'المرتجع', type: 'qty' },
      { key: 'qty', title: 'صافي الكمية', type: 'qty' },
      MONEY('ownCost', 'تكلفة معدات المنشأة'),
      MONEY('customerCost', 'تكلفة أجهزة العملاء'),
      MONEY('cost', 'إجمالي التكلفة'),
    ],
  },
  {
    id: 'maint-profit',
    title: 'ربحية أوامر صيانة العملاء',
    about:
      'أوامر العملاء المنتهية في الفترة، وإيرادها من الفواتير المرحّلة قبل الضريبة بعد الإشعارات حتى الآن. الربح هو الإيراد ناقص تكلفة المفوتر، وتكلفة غير المفوتر في عمود مستقل.',
    group: 'maintenance',
    period: 'range',
    figures: [
      { key: 'margin', title: 'هامش الربح للمفوتر', type: 'percent' },
      { key: 'notBilled', title: 'أوامر غير مفوترة', type: 'count' },
    ],
    columns: [
      FINISHED_ON,
      NUMBER,
      { key: 'equipment', title: 'الجهاز' },
      MONEY('parts', 'تكلفة قطع الغيار'),
      MONEY('labour', 'تكلفة العمالة'),
      MONEY('external', 'تكلفة الأعمال الخارجية'),
      MONEY('cost', 'تكلفة المفوتر'),
      MONEY('notBilledCost', 'تكلفة غير المفوتر'),
      MONEY('revenue', 'الإيراد'),
      MONEY('profit', 'الربح'),
      { key: 'margin', title: 'هامش الربح', type: 'percent' },
    ],
  },
  {
    id: 'maint-unpaid',
    title: 'أجهزة العملاء المنتهية غير المسددة',
    about:
      'أوامر منتهية لم تُحصّل قيمتها كاملة أو لم تصدر فاتورتها. المبالغ شاملة الضريبة. تسليم الجهاز نفسه غير مسجل.',
    group: 'maintenance',
    period: 'now',
    columns: [
      FINISHED_ON,
      NUMBER,
      { key: 'age', title: 'الأيام منذ الإنهاء', type: 'count' },
      { key: 'customer', title: 'العميل' },
      { key: 'phone', title: 'الجوال' },
      { key: 'equipment', title: 'الجهاز' },
      {
        key: 'state',
        title: 'وضع الفاتورة',
        labels: { unpaid: 'غير مسددة', draft: 'فاتورة غير مرحّلة', unbilled: 'لم تُفوتر' },
      },
      MONEY('total', 'قيمة الفواتير'),
      MONEY('paid', 'المسدد'),
      MONEY('open', 'المتبقي'),
    ],
  },
];
