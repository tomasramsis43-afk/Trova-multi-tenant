import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const ROOM: Column = { key: 'room', title: 'الغرفة' };
const TYPE: Column = { key: 'type', title: 'نوع الغرفة' };
const GUEST: Column = { key: 'guest', title: 'النزيل' };
const PHONE: Column = { key: 'phone', title: 'الجوال' };
const NUMBER: Column = {
  key: 'number',
  title: 'رقم الحجز',
  href: (r: Row) => `/hotel/reservations/${r.id}`,
};
const NIGHTS: Column = { key: 'nights', title: 'الليالي', type: 'count' };

const AVAILABLE: Column = { key: 'available', title: 'الليالي المتاحة', type: 'count' };
const SOLD: Column = { key: 'sold', title: 'الليالي المباعة', type: 'count' };
const OCCUPANCY: Column = { key: 'occupancy', title: 'نسبة الإشغال', type: 'percent' };
const ADR: Column = { key: 'adr', title: 'متوسط سعر الليلة', type: 'money' };
const REVPAR: Column = { key: 'revpar', title: 'الإيراد لكل غرفة متاحة', type: 'money' };
const VALUE: Column = { key: 'roomValue', title: 'قيمة الليالي', type: 'money' };
const PERFORMANCE: readonly Column[] = [AVAILABLE, SOLD, OCCUPANCY, ADR, REVPAR, VALUE];

const STATUS = {
  booked: 'محجوز',
  checked_in: 'مقيم',
  checked_out: 'غادر',
  cancelled: 'ملغى',
  no_show: 'لم يحضر',
};

