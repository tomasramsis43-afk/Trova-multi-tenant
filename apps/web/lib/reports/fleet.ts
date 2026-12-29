import type { Column, ReportInfo, Row } from './types';

const DAY: Column = { key: 'day', title: 'التاريخ', type: 'date' };
const CUSTOMER: Column = { key: 'customer', title: 'العميل' };
const PHONE: Column = { key: 'phone', title: 'الجوال' };
const PLATE: Column = { key: 'plate', title: 'رقم اللوحة' };
const DRIVER: Column = { key: 'driver', title: 'السائق' };
const ORIGIN: Column = { key: 'origin', title: 'من' };
const DESTINATION: Column = { key: 'destination', title: 'إلى' };
const TRIPS: Column = { key: 'trips', title: 'الرحلات', type: 'count' };
const DELIVERED: Column = { key: 'delivered', title: 'المسلّمة', type: 'count' };
const CANCELLED: Column = { key: 'cancelled', title: 'الملغاة', type: 'count' };
const KM: Column = { key: 'km', title: 'الكيلومترات المسجلة', type: 'count' };
const VALUE: Column = { key: 'value', title: 'قيمة الرحلات المسلّمة', type: 'money' };
const NUMBER: Column = {
  key: 'number',
  title: 'رقم الحجز',
  href: (row: Row) => `/fleet/rentals/${row.id}`,
};
const FUEL_KM: Column = { key: 'fuelPerKm', title: 'الوقود لكل كيلومتر', type: 'money' };
const COST_KM: Column = { key: 'costPerKm', title: 'المصروفات لكل كيلومتر', type: 'money' };
const UTILISATION: Column = { key: 'utilisation', title: 'نسبة التشغيل', type: 'percent' };

