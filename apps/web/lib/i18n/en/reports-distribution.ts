import type { Dictionary } from '../index';

export const distributionReports: Dictionary = {
  'لم يتم البيع': 'Not sold',
  'المحل مغلق': 'Shop closed',
  'الزيارات المثمرة': 'Productive visits',
  'المبيعات قبل الضريبة': 'Sales before tax',
  'المرتجعات قبل الضريبة': 'Returns before tax',
  'صافي المبيعات': 'Net sales',
  'نسبة الزيارات المثمرة': 'Strike rate',
  'متوسط الفاتورة': 'Average invoice',
  'نسبة التغطية': 'Coverage rate',
  'نسبة التحصيل': 'Collection rate',
  'أداء المناديب': 'Rep performance',
  'زيارات كل مندوب ومبيعاته المسجلة باسمه قبل الضريبة، ومرتجعاتها، وما دخل عهدته النقدية.':
    "Each rep's visits, sales in their name before tax, returns, and money taken into their cash custody.",
  'الحركة اليومية للمناديب': 'Reps day by day',
  'زيارات كل مندوب ومبيعاته قبل الضريبة وتحصيله لكل يوم.':
    "Each rep's visits, sales before tax and collections for every day.",
  'تغطية خطوط السير': 'Route coverage',
  'المحلات المخططة حسب يوم الأسبوع مقابل ما تمت زيارته، وفق الخطوط ومحلاتها الحالية منذ إنشاء الخط.':
    'Planned stops by weekday against those visited, from the routes and their shops as they are now, since each route was opened.',
  'يوم الأسبوع': 'Weekday',
  'محلات الخط': 'Shops on route',
  'عدد الأيام': 'Number of days',
  'الزيارات المخططة': 'Planned visits',
  'الزيارات المنفذة': 'Visits made',
  'نتائج الزيارات': 'Visit outcomes',
  'توزيع زيارات كل مندوب حسب نتيجتها، وعدد ما سُجلت له ملاحظة.':
    "Each rep's visits by outcome, and how many carry a note.",
  'النسبة من زياراته': 'Share of their visits',
  بملاحظة: 'With a note',
  'الزيارات بدون بيع': 'Visits without a sale',
  'كل زيارة لم ينتج عنها بيع من الهاتف، مع الملاحظة التي كتبها المندوب عن السبب.':
    "Every visit that led to no sale from the phone, with the rep's note on why.",
  'ملاحظة المندوب': "Rep's note",
  'عملاء بلا زيارة أو شراء مؤخرًا': 'Customers not visited or not buying lately',
  'عملاء خطوط السير الذين مضى على آخر زيارة أو شراء لهم أكثر من 30 يومًا، والمتبقي على فواتيرهم دون خصم الدفعات غير الموزعة.':
    'Route customers last visited or last buying over 30 days ago, and what is left on their invoices, unallocated payments not deducted.',
  'آخر زيارة': 'Last visit',
  'أيام منذ الزيارة': 'Days since visit',
  'آخر شراء': 'Last purchase',
  'أيام منذ الشراء': 'Days since purchase',
  'الرصيد المفتوح': 'Open balance',
  'مبيعات المناديب حسب الصنف': 'Rep sales by item',
  'الكميات المباعة والمرتجعة وقيمتها قبل الضريبة لكل صنف ومندوب.':
    'Quantities sold and returned and their value before tax, by item and rep.',
  'الكمية المباعة': 'Quantity sold',
  'الكمية المرتجعة': 'Quantity returned',
  'تحصيل المناديب مقابل المبيعات': 'Rep collections against sales',
  'ما دخل عهدة كل مندوب ناقص الملغى والمردود، مقابل مبيعاته شاملة الضريبة بعد المرتجعات؛ وقد تتجاوز النسبة 100% بتحصيل ديون سابقة.':
    "What went into each rep's custody less reversals and refunds, against their sales with tax after returns; old debts can take the rate above 100%.",
  'على فواتير اليوم نفسه': "On the same day's invoices",
  'ديون سابقة ودفعات مقدمة': 'Earlier debts and advances',
  'ملغى أو مردود': 'Reversed or refunded',
  'المبيعات شاملة الضريبة': 'Sales with tax',
  'المورَّد في التسويات': 'Handed over at settlements',
  'تسويات المناديب': 'Rep settlements',
  'النقد المطلوب من المندوب وقت كل تسوية وما ورّده والمتبقي في عهدته، وعدد أصناف العجز والزيادة في السيارة.':
    'Cash the rep owed at each settlement, what was handed over and what is still held, and the number of items short or over on the van.',
  'النقد المطلوب': 'Cash due',
  'النقد المورَّد': 'Cash handed over',
  'المتبقي في العهدة': 'Still in custody',
  'أصناف بها عجز': 'Items short',
  'أصناف بها زيادة': 'Items over',
  'فروقات جرد سيارات المناديب': 'Van count differences',
  'ما اختلف فيه المعدود عن الرصيد الدفتري عند التسوية؛ ولا يتغير المخزون إلا باعتماد الجرد.':
    'Where the count at settlement differed from the books; stock changes only once the count is approved.',
  'الرصيد الدفتري': 'Book quantity',
  'طلبات التحميل وما تم تحميله': 'Load requests and loads',
  'المطلوب من كل صنف حسب تاريخ الطلب وما حُمّل منه، والتحميل المباشر بدون طلب حسب تاريخ التحويل.':
    'Quantity asked for each item by request date and what was loaded, plus loads made without a request by transfer date.',
  'المحمَّل من الطلبات': 'Loaded on requests',
  'النقص عن المطلوب': 'Short of request',
  المرفوض: 'Rejected',
  'بانتظار التحميل': 'Waiting to be loaded',
  'مخزون سيارات المناديب': 'Stock on rep vans',
  'الأصناف الموجودة الآن في كل سيارة وقيمتها بالتكلفة.':
    'Items on each van now and their value at cost.',
  'القيمة بالتكلفة': 'Value at cost',
  السبب: 'Reason',
  'كل زيارة لم ينتج عنها بيع من الهاتف، مع سبب عدم البيع وملاحظة المندوب.':
    'Every visit with no sale from the phone, with the reason and the rep note.',
};
