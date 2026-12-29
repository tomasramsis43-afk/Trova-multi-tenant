import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const MEDICINE: Column = { key: 'medicine', title: 'الدواء' };
const INGREDIENT: Column = { key: 'ingredient', title: 'المادة الفعالة' };
const STRENGTH: Column = { key: 'strength', title: 'التركيز' };
const LOT: Column = { key: 'lot', title: 'التشغيلة' };
const QTY: Column = { key: 'qty', title: 'الكمية', type: 'qty' };
const INSURER: Column = { key: 'insurer', title: 'شركة التأمين' };
const NET: Column = { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' };
const EARNINGS: readonly Column[] = [
  NET,
  { key: 'cost', title: 'التكلفة', type: 'money' },
  { key: 'profit', title: 'الربح', type: 'money' },
  { key: 'margin', title: 'هامش الربح', type: 'percent' },
];
const MARGIN: readonly Column[] = [{ key: 'margin', title: 'هامش الربح', type: 'percent' }];

const invoice = (r: Row) => (r.invoiceId ? `/sales/invoices/${r.invoiceId}` : null);

export const PHARMACY_REPORTS: readonly ReportInfo[] = [
  {
    id: 'pharm-medicines',
    title: 'مبيعات الأدوية وربحيتها',
    about:
      'كمية كل دواء وإيراده قبل الضريبة بعد المرتجعات، وتكلفته من حركة المخزون وربحه. الأدوية هي الأصناف المسجلة في قائمة الأدوية.',
    group: 'pharmacy',
    period: 'range',
    bar: 'net',
    figures: MARGIN,
    columns: [{ key: 'sku', title: 'رمز الصنف' }, MEDICINE, INGREDIENT, STRENGTH, QTY, ...EARNINGS],
  },
  {
    id: 'pharm-ingredients',
    title: 'المبيعات حسب المادة الفعالة',
    about:
      'إيراد كل مادة فعالة قبل الضريبة بعد المرتجعات وتكلفتها وربحها ونسبتها من مبيعات الأدوية.',
    group: 'pharmacy',
    period: 'range',
    bar: 'net',
    figures: MARGIN,
    columns: [
      INGREDIENT,
      { key: 'medicines', title: 'عدد الأدوية', type: 'count' },
      { key: 'share', title: 'النسبة من المبيعات', type: 'percent' },
      ...EARNINGS,
    ],
  },
  {
    id: 'pharm-prescriptions',
    title: 'سجل صرف أدوية الوصفة الطبية',
    about:
      'كل بيع أو إرجاع لدواء مصنف «بوصفة» حاليًا. اسم المريض مسجل في الصرف على التأمين فقط، ولا يُحفظ رقم الوصفة ولا الطبيب.',
    group: 'pharmacy',
    period: 'range',
    columns: [
      DAY,
      { key: 'kind', title: 'الحركة', labels: { sale: 'صرف', return: 'مرتجع' } },
      { key: 'number', title: 'رقم المستند', href: invoice },
      MEDICINE,
      INGREDIENT,
      STRENGTH,
      LOT,
      QTY,
      { key: 'patient', title: 'المريض' },
      { key: 'memberNo', title: 'رقم العضوية' },
    ],
  },
  {
    id: 'pharm-payers',
    title: 'مبيعات الأدوية: التأمين والبيع المباشر',
    about:
      'إيراد الأدوية لكل يوم قبل الضريبة بعد المرتجعات: ما صُرف على التأمين، وما بيع مباشرة بأي وسيلة دفع أو بالآجل.',
    group: 'pharmacy',
    period: 'range',
    bar: 'net',
    figures: [{ key: 'share', title: 'نسبة التأمين', type: 'percent' }],
    columns: [
      DAY,
      { key: 'insuredBills', title: 'فواتير التأمين', type: 'count' },
      { key: 'insured', title: 'مبيعات التأمين', type: 'money' },
      { key: 'otherBills', title: 'فواتير البيع المباشر', type: 'count' },
      { key: 'other', title: 'البيع المباشر', type: 'money' },
      NET,
      { key: 'share', title: 'نسبة التأمين', type: 'percent' },
    ],
  },
  {
    id: 'pharm-insurers',
    title: 'مطالبات شركات التأمين وأعمارها',
    about:
      'فواتير الصرف على التأمين خلال الفترة لكل شركة، شاملة الضريبة بعد المرتجعات، والمسدد والمتبقي حتى الآن حسب عمر الفاتورة.',
    group: 'pharmacy',
    period: 'range',
    bar: 'open',
    columns: [
      INSURER,
      { key: 'claims', title: 'المطالبات', type: 'count' },
      { key: 'claimed', title: 'قيمة الفواتير', type: 'money' },
      { key: 'patientShare', title: 'حصة المرضى', type: 'money' },
      { key: 'patientDue', title: 'المتبقي على المرضى', type: 'money' },
      { key: 'paid', title: 'المسدد من الشركة', type: 'money' },
      { key: 'open', title: 'المتبقي على الشركة', type: 'money' },
      { key: 'd30', title: 'حتى 30 يومًا', type: 'money' },
      { key: 'd60', title: '31 إلى 60', type: 'money' },
      { key: 'd90', title: '61 إلى 90', type: 'money' },
      { key: 'over90', title: 'أكثر من 90', type: 'money' },
    ],
  },
  {
    id: 'pharm-patient-share',
    title: 'تحصيل حصة المرضى',
    about:
      'ما حُصّل من المرضى عند الصرف على التأمين، ناقص السندات الملغاة في يوم إلغائها. لا يشمل المبالغ المردودة بسند صرف.',
    group: 'pharmacy',
    period: 'range',
    columns: [
      DAY,
      { key: 'account', title: 'الصندوق أو البنك' },
      INSURER,
      { key: 'receipts', title: 'السندات', type: 'count' },
      { key: 'taken', title: 'المحصّل', type: 'money' },
      { key: 'back', title: 'الملغى', type: 'money' },
      { key: 'net', title: 'صافي التحصيل', type: 'money' },
    ],
  },
  {
    id: 'pharm-returns',
    title: 'مرتجعات الأدوية',
    about: 'الأدوية المرتجعة من العملاء بإشعارات دائنة مرحّلة، بقيمتها وسبب إرجاعها.',
    group: 'pharmacy',
    period: 'range',
    columns: [
      DAY,
      {
        key: 'number',
        title: 'رقم الإشعار',
        href: (r: Row) => `/sales/credit-notes/${r.noteId}`,
      },
      { key: 'invoice', title: 'رقم الفاتورة', href: invoice },
      MEDICINE,
      LOT,
      QTY,
      NET,
      { key: 'total', title: 'القيمة مع الضريبة', type: 'money' },
      { key: 'reason', title: 'السبب' },
    ],
  },
  {
    id: 'pharm-expired-disposals',
    title: 'إتلاف الأدوية المنتهية',
    about:
      'ما أُخرج بتسوية مخزون من تشغيلات انتهت صلاحيتها قبل تاريخ التسوية، بتكلفته. لا يشمل العجز ولا التالف غير المنتهي.',
    group: 'pharmacy',
    period: 'range',
    columns: [
      DAY,
      {
        key: 'number',
        title: 'رقم التسوية',
        href: (r: Row) => `/inventory/adjustments/${r.adjustmentId}`,
      },
      MEDICINE,
      { key: 'warehouse', title: 'المستودع' },
      LOT,
      { key: 'expiry', title: 'تاريخ الانتهاء', type: 'date' },
      QTY,
      { key: 'cost', title: 'التكلفة', type: 'money' },
      { key: 'memo', title: 'البيان' },
    ],
  },
];