export const FLEET_REPORTS: readonly ReportInfo[] = [
  {
    id: 'fleet-trip-days',
    title: 'الرحلات اليومية وحالاتها',
    about:
      'رحلات كل يوم حسب تاريخ الرحلة وحالتها الحالية (عدد الرحلات دون الملغاة)، وقيمة المسلّمة منها قبل الضريبة.',
    group: 'fleet',
    screen: 'fleet-trips',
    period: 'range',
    bar: 'trips',
    columns: [
      DAY,
      TRIPS,
      { key: 'planned', title: 'المخططة', type: 'count' },
      { key: 'started', title: 'في الطريق', type: 'count' },
      DELIVERED,
      CANCELLED,
      VALUE,
      KM,
    ],
  },
  {
    id: 'fleet-trip-customers',
    title: 'الرحلات حسب العميل',
    about:
      'رحلات كل عميل حسب تاريخ الرحلة (دون الملغاة)، وصافي ما فُوتر له عن النقل قبل الضريبة حسب تاريخ الفاتورة.',
    group: 'fleet',
    screen: 'fleet-trips',
    period: 'range',
    bar: 'invoiced',
    columns: [
      CUSTOMER,
      TRIPS,
      DELIVERED,
      VALUE,
      { key: 'invoiced', title: 'المفوتر في الفترة', type: 'money' },
    ],
  },
  {
    id: 'fleet-trip-routes',
    title: 'الرحلات حسب خط السير',
    about:
      'الرحلات حسب نقطتي البداية والوصول كما كُتبتا، وأسعارها المتفق عليها قبل الضريبة ومتوسط مسافتها.',
    group: 'fleet',
    screen: 'fleet-trips',
    period: 'range',
    bar: 'trips',
    columns: [
      ORIGIN,
      DESTINATION,
      TRIPS,
      DELIVERED,
      CANCELLED,
      VALUE,
      { key: 'avgPrice', title: 'متوسط سعر الرحلة', type: 'money' },
      { key: 'avgKm', title: 'متوسط الكيلومترات', type: 'count' },
    ],
  },
  {
    id: 'fleet-drivers-performance',
    title: 'أداء السائقين',
    about: 'رحلات كل سائق حسب تاريخ الرحلة، والمسافة من قراءات العداد المسجلة فقط.',
    group: 'fleet',
    screen: 'fleet-trips',
    period: 'range',
    bar: 'delivered',
    columns: [
      DRIVER,
      TRIPS,
      DELIVERED,
      { key: 'open', title: 'لم تنتهِ بعد', type: 'count' },
      CANCELLED,
      { key: 'days', title: 'أيام العمل', type: 'count' },
      KM,
      VALUE,
    ],
  },
  {
    id: 'fleet-unbilled-trips',
    title: 'رحلات مسلّمة لم تُفوتر',
    about: 'الرحلات المسلّمة التي لا فاتورة قائمة لها حتى الآن، بسعرها قبل الضريبة.',
    group: 'fleet',
    screen: 'fleet-trips',
    period: 'now',
    columns: [
      DAY,
      { key: 'number', title: 'رقم الرحلة', href: () => '/fleet' },
      CUSTOMER,
      ORIGIN,
      DESTINATION,
      PLATE,
      DRIVER,
      { key: 'value', title: 'السعر', type: 'money' },
      { key: 'waiting', title: 'أيام منذ الرحلة', type: 'count' },
    ],
  },
  {
    id: 'fleet-vehicle-costs',
    title: 'مصروفات السيارات وتكلفة الكيلومتر',
    about:
      'سندات صرف كل سيارة قبل الضريبة حسب النوع، مقسومة على كيلومترات الرحلات والتأجير المسجلة فقط؛ لا تُسجل كمية الوقود. التكلفة الإجمالية لكل كيلومتر لا تشمل السيارات التي لا كيلومترات مسجلة لها.',
    group: 'fleet',
    screen: 'fleet-vehicles',
    period: 'range',
    bar: 'total',
    figures: [FUEL_KM, COST_KM],
    columns: [
      { ...PLATE, href: () => '/fleet/vehicles' },
      { key: 'name', title: 'السيارة' },
      { key: 'fuel', title: 'الوقود', type: 'money' },
      { key: 'maintenance', title: 'الصيانة', type: 'money' },
      { key: 'toll', title: 'رسوم الطرق', type: 'money' },
      { key: 'driver', title: 'بدل السائق', type: 'money' },
      { key: 'insurance', title: 'التأمين', type: 'money' },
      { key: 'fine', title: 'المخالفات', type: 'money' },
      { key: 'other', title: 'مصروفات أخرى', type: 'money' },
      { key: 'total', title: 'إجمالي المصروفات', type: 'money' },
      KM,
      FUEL_KM,
      COST_KM,
    ],
  },
  {
    id: 'fleet-utilisation',
    title: 'تشغيل سيارات التأجير وإيرادها',
    about:
      'الأيام المؤجرة من الأيام المتاحة حتى اليوم (تشمل أيام التوقف)، وصافي إيراد التأجير قبل الضريبة حسب تاريخ الفاتورة.',
    group: 'fleet',
    screen: 'fleet-rentals',
    period: 'range',
    bar: 'revenue',
    figures: [UTILISATION],
    columns: [
      PLATE,
      { key: 'name', title: 'السيارة' },
      { key: 'rentals', title: 'عقود التأجير', type: 'count' },
      { key: 'rented', title: 'الأيام المؤجرة', type: 'count' },
      { key: 'available', title: 'الأيام المتاحة', type: 'count' },
      UTILISATION,
      { key: 'revenue', title: 'صافي الإيراد', type: 'money' },
    ],
  },
  {
    id: 'fleet-open-rentals',
    title: 'العقود المفتوحة والمتأخرة',
    about:
      'الحجوزات والسيارات المؤجرة الآن، وأيام تأخر المؤجرة عن موعد الإرجاع، وما فات موعد استلامه من الحجوزات، والمبالغ المحتفظ بها.',
    group: 'fleet',
    screen: 'fleet-rentals',
    period: 'now',
    columns: [
      NUMBER,
      {
        key: 'status',
        title: 'الحالة',
        labels: { booked: 'محجوزة', missed: 'حجز فات موعده', active: 'مع العميل' },
      },
      PLATE,
      CUSTOMER,
      PHONE,
      { key: 'startDate', title: 'من تاريخ', type: 'date' },
      { key: 'endDate', title: 'موعد الإرجاع', type: 'date' },
      { key: 'late', title: 'أيام التأخر', type: 'count' },
      { key: 'dailyRate', title: 'سعر اليوم شامل الضريبة', type: 'money' },
      { key: 'held', title: 'مبالغ محتفظ بها', type: 'money' },
    ],
  },
  {
    id: 'fleet-rental-extras',
    title: 'الرسوم الإضافية على التأجير',
    about:
      'ما فُوتر فوق الإيجار (كيلومترات إضافية ورسوم وإشعارات مدينة) مجمعًا حسب وصفه، بعد الإشعارات الدائنة.',
    group: 'fleet',
    screen: 'fleet-rentals',
    period: 'range',
    bar: 'total',
    columns: [
      { key: 'charge', title: 'البند' },
      { key: 'times', title: 'عدد المرات', type: 'count' },
      { key: 'net', title: 'قبل الضريبة', type: 'money' },
      { key: 'tax', title: 'الضريبة', type: 'money' },
      { key: 'total', title: 'شامل الضريبة', type: 'money' },
    ],
  },
  {
    id: 'fleet-rental-collections',
    title: 'تحصيلات التأجير',
    about:
      'دفعات الحجوزات وفواتير التأجير لكل يوم وحساب نقدي أو بنكي، وما رُد منها أو عُكس. الدفعة المقدمة الموزعة لاحقًا تظهر بتاريخ سند قبضها، فقد تتغير أيام سابقة.',
    group: 'fleet',
    screen: 'fleet-rentals',
    period: 'range',
    bar: 'net',
    columns: [
      DAY,
      { key: 'account', title: 'حساب التحصيل' },
      { key: 'receipts', title: 'عدد السندات', type: 'count' },
      { key: 'received', title: 'المقبوض', type: 'money' },
      { key: 'back', title: 'المردود والمعكوس', type: 'money' },
      { key: 'net', title: 'صافي التحصيل', type: 'money' },
    ],
  },
  {
    id: 'fleet-rental-balances',
    title: 'المبالغ المتبقية على عقود التأجير',
    about: 'السيارات المرجعة التي لم تُسدد فواتيرها كاملة، شاملة الضريبة.',
    group: 'fleet',
    screen: 'fleet-rentals',
    period: 'now',
    columns: [
      NUMBER,
      PLATE,
      CUSTOMER,
      PHONE,
      { key: 'returnedOn', title: 'تاريخ الإرجاع', type: 'date' },
      { key: 'since', title: 'أيام منذ الإرجاع', type: 'count' },
      { key: 'billed', title: 'قيمة الفاتورة', type: 'money' },
      { key: 'paid', title: 'المسدد', type: 'money' },
      { key: 'open', title: 'المتبقي', type: 'money' },
    ],
  },
  {
    id: 'fleet-documents',
    title: 'وثائق السيارات والسائقين المنتهية والقريبة',
    about: 'ما انتهى أو ينتهي خلال 60 يومًا للسيارات العاملة والسائقين النشطين.',
    group: 'fleet',
    screen: 'fleet-vehicles',
    period: 'now',
    columns: [
      {
        key: 'kind',
        title: 'الوثيقة',
        labels: {
          registration: 'استمارة السيارة',
          insurance: 'تأمين السيارة',
          inspection: 'الفحص الدوري',
          license: 'رخصة القيادة',
        },
      },
      {
        key: 'holder',
        title: 'السيارة أو السائق',
        href: (row: Row) => (row.vehicle ? `/fleet/vehicles/${row.vehicle}` : '/fleet/drivers'),
      },
      { key: 'expiry', title: 'تاريخ الانتهاء', type: 'date' },
      { key: 'daysLeft', title: 'الأيام المتبقية', type: 'count' },
    ],
  },
];
