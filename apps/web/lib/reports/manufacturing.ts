import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const PLANNED_DAY: Column = { key: 'day', title: 'التاريخ المخطط', type: 'date' };
const SKU: Column = { key: 'sku', title: 'رمز الصنف' };
const PRODUCT: Column = { key: 'product', title: 'المنتج' };
const UNIT: Column = { key: 'unit', title: 'الوحدة' };
const CENTRE: Column = { key: 'centre', title: 'مركز العمل' };
const NUMBER: Column = {
  key: 'number',
  title: 'أمر الإنتاج',
  href: (r: Row) => `/manufacturing/orders/${r.id}`,
};
const PRODUCED: Column = { key: 'qty', title: 'الكمية المنتجة', type: 'qty' };
const PLANNED: Column = { key: 'planned', title: 'الكمية المخططة', type: 'qty' };
const SCRAP: Column = { key: 'scrap', title: 'الكمية التالفة', type: 'qty' };
const STATUS: Column = {
  key: 'status',
  title: 'الحالة',
  labels: {
    planned: 'مخطط',
    in_progress: 'قيد التنفيذ',
    done: 'منتهٍ',
    cancelled: 'ملغى',
    reversed: 'معكوس',
  },
};
const LATE: Column = { key: 'lateDays', title: 'أيام التأخير', type: 'count' };

const COSTING: readonly Column[] = [
  PRODUCED,
  { key: 'material', title: 'تكلفة المواد الخام', type: 'money' },
  { key: 'labour', title: 'تكلفة العمالة', type: 'money' },
  { key: 'overhead', title: 'التكاليف غير المباشرة', type: 'money' },
  { key: 'byProducts', title: 'قيمة المنتجات الثانوية المخصومة', type: 'money' },
  { key: 'cost', title: 'تكلفة المنتج', type: 'money' },
  { key: 'unitCost', title: 'تكلفة الوحدة', type: 'money' },
];