export const HOTEL_REPORTS: readonly ReportInfo[] = [
  {
    id: 'hotel-daily',
    title: 'الأداء اليومي للغرف',
    about:
      'الإشغال ومتوسط سعر الليلة والإيراد لكل غرفة متاحة يوميًا حتى اليوم، بسعر الحجز شامل الضريبة دون الرسوم والخدمات والإشعارات الدائنة. تُحسب بغرفة الحجز وسعره الحاليين.',
    group: 'hotel',
    period: 'range',
    bar: 'occupancy',
    screen: 'hotel-board',
    figures: [OCCUPANCY, ADR, REVPAR],
    columns: [DAY, ...PERFORMANCE],
  },
  {
    id: 'hotel-room-types',
    title: 'الأداء حسب نوع الغرفة',
    about:
      'إشغال كل نوع وسعره وإيراده بسعر الحجز شامل الضريبة، ومتوسط إقامة من غادر في الفترة، حسب النوع الحالي لكل غرفة. تُحسب بغرفة الحجز وسعره الحاليين.',
    group: 'hotel',
    period: 'range',
    bar: 'roomValue',
    screen: 'hotel-board',
    figures: [
      OCCUPANCY,
      ADR,
      REVPAR,
      { key: 'stay', title: 'متوسط الإقامة بالليالي', type: 'decimal' },
    ],
    columns: [
      TYPE,
      { key: 'rooms', title: 'الغرف', type: 'count' },
      ...PERFORMANCE,
      { key: 'departed', title: 'الإقامات المنتهية', type: 'count' },
      { key: 'stay', title: 'متوسط الإقامة بالليالي', type: 'decimal' },
    ],
  },
  {
    id: 'hotel-rooms',
    title: 'استغلال الغرف',
    about:
      'الليالي المباعة والشاغرة لكل غرفة حتى اليوم، وقيمتها بسعر الحجز شامل الضريبة. تاريخ التوقف للصيانة غير مسجل فتُحسب لياليه متاحة. تُحسب بغرفة الحجز وسعره الحاليين.',
    group: 'hotel',
    period: 'range',
    bar: 'occupancy',
    screen: 'hotel-board',
    columns: [
      { key: 'branch', title: 'الفرع' },
      ROOM,
      TYPE,
      AVAILABLE,
      SOLD,
      { key: 'vacant', title: 'الليالي الشاغرة', type: 'count' },
      OCCUPANCY,
      { key: 'stays', title: 'الإقامات', type: 'count' },
      VALUE,
      { key: 'lastNight', title: 'آخر ليلة مباعة', type: 'date' },
    ],
  },
  {
    id: 'hotel-forecast',
    title: 'الإشغال المتوقع',
    about:
      'الوصول والمغادرة والغرف المشغولة أو المحجوزة خلال 30 يومًا من اليوم، وقيمة لياليها شاملة الضريبة حسب الحجوزات الحالية.',
    group: 'hotel',
    period: 'now',
    bar: 'occupancy',
    screen: 'hotel-board',
    columns: [
      DAY,
      { key: 'available', title: 'الغرف', type: 'count' },
      { key: 'arrivals', title: 'الوصول المنتظر', type: 'count' },
      { key: 'departures', title: 'المغادرة المنتظرة', type: 'count' },
      { key: 'sold', title: 'الغرف المشغولة أو المحجوزة', type: 'count' },
      OCCUPANCY,
      VALUE,
    ],
  },
  {
    id: 'hotel-movements',
    title: 'الوصول والمغادرة',
    about: 'الحجوزات التي يقع وصولها أو مغادرتها في الفترة، دون الملغاة ومن لم يحضر.',
    group: 'hotel',
    period: 'range',
    screen: 'hotel-board',
    columns: [
      DAY,
      { key: 'kind', title: 'الحركة', labels: { arrival: 'وصول', departure: 'مغادرة' } },
      NUMBER,
      ROOM,
      GUEST,
      PHONE,
      { key: 'persons', title: 'الأشخاص', type: 'count' },
      NIGHTS,
      { key: 'status', title: 'الحالة', labels: STATUS },
    ],
  },
  {
    id: 'hotel-in-house',
    title: 'النزلاء المقيمون وأرصدتهم',
    about:
      'المقيمون الآن، وحساب إقامتهم حتى المغادرة المقررة (أو حتى اليوم لمن تجاوزها) شاملًا الضريبة والرسم، ناقص دفعاتهم المقدمة.',
    group: 'hotel',
    period: 'now',
    bar: 'balance',
    screen: 'hotel-board',
    columns: [
      ROOM,
      NUMBER,
      GUEST,
      PHONE,
      { key: 'arrival', title: 'تاريخ الوصول', type: 'date' },
      { key: 'departure', title: 'تاريخ المغادرة', type: 'date' },
      NIGHTS,
      { key: 'bill', title: 'حساب الإقامة', type: 'money' },
      { key: 'held', title: 'الدفعات المقدمة', type: 'money' },
      { key: 'balance', title: 'المتبقي', type: 'money' },
    ],
  },
  {
    id: 'hotel-lost',
    title: 'الحجوزات الملغاة وعدم الحضور',
    about:
      'حسب تاريخ الوصول المقرر: الليالي المفقودة وقيمتها، ورسم الإلغاء المفوتر شامل الضريبة. تاريخ الإلغاء نفسه غير مسجل.',
    group: 'hotel',
    period: 'range',
    screen: 'hotel-board',
    figures: [{ key: 'lostShare', title: 'نسبة الإلغاء وعدم الحضور', type: 'percent' }],
    columns: [
      { key: 'day', title: 'تاريخ الوصول', type: 'date' },
      { key: 'status', title: 'الحالة', labels: STATUS },
      NUMBER,
      ROOM,
      GUEST,
      PHONE,
      NIGHTS,
      { key: 'value', title: 'قيمة الليالي', type: 'money' },
      { key: 'fee', title: 'رسم الإلغاء', type: 'money' },
    ],
  },
  {
    id: 'hotel-revenue',
    title: 'إيراد الإقامة والخدمات',
    about:
      'بنود فواتير الإقامة ورسوم الإلغاء المرحلة حسب تاريخ الفاتورة، ناقص الإشعارات الدائنة في تاريخها.',
    group: 'hotel',
    period: 'range',
    bar: 'net',
    screen: 'hotel-board',
    columns: [
      { key: 'kind', title: 'نوع الإيراد', labels: { room: 'الإقامة', extra: 'خدمات ورسوم' } },
      { key: 'item', title: 'البند' },
      { key: 'net', title: 'الصافي قبل الضريبة', type: 'money' },
      { key: 'tax', title: 'الضريبة', type: 'money' },
      { key: 'total', title: 'الإجمالي', type: 'money' },
      { key: 'share', title: 'النسبة من الإيراد', type: 'percent' },
    ],
  },
  {
    id: 'hotel-collections',
    title: 'التحصيل اليومي',
    about:
      'دفعات الحجوزات وسندات فواتير الإقامة في كل صندوق أو بنك، ناقص المردود والملغى، كلٌّ في يومه.',
    group: 'hotel',
    period: 'range',
    bar: 'net',
    screen: 'hotel-board',
    columns: [
      DAY,
      { key: 'account', title: 'الصندوق أو البنك' },
      { key: 'receipts', title: 'السندات', type: 'count' },
      { key: 'taken', title: 'المحصّل', type: 'money' },
      { key: 'back', title: 'المردود والملغى', type: 'money' },
      { key: 'net', title: 'صافي التحصيل', type: 'money' },
    ],
  },
  {
    id: 'hotel-debts',
    title: 'المبالغ المتبقية بعد المغادرة',
    about:
      'فواتير الإقامة ورسوم الإلغاء التي لم تُسدد بالكامل حتى الآن، دون خصم المبالغ غير الموزعة على فواتير.',
    group: 'hotel',
    period: 'now',
    bar: 'open',
    screen: 'hotel-board',
    columns: [
      NUMBER,
      GUEST,
      PHONE,
      { key: 'invoice', title: 'رقم الفاتورة', href: (r: Row) => `/sales/invoices/${r.invoiceId}` },
      { key: 'day', title: 'تاريخ الفاتورة', type: 'date' },
      { key: 'days', title: 'عمر الدين بالأيام', type: 'count' },
      { key: 'total', title: 'قيمة الفاتورة', type: 'money' },
      { key: 'paid', title: 'المسدد', type: 'money' },
      { key: 'open', title: 'المتبقي', type: 'money' },
    ],
  },
  {
    id: 'hotel-sources',
    title: 'مصادر الحجز',
    about:
      'الحجوزات التي يقع وصولها في الفترة حسب مصدرها، وليالي ما لم يُلغَ منها وقيمته شاملة الضريبة.',
    group: 'hotel',
    period: 'range',
    bar: 'bookings',
    screen: 'hotel-board',
    columns: [
      { key: 'source', title: 'مصدر الحجز' },
      { key: 'bookings', title: 'الحجوزات', type: 'count' },
      { key: 'lost', title: 'الملغاة ولم يحضر', type: 'count' },
      NIGHTS,
      { key: 'value', title: 'قيمة الليالي', type: 'money' },
      { key: 'share', title: 'النسبة', type: 'percent' },
    ],
  },
  {
    id: 'hotel-nationalities',
    title: 'النزلاء حسب الجنسية',
    about:
      'من سجل دخوله في الفترة حسب الجنسية كما كُتبت عند الاستقبال، وليالي كل نزيل من إقامته كاملة.',
    group: 'hotel',
    period: 'range',
    bar: 'guests',
    screen: 'hotel-board',
    columns: [
      { key: 'nationality', title: 'الجنسية' },
      { key: 'guests', title: 'النزلاء', type: 'count' },
      { key: 'stays', title: 'الإقامات', type: 'count' },
      { key: 'nights', title: 'ليالي النزلاء', type: 'count' },
      { key: 'share', title: 'النسبة', type: 'percent' },
    ],
  },
];
