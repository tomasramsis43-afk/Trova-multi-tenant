import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const CODE: Column = { key: 'code', title: 'رمز الأصل' };
const ASSET: Column = { key: 'asset', title: 'الأصل' };
const CATEGORY: Column = { key: 'category', title: 'فئة الأصل' };
const BRANCH: Column = { key: 'branch', title: 'الفرع' };
const ACQUIRED: Column = { key: 'acquired', title: 'تاريخ الاقتناء', type: 'date' };
const money = (key: string, title: string): Column => ({ key, title, type: 'money' });

const STATUS: Column = {
  key: 'status',
  title: 'الحالة',
  labels: {
    pending: 'لم يحن استحقاقه',
    due_today: 'يستحق اليوم',
    overdue: 'مستحق ولم يُسوَّ',
    cleared: 'مسوّى',
    bounced: 'مرتد أو ملغى',
  },
};

const CHEQUE: readonly Column[] = [
  { key: 'dueDate', title: 'تاريخ الاستحقاق', type: 'date' },
  { key: 'number', title: 'رقم الشيك' },
  { key: 'bank', title: 'البنك' },
];

const SETTLEMENT: readonly Column[] = [
  { key: 'day', title: 'تاريخ السند', type: 'date' },
  STATUS,
  { key: 'settledDate', title: 'تاريخ التسوية', type: 'date' },
  money('amount', 'المبلغ'),
  money('open', 'المبلغ القائم'),
];

const RECEIPT = (r: Row) => `/sales/receipts/${r.id}`;

const DUE_FIGURES: Column[] = [
  money('total', 'إجمالي الشيكات عدا المرتدة والملغاة'),
  money('cleared', 'المسوّى منها'),
];

export const ASSETS_REPORTS: readonly ReportInfo[] = [
  {
    id: 'asset-register',
    title: 'سجل الأصول الثابتة وقيمتها الدفترية',
    about:
      'الأصول القائمة في نهاية الفترة بتكلفتها ومجمع إهلاكها وقيمتها الدفترية. الأصول المستبعدة في تقرير الإضافات والاستبعادات. ويُترك المجمع والقيمة الدفترية فارغين لأصل له إهلاك سابق إذا انتهت الفترة قبل بدء إهلاكه في البرنامج، فلا يدخلان في إجماليهما.',
    group: 'assets',
    period: 'range',
    columns: [
      CODE,
      ASSET,
      CATEGORY,
      BRANCH,
      ACQUIRED,
      money('cost', 'التكلفة'),
      money('before', 'مجمع الإهلاك أول الفترة'),
      money('period', 'إهلاك الفترة'),
      money('accumulated', 'مجمع الإهلاك'),
      money('bookValue', 'القيمة الدفترية'),
    ],
  },
  {
    id: 'asset-depreciation',
    title: 'إهلاك الفترة حسب الفئة',
    about: 'الإهلاك المرحّل للأشهر المنتهية خلال الفترة، دون الدورات المعكوسة.',
    group: 'assets',
    period: 'range',
    bar: 'depreciation',
    columns: [
      CATEGORY,
      BRANCH,
      { key: 'assets', title: 'عدد الأصول', type: 'count' },
      { key: 'months', title: 'عدد الأشهر', type: 'count' },
      money('depreciation', 'الإهلاك'),
    ],
  },
  {
    id: 'asset-movements',
    title: 'إضافات الأصول واستبعاداتها',
    about:
      'ما أُضيف إلى السجل وما استُبعد منه خلال الفترة، والربح أو الخسارة من الاستبعاد (الخسارة بالسالب) قبل الضريبة. الأصل القائم يظهر بتاريخ تسجيله في البرنامج.',
    group: 'assets',
    period: 'range',
    columns: [
      DAY,
      {
        key: 'kind',
        title: 'الحركة',
        labels: { purchased: 'شراء', registered: 'تسجيل أصل قائم', disposed: 'استبعاد' },
      },
      CODE,
      ASSET,
      CATEGORY,
      BRANCH,
      money('added', 'تكلفة الإضافات'),
      money('disposed', 'تكلفة المستبعد'),
      money('accumulated', 'مجمع إهلاك المستبعد'),
      money('proceeds', 'متحصلات الاستبعاد'),
      money('gain', 'ربح أو خسارة الاستبعاد'),
    ],
  },
  {
    id: 'asset-fully-depreciated',
    title: 'الأصول المهلكة دفتريًا',
    about: 'أصول ما زالت في الخدمة ولم يبق من قيمتها ما يُهلك غير القيمة المتبقية.',
    group: 'assets',
    period: 'now',
    columns: [
      CODE,
      ASSET,
      CATEGORY,
      BRANCH,
      ACQUIRED,
      money('cost', 'التكلفة'),
      money('salvage', 'القيمة المتبقية'),
      money('accumulated', 'مجمع الإهلاك'),
      money('bookValue', 'القيمة الدفترية'),
    ],
  },
  {
    id: 'cheque-received',
    title: 'استحقاقات شيكات العملاء',
    about: 'الشيكات المستلمة التي يحل استحقاقها خلال الفترة وحالتها اليوم.',
    group: 'accounting',
    period: 'range',
    figures: DUE_FIGURES,
    columns: [
      ...CHEQUE,
      { key: 'party', title: 'العميل' },
      { key: 'docNumber', title: 'سند القبض', href: RECEIPT },
      ...SETTLEMENT,
    ],
  },
  {
    id: 'cheque-issued',
    title: 'استحقاقات الشيكات الصادرة للموردين',
    about: 'شيكات الشركة التي يحل استحقاقها خلال الفترة وحالتها اليوم، لتدبير السيولة.',
    group: 'accounting',
    period: 'range',
    figures: DUE_FIGURES,
    columns: [
      ...CHEQUE,
      { key: 'party', title: 'المورد' },
      { key: 'docNumber', title: 'سند الصرف' },
      ...SETTLEMENT,
    ],
  },
  {
    id: 'cheque-returned',
    title: 'شيكات العملاء المرتدة والملغاة',
    about: 'شيكات العملاء التي عُكس سندها خلال الفترة، لارتدادها أو لإلغاء السند، مع السبب.',
    group: 'accounting',
    period: 'range',
    columns: [
      { key: 'day', title: 'تاريخ الارتداد أو الإلغاء', type: 'date' },
      { key: 'number', title: 'رقم الشيك' },
      { key: 'bank', title: 'البنك' },
      { key: 'party', title: 'العميل' },
      { key: 'phone', title: 'الجوال' },
      { key: 'docNumber', title: 'سند القبض', href: RECEIPT },
      { key: 'dueDate', title: 'تاريخ الاستحقاق', type: 'date' },
      { key: 'reason', title: 'السبب' },
      money('amount', 'المبلغ'),
    ],
  },
];
