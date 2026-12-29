import type { Dictionary } from '../index';

export const shopReports: Dictionary = {
  'متوسط مدة القبول': 'Average time to accept',
  'متوسط المدة حتى الشحن': 'Average time to ship',
  'متوسط المدة حتى التسليم': 'Average time to deliver',
  'الطلبات والمبيعات اليومية': 'Daily orders and sales',
  'طلبات كل يوم بقيمتها شاملة الضريبة، والمبيعات من الفواتير المرحّلة قبل الضريبة بعد المرتجعات. المشتري الجديد من يطلب لأول مرة برقم جواله.':
    'Each day’s orders at their value including tax, and sales from posted invoices before tax, net of returns. A new buyer is one ordering for the first time with that mobile number.',
  'متوسط قيمة الطلب': 'Average order value',
  'متوسط القطع في الطلب': 'Average pieces per order',
  'قيمة الطلبات': 'Order value',
  'القطع المطلوبة': 'Pieces ordered',
  'مشترون جدد': 'New buyers',
  'مبيعات البضاعة': 'Goods sales',
  'رسوم التوصيل': 'Delivery fees',
  'مبيعات المنتجات وربحيتها': 'Product sales and profit',
  'مبيعات كل منتج من فواتير طلبات المتجر قبل الضريبة بعد المرتجعات، وتكلفته من حركة المخزون دون فروق التكلفة اللاحقة. لا تُحسب تكلفة المنتجات المصنّعة من قائمة مكونات عند البيع.':
    'Each product’s sales from shop order invoices before tax, net of returns, and its cost from stock movements without later cost corrections. Cost is not calculated for products made from a bill of materials at sale.',
  'مبيعات المتجر حسب القسم': 'Shop sales by category',
  'مبيعات أقسام المتجر قبل الضريبة بعد المرتجعات وتكلفتها وربحها، حسب القسم الحالي للمنتج. لا يُحسب ربح قسم فيه منتج مصنّع من قائمة مكونات.':
    'Sales of shop categories before tax, net of returns, with cost and profit, by each product’s current category. Profit is not calculated for a category holding a product made from a bill of materials.',
  'بدون قسم': 'No category',
  'عدد المنتجات': 'Products',
  'التوصيل حسب الطريقة والمدينة': 'Delivery by method and city',
  'الطلبات الواردة والملغاة والمسلّمة في الفترة، ومدة تنفيذ المسلّمة منها منذ ورود الطلب، وصافي المبيعات المفوترة قبل الضريبة شاملًا رسوم التوصيل. المدينة كما كتبها المشتري.':
    'Orders received, cancelled and delivered in the period, the time the delivered ones took since the order arrived, and net invoiced sales before tax including delivery fees. The city is as the buyer wrote it.',
  'طريقة التوصيل': 'Delivery method',
  'المبيعات والتحصيل حسب طريقة الدفع': 'Sales and collection by payment method',
  'ما ورد من طلبات وما فُوتر وما حُصّل بسندات القبض خلال الفترة، بالمبالغ شاملة الضريبة. السند المقدم يُحتسب في تاريخ الفاتورة، وما لم يُخصص على فاتورة لا يظهر. المحصّل دون الضريبة المستقطعة، ولا تُخصم منه المبالغ المردودة للعملاء.':
    'Orders received, amounts invoiced and amounts collected by receipt vouchers in the period, including tax. An advance receipt counts on the invoice date, and money not allocated to an invoice is not shown. Collections exclude withholding tax; refunds to customers are not deducted.',
  'طلبات لم تُحصّل': 'Orders not yet collected',
  'الطلبات غير الملغاة التي بقي عليها مبلغ حتى اليوم، سواء فُوترت أو لم تُفوتر بعد، بالمبالغ شاملة الضريبة.':
    'Orders not cancelled that still have an amount due today, invoiced or not yet invoiced, including tax.',
  'عمر الطلب بالأيام': 'Order age in days',
  'حالة الطلب': 'Order status',
  'صدرت له فاتورة': 'Invoiced',
  'قيمة الطلب': 'Order value (incl. tax)',
  'استخدام الكوبونات': 'Coupon usage',
  'الطلبات التي استُخدم فيها كل كوبون وخصمه كما سُجل على الطلب، وما أُلغي منها في الفترة. الخصم شامل الضريبة أو قبلها حسب طريقة تسعير المنتج.':
    'Orders that used each coupon and the discount recorded on the order, and those cancelled in the period. The discount includes tax or not, depending on how the product is priced.',
  'خصم الطلبات الملغاة': 'Discount on cancelled orders',
  'الطلبات الملغاة وأسبابها': 'Cancelled orders and reasons',
  'الطلبات التي أُلغيت في الفترة والمرحلة التي بلغتها قبل الإلغاء وقيمتها شاملة الضريبة. السبب نص اختياري يكتبه الموظف.':
    'Orders cancelled in the period, the stage each had reached, and its value including tax. The reason is optional text written by staff.',
  'تاريخ الإلغاء': 'Cancellation date',
  'أُلغي بعد': 'Cancelled after',
  'ورود الطلب': 'Order received',
  القبول: 'Acceptance',
  الشحن: 'Shipping',
  'المشترون الجدد والعائدون': 'New and returning buyers',
  'كل مشترٍ طلب أو فُوتر له في الفترة، ويُعرف برقم جواله. قيمة الطلبات شاملة الضريبة، والصافي من الفواتير المرحّلة قبل الضريبة بعد المرتجعات.':
    'Every buyer who ordered or was invoiced in the period, identified by mobile number. Order value includes tax; net is from posted invoices before tax, less returns.',
  'مشترون عائدون': 'Returning buyers',
  عائد: 'Returning',
  'تاريخ أول طلب': 'First order date',
  'منتجات نافدة أو لم تُبع': 'Out-of-stock or never-sold products',
  'المنتجات المنشورة التي لا رصيد متاحًا منها في مستودع المتجر، أو لم يرد عليها أي طلب غير ملغى منذ إضافتها. لا رصيد للخدمات ولما يُصنع عند الطلب.':
    'Published products with no available stock in the shop’s warehouse, or with no order other than cancelled ones since they were added. Services and made-to-order products carry no stock.',
  نافد: 'Out of stock',
  'لم يُبع': 'Never sold',
  'نافد ولم يُبع': 'Out of stock and never sold',
  'المتاح للبيع': 'Available to sell',
  'الكمية المطلوبة سابقًا': 'Quantity ordered before',
  'تاريخ آخر طلب': 'Last order date',
};