export const MANUFACTURING_REPORTS: readonly ReportInfo[] = [
  {
    id: 'mfg-subcontract',
    title: 'التصنيع لدى الغير',
    about:
      'أوامر الإنتاج المسندة إلى مورد مُصنِّع: الأجر المسجل في الأمر، وقيمة المواد الخام التي لديه للأوامر قيد التنفيذ، وما رُحّل من فواتيره قبل الضريبة.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      PLANNED_DAY,
      NUMBER,
      { key: 'supplier', title: 'المورد المُصنِّع' },
      PRODUCT,
      STATUS,
      PLANNED,
      PRODUCED,
      { key: 'fee', title: 'أجر المورد المُصنِّع', type: 'money' },
      { key: 'materials', title: 'قيمة المواد لدى المورد', type: 'money' },
      { key: 'invoiced', title: 'المفوتر من المورد', type: 'money' },
    ],
  },
  {
    id: 'mfg-quality',
    title: 'نتائج فحص الجودة حسب الصنف',
    about:
      'الكميات المفحوصة والمقبولة والمرفوضة من فحوص الاستلام والإنتاج في الفترة. لا يدخل فحص أُعيد تسجيله لنفس الكمية.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      SKU,
      PRODUCT,
      UNIT,
      {
        key: 'stage',
        title: 'مرحلة الفحص',
        labels: { receipt: 'عند الاستلام', production: 'عند الإنتاج' },
      },
      { key: 'inspections', title: 'عدد الفحوص', type: 'count' },
      { key: 'inspected', title: 'الكمية المفحوصة', type: 'qty' },
      { key: 'accepted', title: 'الكمية المقبولة', type: 'qty' },
      { key: 'rejected', title: 'الكمية المرفوضة', type: 'qty' },
      { key: 'rejectedPct', title: 'نسبة الرفض', type: 'percent' },
    ],
  },
  {
    id: 'mfg-daily',
    title: 'الإنتاج اليومي حسب المنتج',
    about:
      'ما أُنتج كل يوم، وتُخصم الدفعة المعكوسة في يوم عكسها. لكن عكس آخر دفعة من أمر متعدد الدفعات يعيده قيد التنفيذ فيُحذف تالفه من يومه السابق. لا تظهر الأوامر المنتهية قبل بدء تسجيل الدفعات.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      DAY,
      SKU,
      PRODUCT,
      UNIT,
      { key: 'batches', title: 'دفعات الإنتاج', type: 'count' },
      { key: 'reversals', title: 'الدفعات المعكوسة', type: 'count' },
      PRODUCED,
      SCRAP,
    ],
  },
  {
    id: 'mfg-yield',
    title: 'التالف ونسبة الجودة وتحقيق الخطة',
    about:
      'للأوامر المنتهية: المنتج والتالف مقابل المخطط. الجودة هي السليم من السليم والتالف، والنسب من الإنهاءات دون خصم العكس. عكس آخر دفعة من أمر متعدد الدفعات يعيده قيد التنفيذ فيخرج من أيامه السابقة.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      SKU,
      PRODUCT,
      UNIT,
      { key: 'orders', title: 'الأوامر المنتهية', type: 'count' },
      PLANNED,
      PRODUCED,
      SCRAP,
      { key: 'yield', title: 'نسبة الجودة', type: 'percent' },
      { key: 'achieved', title: 'نسبة تحقيق الخطة', type: 'percent' },
    ],
  },
  {
    id: 'mfg-orders',
    title: 'حالة أوامر الإنتاج',
    about:
      'الأوامر المخطط لها في الفترة بحالتها الحالية، وأيام التأخير عن التاريخ المخطط حتى الإنهاء أو حتى اليوم.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      PLANNED_DAY,
      NUMBER,
      PRODUCT,
      UNIT,
      STATUS,
      PLANNED,
      PRODUCED,
      { key: 'finished', title: 'تاريخ الإنهاء', type: 'date' },
      LATE,
    ],
  },
  {
    id: 'mfg-late',
    title: 'أوامر الإنتاج المتأخرة',
    about: 'الأوامر المفتوحة التي مضى تاريخها المخطط، مع الكمية المتبقية منها.',
    group: 'manufacturing',
    period: 'now',
    bar: 'lateDays',
    columns: [
      PLANNED_DAY,
      NUMBER,
      PRODUCT,
      UNIT,
      STATUS,
      PLANNED,
      PRODUCED,
      { key: 'remaining', title: 'الكمية المتبقية', type: 'qty' },
      LATE,
    ],
  },
  {
    id: 'mfg-materials',
    title: 'استهلاك المواد الخام: المخطط والفعلي',
    about:
      'للأوامر المنتهية. المعياري هو المخطط معدّلًا على المنتج، والانحراف الفعلي ناقصه، ونسبته من الإنهاءات دون خصم العكس. عكس آخر دفعة من أمر متعدد الدفعات يعيده قيد التنفيذ فيخرج من أيامه السابقة.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      SKU,
      { key: 'material', title: 'المادة الخام' },
      UNIT,
      { key: 'orders', title: 'الأوامر المنتهية', type: 'count' },
      { key: 'planned', title: 'الكمية المخططة', type: 'qty' },
      { key: 'expected', title: 'الكمية المعيارية', type: 'qty' },
      { key: 'actual', title: 'الكمية الفعلية', type: 'qty' },
      { key: 'variance', title: 'الانحراف', type: 'qty' },
      { key: 'variancePct', title: 'نسبة الانحراف', type: 'percent' },
    ],
  },
  {
    id: 'mfg-work-centres',
    title: 'وقت مراكز العمل: المخطط والفعلي',
    about:
      'خطوات الأوامر المنتهية. المخطط معدّل على الكمية المنتجة، والخطوة التي لم يُدخل وقتها يُسجل لها وقت الأمر المخطط كاملًا، والكفاءة دون خصم العكس. عكس آخر دفعة من أمر متعدد الدفعات يخرجه من أيامه السابقة.',
    group: 'manufacturing',
    period: 'range',
    bar: 'actual',
    columns: [
      CENTRE,
      { key: 'steps', title: 'الخطوات المنفذة', type: 'count' },
      { key: 'planned', title: 'الوقت المخطط', type: 'duration' },
      { key: 'actual', title: 'الوقت الفعلي', type: 'duration' },
      { key: 'difference', title: 'الفرق بالدقائق', type: 'count' },
      { key: 'efficiency', title: 'كفاءة الوقت', type: 'percent' },
    ],
  },
  {
    id: 'mfg-load',
    title: 'الأحمال المنتظرة على مراكز العمل',
    about:
      'الوقت المخطط لما تبقى من الأوامر المفتوحة، ومنه ما تأخر عن تاريخه. لا يُقارن بطاقة المركز لأنها غير مسجلة.',
    group: 'manufacturing',
    period: 'now',
    bar: 'planned',
    figures: [{ key: 'orders', title: 'الأوامر المفتوحة', type: 'count' }],
    columns: [
      CENTRE,
      { key: 'orders', title: 'الأوامر المفتوحة', type: 'count' },
      { key: 'steps', title: 'الخطوات', type: 'count' },
      { key: 'planned', title: 'الوقت المتبقي', type: 'duration' },
      { key: 'overdue', title: 'منه متأخر', type: 'duration' },
      { key: 'earliest', title: 'أقدم تاريخ مخطط', type: 'date' },
    ],
  },
  {
    id: 'mfg-by-products',
    title: 'المنتجات الثانوية',
    about:
      'ما دخل المخزون من منتجات ثانوية في الفترة وقيمته من حركة المخزون، بعد خصم المعكوس في يوم عكسه.',
    group: 'manufacturing',
    period: 'range',
    columns: [
      SKU,
      PRODUCT,
      UNIT,
      { key: 'qty', title: 'الكمية', type: 'qty' },
      { key: 'value', title: 'القيمة', type: 'money' },
    ],
  },
  {
    id: 'mfg-unit-cost',
    title: 'تكلفة وحدة الإنتاج حسب المنتج',
    about:
      'التكلفة الفعلية لما أُنتج في الفترة دون فروق التكلفة اللاحقة، وتكلفة الوحدة من الدفعات دون خصم العكس. لا تظهر الأوامر المنتهية قبل بدء تسجيل الدفعات.',
    group: 'manufacturing',
    period: 'range',
    columns: [SKU, PRODUCT, UNIT, ...COSTING],
  },
  {
    id: 'mfg-order-costs',
    title: 'عناصر تكلفة أوامر الإنتاج',
    about:
      'المواد الخام والعمالة والتكاليف غير المباشرة لما أنتجه كل أمر، وتكلفة الوحدة من الدفعات دون خصم العكس. لا تظهر الأوامر المنتهية قبل بدء تسجيل الدفعات.',
    group: 'manufacturing',
    period: 'range',
    columns: [NUMBER, PRODUCT, UNIT, ...COSTING],
  },
];
