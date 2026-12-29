import type { Dictionary } from '../index';

export const fleetReports: Dictionary = {
  المسلّمة: 'Delivered',
  'الكيلومترات المسجلة': 'Recorded kilometres',
  'قيمة الرحلات المسلّمة': 'Value of delivered trips',
  'رقم الحجز': 'Booking no.',
  'الوقود لكل كيلومتر': 'Fuel per kilometre',
  'المصروفات لكل كيلومتر': 'Cost per kilometre',
  'نسبة التشغيل': 'Utilisation',
  'الرحلات اليومية وحالاتها': 'Daily trips by status',
  'رحلات كل يوم حسب تاريخ الرحلة وحالتها الحالية (عدد الرحلات دون الملغاة)، وقيمة المسلّمة منها قبل الضريبة.':
    'Trips of each day by trip date and current status (the trip count leaves out cancelled ones), and the value of those delivered, before tax.',
  المخططة: 'Planned',
  'الرحلات حسب العميل': 'Trips by customer',
  'رحلات كل عميل حسب تاريخ الرحلة (دون الملغاة)، وصافي ما فُوتر له عن النقل قبل الضريبة حسب تاريخ الفاتورة.':
    'Each customer’s trips by trip date (cancelled ones left out), and the net transport billed before tax by invoice date.',
  'المفوتر في الفترة': 'Invoiced in the period',
  'الرحلات حسب خط السير': 'Trips by route',
  'الرحلات حسب نقطتي البداية والوصول كما كُتبتا، وأسعارها المتفق عليها قبل الضريبة ومتوسط مسافتها.':
    'Trips by origin and destination as written, with their agreed prices before tax and average distance.',
  'متوسط سعر الرحلة': 'Average trip price',
  'متوسط الكيلومترات': 'Average kilometres',
  'أداء السائقين': 'Driver performance',
  'رحلات كل سائق حسب تاريخ الرحلة، والمسافة من قراءات العداد المسجلة فقط.':
    'Each driver’s trips by trip date; distance comes from recorded odometer readings only.',
  'لم تنتهِ بعد': 'Not finished yet',
  'أيام العمل': 'Days worked',
  'رحلات مسلّمة لم تُفوتر': 'Delivered trips not invoiced',
  'الرحلات المسلّمة التي لا فاتورة قائمة لها حتى الآن، بسعرها قبل الضريبة.':
    'Delivered trips with no standing invoice yet, at their price before tax.',
  'رقم الرحلة': 'Trip no.',
  'أيام منذ الرحلة': 'Days since the trip',
  'مصروفات السيارات وتكلفة الكيلومتر': 'Vehicle expenses and cost per kilometre',
  'سندات صرف كل سيارة قبل الضريبة حسب النوع، مقسومة على كيلومترات الرحلات والتأجير المسجلة فقط؛ لا تُسجل كمية الوقود. التكلفة الإجمالية لكل كيلومتر لا تشمل السيارات التي لا كيلومترات مسجلة لها.':
    'Each vehicle’s expense vouchers before tax by kind, over recorded trip and rental kilometres only; fuel quantity is not recorded. The overall cost per kilometre leaves out vehicles with no recorded kilometres.',
  الوقود: 'Fuel',
  'رسوم الطرق': 'Road tolls',
  'بدل السائق': 'Driver allowance',
  المخالفات: 'Fines',
  'مصروفات أخرى': 'Other expenses',
  'إجمالي المصروفات': 'Total expenses',
  'تشغيل سيارات التأجير وإيرادها': 'Rental fleet utilisation and revenue',
  'الأيام المؤجرة من الأيام المتاحة حتى اليوم (تشمل أيام التوقف)، وصافي إيراد التأجير قبل الضريبة حسب تاريخ الفاتورة.':
    'Days rented out of days available up to today (days out of service included), and net rental revenue before tax by invoice date.',
  'عقود التأجير': 'Rentals',
  'الأيام المؤجرة': 'Days rented',
  'العقود المفتوحة والمتأخرة': 'Open and late rentals',
  'الحجوزات والسيارات المؤجرة الآن، وأيام تأخر المؤجرة عن موعد الإرجاع، وما فات موعد استلامه من الحجوزات، والمبالغ المحتفظ بها.':
    'Bookings and cars now out, days that rented cars are past the return date, bookings past their pick-up date, and money held.',
  'حجز فات موعده': 'Missed booking',
  'موعد الإرجاع': 'Due back',
  'أيام التأخر': 'Days late',
  'مبالغ محتفظ بها': 'Money held',
  'الرسوم الإضافية على التأجير': 'Extra rental charges',
  'ما فُوتر فوق الإيجار (كيلومترات إضافية ورسوم وإشعارات مدينة) مجمعًا حسب وصفه، بعد الإشعارات الدائنة.':
    'What was billed on top of the rent (extra kilometres, charges and debit notes), grouped by description, less credit notes.',
  'عدد المرات': 'Times',
  'تحصيلات التأجير': 'Rental collections',
  'دفعات الحجوزات وفواتير التأجير لكل يوم وحساب نقدي أو بنكي، وما رُد منها أو عُكس. الدفعة المقدمة الموزعة لاحقًا تظهر بتاريخ سند قبضها، فقد تتغير أيام سابقة.':
    'Money received for bookings and rental invoices by day and cash or bank account, and what was refunded or reversed. An advance allocated later shows on its receipt date, so past days can change.',
  'عدد السندات': 'Receipts',
  'المردود والمعكوس': 'Refunded and reversed',
  'المبالغ المتبقية على عقود التأجير': 'Outstanding rental balances',
  'السيارات المرجعة التي لم تُسدد فواتيرها كاملة، شاملة الضريبة.':
    'Returned cars whose invoices are not fully paid, tax included.',
  'أيام منذ الإرجاع': 'Days since return',
  'قيمة الفاتورة': 'Invoice value',
  'وثائق السيارات والسائقين المنتهية والقريبة': 'Expired and expiring vehicle and driver documents',
  'ما انتهى أو ينتهي خلال 60 يومًا للسيارات العاملة والسائقين النشطين.':
    'What has expired or expires within 60 days, for vehicles in service and active drivers.',
  الوثيقة: 'Document',
  'استمارة السيارة': 'Vehicle registration',
  'تأمين السيارة': 'Vehicle insurance',
  'الفحص الدوري': 'Periodic inspection',
  'رخصة القيادة': 'Driving licence',
  'السيارة أو السائق': 'Vehicle or driver',
  'الأيام المتبقية': 'Days left',
};
