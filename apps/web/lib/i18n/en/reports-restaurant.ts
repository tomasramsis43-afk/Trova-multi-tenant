import type { Dictionary } from '../index';

/** The restaurant reports. */
export const restaurantReports: Dictionary = {
  'مبيعات لا تطابق طلبها، غير مشمولة': 'Sales not matching their order, left out',
  'المادة الخام': 'Raw material',
  'نوع الطلب': 'Order type',
  الضيوف: 'Guests',
  'متوسط الطلب': 'Average order',
  'متوسط الضيف': 'Average per guest',
  'تكلفة المواد الخام': 'Ingredient cost',
  'نسبة التكلفة': 'Cost percentage',
  'الكمية المحضرة': 'Quantity prepared',
  'متوسط التحضير': 'Average preparation',
  'أطول تحضير': 'Longest preparation',
  'حركة الطلبات اليومية': 'Daily orders',
  'الطلبات المدفوعة وضيوفها ومتوسطاتها لكل يوم، من فواتير الكاشير المرتبطة بها قبل الضريبة.':
    'Paid orders, their guests and averages for each day, from their till invoices before tax.',
  'المبيعات حسب نوع الطلب': 'Sales by order type',
  'الصالة والسفري والتوصيل: عدد الطلبات المدفوعة وصافي إيرادها قبل الضريبة.':
    'Dine-in, takeaway and delivery: paid orders and their net revenue before tax.',
  'هندسة قائمة الطعام': 'Menu engineering',
  'شعبية كل صنف وربحيته قبل الضريبة. التكلفة من حركات المخزون، وتُوزَّع المواد الخام للفاتورة حسب قائمة المكونات الحالية، دون فروق التكلفة اللاحقة، وما لا تُعرف تكلفته لا يُصنَّف. أقصى فترة سنة.':
    'Each item’s popularity and profitability before tax. Cost comes from stock movements, with an invoice’s ingredients shared by the current recipes and without later cost adjustments; items of unknown cost are not classified.',
  'هامش الوحدة': 'Margin per unit',
  'نجم: رائج ومربح': 'Star: popular and profitable',
  'رائج منخفض الهامش': 'Plough-horse: popular, low margin',
  'مربح قليل الطلب': 'Puzzle: profitable, low demand',
  'قليل الطلب والربح': 'Dog: low demand and margin',
  'المبيعات حسب أقسام القائمة': 'Sales by menu section',
  'إيراد كل قسم وتكلفة مواده الخام قبل الضريبة، حسب أقسام القائمة الحالية. الهامش لما عُرفت تكلفته فقط. أقصى فترة سنة.':
    'Revenue and ingredient cost of each section before tax, by the current menu sections. Margin covers only items of known cost.',
  'إيراد بلا تكلفة معروفة': 'Revenue of unknown cost',
  'استهلاك المواد الخام': 'Ingredient consumption',
  'ما صُرف من المخزون تلقائيًا حسب قوائم المكونات مع المبيعات، بتكلفته وقت الصرف.':
    'What sales took out of stock by recipe, at its cost when it was taken.',
  الخامة: 'Ingredient',
  'الكمية المستهلكة': 'Quantity used',
  'النسبة من التكلفة': 'Share of cost',
  'دوران الطاولات': 'Table turnover',
  'طلبات كل طاولة المدفوعة وإيرادها قبل الضريبة، ومتوسط المدة من فتح الطلب حتى تسجيل سداده.':
    'Paid orders and revenue before tax of each table, and the average time from opening an order until its payment was recorded.',
  المقاعد: 'Seats',
  'متوسط مدة الجلسة': 'Average sitting time',
  'الطلبات المفتوحة في كل ساعة من أيام الأسبوع، ومنها ما أُلغي لاحقًا.':
    'Orders opened in each hour across the weekdays, including those cancelled later.',
  'النسبة من الطلبات': 'Share of orders',
  'أداء النادلين': 'Staff performance',
  'الطلبات المدفوعة وإيرادها قبل الضريبة حسب المستخدم الذي فتح الطلب.':
    'Paid orders and revenue before tax by the user who opened the order.',
  'الأصناف والطلبات الملغاة': 'Cancelled items and orders',
  'كل إلغاء لصنف أُرسل إلى المطبخ أو لطلب كامل، بسببه ومن نفّذه.':
    'Every cancellation of an item sent to the kitchen or of a whole order, with its reason and who did it.',
  'رقم الطلب': 'Order number',
  'طلب كامل': 'Whole order',
  'بعد الإرسال للمطبخ': 'After sending to kitchen',
  نعم: 'Yes',
  'زمن التحضير حسب محطة المطبخ': 'Preparation time by kitchen station',
  'المدة من إرسال الصنف إلى المطبخ حتى تعليمه جاهزًا، لطلبات الفترة.':
    'Time from sending an item to the kitchen until it was marked ready, for the period’s orders.',
  'الأصناف الأبطأ تحضيرًا': 'Slowest items to prepare',
  'أصناف المطبخ مرتبة من الأطول في متوسط زمن التحضير.':
    'Kitchen items ordered from the longest average preparation time.',
  'الحجوزات وعدم الحضور': 'Reservations and no-shows',
  'حجوزات كل يوم وما حضر منها وما أُلغي وما لم يحضر أصحابه، بحالتها الحالية.':
    'Each day’s reservations: seated, cancelled and no-shows, as they stand now.',
  'لم تُحدَّد حالته': 'Not yet marked',
  'ضيوف الحاضرين': 'Seated guests',
  'نسبة عدم الحضور': 'No-show rate',
  'الهالك والتالف حسب الصنف': 'Waste by item',
  'ما خرج من المخزون هالكًا أو تالفًا وتكلفته، حسب المكوّن. المعكوس من القيود غير محسوب.':
    'What left stock as waste and its cost, by ingredient. Reversed entries are not counted.',
  'الهالك والتالف حسب السبب': 'Waste by reason',
  'عدد مرات التسجيل وتكلفتها لكل سبب، لمعرفة أين يضيع الطعام.':
    'Number of entries and their cost by reason, to see where food is lost.',
  'انتهاء الصلاحية': 'Expired',
  'تلف أو فساد': 'Spoiled',
  'خطأ في التحضير': 'Preparation error',
  'مرتجع من العميل': 'Returned by a customer',
  'كسر أو انسكاب': 'Breakage or spill',
  'مرات التسجيل': 'Entries',
  'سبب آخر': 'Other reason',
  الوحدة: 'Unit',
  الكمية: 'Quantity',
  التكلفة: 'Cost',
  السبب: 'Reason',
  الصنف: 'Item',
  'أداء السائقين': 'Driver performance',
  'طلبات التوصيل لكل سائق: ما سُلّم وما رُدّ وزمن الطريق. رسوم التوصيل قبل الضريبة بسعرها الحالي.':
    'Delivery orders by driver: delivered, returned and road time. Delivery fees before tax at current prices.',
  سُلّمت: 'Delivered',
  رُدّت: 'Returned',
  'متوسط زمن التوصيل': 'Average delivery time',
  'التوصيل حسب المنطقة': 'Delivery by zone',
  'طلبات التوصيل وإيرادها ورسومها لكل منطقة.': 'Delivery orders, revenue and fees by zone.',
  السائق: 'Driver',
  المنطقة: 'Zone',
  الطلبات: 'Orders',
  'رسوم التوصيل': 'Delivery fees',
  'صافي الإيراد': 'Net revenue',
};
