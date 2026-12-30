import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const PROPERTY: Column = { key: 'property', title: 'العقار' };
const UNIT: Column = { key: 'unit', title: 'الوحدة' };
const TENANT: Column = { key: 'tenant', title: 'المستأجر' };
const PHONE: Column = { key: 'phone', title: 'الجوال' };
const OWNER: Column = { key: 'owner', title: 'المالك' };
const COUNT_OF_DUE: Column = { key: 'instalments', title: 'الأقساط', type: 'count' };
const RATE: Column = { key: 'rate', title: 'نسبة التحصيل', type: 'percent' };
const OCCUPANCY: Column = { key: 'rate', title: 'نسبة الإشغال', type: 'percent' };

const lease = (row: Row) => `/realestate/leases/${String(row.id)}`;
const sale = (row: Row) => `/realestate/sales/${String(row.id)}`;
const LEASE_NUMBER: Column = { key: 'number', title: 'رقم العقد', href: lease };

export const REAL_ESTATE_REPORTS: readonly ReportInfo[] = [
  {
    id: 're-occupancy',
    title: 'إشغال العقارات',
    about:
      'وحدات كل عقار اليوم: المؤجرة والمحجوزة والشاغرة والمباعة، ونسبة المؤجر من غير المباع. تشمل الوحدات غير الموقوفة.',
    group: 'realestate',
    screen: 'realestate-properties',
    period: 'now',
    bar: 'rate',
    figures: [OCCUPANCY],
    columns: [
      PROPERTY,
      OWNER,
      { key: 'units', title: 'الوحدات', type: 'count' },
      { key: 'let', title: 'مؤجرة', type: 'count' },
      { key: 'reserved', title: 'محجوزة', type: 'count' },
      { key: 'vacant', title: 'شاغرة', type: 'count' },
      { key: 'sold', title: 'مباعة', type: 'count' },
      OCCUPANCY,
    ],
  },
  {
    id: 're-rent-roll',
    title: 'سجل الإيجارات السارية',
    about:
      'العقود السارية اليوم بقيمة دفعة الفترة الحالية وما يقابلها سنويًا شاملةً الضريبة، ومبلغ الضمان المحفوظ.',
    group: 'realestate',
    screen: 'realestate-leases',
    period: 'now',
    columns: [
      LEASE_NUMBER,
      TENANT,
      PHONE,
      PROPERTY,
      UNIT,
      { key: 'start', title: 'البداية', type: 'date' },
      { key: 'end', title: 'النهاية', type: 'date' },
      { key: 'months', title: 'الأشهر في الدفعة', type: 'count' },
      { key: 'amount', title: 'قيمة الدفعة', type: 'money' },
      { key: 'annual', title: 'الإيجار السنوي', type: 'money' },
      { key: 'deposit', title: 'مبلغ الضمان المحفوظ', type: 'money' },
    ],
  },
  {
    id: 're-vacant',
    title: 'الوحدات الشاغرة',
    about:
      'الوحدات غير المشغولة اليوم ومنذ متى: من اليوم التالي لآخر عقد، أو من تاريخ إضافتها إن لم تؤجر من قبل. الوحدة الملغى بيعها تظهر شاغرة بعد إشغال من تاريخ الإشعار الدائن.',
    group: 'realestate',
    screen: 'realestate-properties',
    period: 'now',
    columns: [
      PROPERTY,
      UNIT,
      {
        key: 'kind',
        title: 'النوع',
        labels: { residential: 'سكني', commercial: 'تجاري', other: 'أخرى' },
      },
      {
        key: 'history',
        title: 'الحالة',
        labels: { never: 'لم تؤجر من قبل', left: 'شغرت بعد إشغال' },
      },
      { key: 'since', title: 'شاغرة منذ', type: 'date' },
      { key: 'days', title: 'الأيام', type: 'count' },
      { key: 'rent', title: 'الإيجار المعتاد للدفعة', type: 'money' },
      { key: 'next', title: 'بداية العقد القادم', type: 'date' },
    ],
  },
  {
    id: 're-expiring',
    title: 'العقود المنتهية والقريبة من الانتهاء',
    about:
      'العقود التي ينتهي آخر يوم فيها خلال الفترة، وحالتها اليوم، وما تأخر سداده عليها. «انتهت مدته ولم يُنهَ» عقد لم يُسجَّل إنهاؤه.',
    group: 'realestate',
    screen: 'realestate-leases',
    period: 'range',
    columns: [
      { key: 'end', title: 'النهاية', type: 'date' },
      LEASE_NUMBER,
      TENANT,
      PHONE,
      PROPERTY,
      UNIT,
      {
        key: 'state',
        title: 'الحالة',
        labels: { running: 'سارٍ', expired: 'انتهت مدته ولم يُنهَ', closed: 'تم إنهاؤه' },
      },
      { key: 'next', title: 'بداية العقد التالي', type: 'date' },
      { key: 'overdue', title: 'المتأخر', type: 'money' },
    ],
  },
  {
    id: 're-dues',
    title: 'الإيجار المستحق والمحصل',
    about:
      'أقساط الإيجار التي يقع استحقاقها في الفترة حسب الشهر والعقار، وما سُدد منها نقدًا حتى اليوم، بعد طرح الإشعارات الدائنة من المستحق، شاملةً الضريبة.',
    group: 'realestate',
    screen: 'realestate-leases',
    period: 'range',
    figures: [RATE],
    columns: [
      { key: 'month', title: 'الشهر' },
      PROPERTY,
      COUNT_OF_DUE,
      { key: 'due', title: 'المستحق', type: 'money' },
      { key: 'collected', title: 'المسدد', type: 'money' },
      { key: 'open', title: 'المتبقي', type: 'money' },
      RATE,
    ],
  },
  {
    id: 're-overdue',
    title: 'الأقساط المتأخرة وأعمارها',
    about:
      'أقساط الإيجار وبيع الوحدات التي فات تاريخ استحقاقها ولم تُسدَّد، موزعة على أيام التأخير حتى اليوم.',
    group: 'realestate',
    period: 'now',
    bar: 'open',
    columns: [
      {
        key: 'kind',
        title: 'النوع',
        labels: { lease: 'إيجار', sale: 'بيع وحدة' },
      },
      {
        key: 'number',
        title: 'رقم العقد',
        href: (row) => (row.kind === 'sale' ? sale(row) : lease(row)),
      },
      { key: 'customer', title: 'العميل' },
      PHONE,
      PROPERTY,
      UNIT,
      COUNT_OF_DUE,
      { key: 'oldest', title: 'أقدم استحقاق', type: 'date' },
      { key: 'd30', title: 'من 1 إلى 30 يومًا', type: 'money' },
      { key: 'd60', title: 'من 31 إلى 60 يومًا', type: 'money' },
      { key: 'd90', title: 'من 61 إلى 90 يومًا', type: 'money' },
      { key: 'over90', title: 'أكثر من 90 يومًا', type: 'money' },
      { key: 'open', title: 'إجمالي المتأخر', type: 'money' },
    ],
  },
  {
    id: 're-collections',
    title: 'تحصيلات العقارات',
    about:
      'المبالغ المستلمة عن الإيجار وبيع الوحدات في كل صندوق أو بنك، ناقص الملغى في يومه. لا تشمل مبالغ الضمان ولا المردود من شاشة المبيعات.',
    group: 'realestate',
    period: 'range',
    columns: [
      DAY,
      { key: 'account', title: 'الصندوق أو البنك' },
      {
        key: 'kind',
        title: 'النوع',
        labels: {
          rent: 'إيجار أملاك الشركة',
          owner_rent: 'إيجار لحساب الملاك',
          sale: 'بيع الوحدات',
        },
      },
      { key: 'receipts', title: 'عمليات التحصيل', type: 'count' },
      { key: 'taken', title: 'المحصّل', type: 'money' },
      { key: 'back', title: 'الملغى', type: 'money' },
      { key: 'net', title: 'صافي التحصيل', type: 'money' },
    ],
  },
  {
    id: 're-deposits',
    title: 'مبالغ الضمان',
    about: 'المحفوظ من ضمان كل عقد أول الفترة وآخرها، وما استُلم ورُد وخُصم مقابل التلفيات خلالها.',
    group: 'realestate',
    screen: 'realestate-leases',
    period: 'range',
    columns: [
      LEASE_NUMBER,
      TENANT,
      PROPERTY,
      UNIT,
      { key: 'opening', title: 'أول الفترة', type: 'money' },
      { key: 'received', title: 'المستلم', type: 'money' },
      { key: 'refunded', title: 'المردود', type: 'money' },
      { key: 'deducted', title: 'المخصوم', type: 'money' },
      { key: 'carried', title: 'المنقول بالتجديد', type: 'money' },
      { key: 'closing', title: 'المحفوظ آخر الفترة', type: 'money' },
    ],
  },
  {
    id: 're-owners',
    title: 'ملخص أرصدة الملاك',
    about:
      'لكل مالك: الرصيد أول الفترة، والمحصل له، وأتعاب الإدارة شاملة الضريبة، والمصروفات، والمسدد، والمستحق له آخرها.',
    group: 'realestate',
    screen: 'realestate-owners',
    period: 'range',
    bar: 'closing',
    columns: [
      OWNER,
      { key: 'opening', title: 'أول الفترة', type: 'money' },
      { key: 'rent', title: 'الإيجار المحصل', type: 'money' },
      { key: 'deposits', title: 'خصم من الضمان', type: 'money' },
      { key: 'fees', title: 'أتعاب الإدارة', type: 'money' },
      { key: 'expenses', title: 'المصروفات', type: 'money' },
      { key: 'payouts', title: 'المسدد للمالك', type: 'money' },
      { key: 'closing', title: 'المستحق للمالك', type: 'money' },
    ],
  },
  {
    id: 're-fees',
    title: 'إيراد أتعاب إدارة العقارات',
    about:
      'فواتير أتعاب الإدارة الصادرة للملاك وإشعاراتها المدينة والدائنة في الفترة، قبل الضريبة ومعها. لا تشمل الأتعاب التي لم تُخصم بعد.',
    group: 'realestate',
    screen: 'realestate-owners',
    period: 'range',
    columns: [
      DAY,
      {
        key: 'kind',
        title: 'المستند',
        labels: { invoice: 'فاتورة', debit_note: 'إشعار مدين', credit_note: 'إشعار دائن' },
      },
      {
        key: 'number',
        title: 'رقم المستند',
        href: (row) =>
          `/sales/${row.kind === 'credit_note' ? 'credit-notes' : 'invoices'}/${String(row.id)}`,
      },
      OWNER,
      { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' },
      { key: 'tax', title: 'الضريبة', type: 'money' },
      { key: 'total', title: 'الإجمالي', type: 'money' },
    ],
  },
  {
    id: 're-sales',
    title: 'عقود بيع الوحدات وأقساطها',
    about:
      'كل عقد بيع وموقفه اليوم: السعر شامل الضريبة، والإشعارات الدائنة، والمسدد، والمتبقي، والمتأخر، وعدد الأقساط المسددة.',
    group: 'realestate',
    screen: 'realestate-sales',
    period: 'now',
    columns: [
      DAY,
      { key: 'number', title: 'رقم العقد', href: sale },
      { key: 'buyer', title: 'المشتري' },
      PHONE,
      PROPERTY,
      UNIT,
      { key: 'price', title: 'السعر', type: 'money' },
      { key: 'credited', title: 'الإشعارات الدائنة', type: 'money' },
      { key: 'paid', title: 'المسدد', type: 'money' },
      { key: 'open', title: 'المتبقي', type: 'money' },
      { key: 'overdue', title: 'المتأخر', type: 'money' },
      COUNT_OF_DUE,
      { key: 'settled', title: 'الأقساط المسددة', type: 'count' },
      { key: 'next', title: 'أقدم قسط غير مسدد', type: 'date' },
      {
        key: 'state',
        title: 'الحالة',
        labels: { running: 'سارٍ', paid: 'مسدد بالكامل', cancelled: 'ملغى' },
      },
    ],
  },
];
