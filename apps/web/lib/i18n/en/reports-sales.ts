import type { Dictionary } from '../index';

export const salesReports: Dictionary = {
  'المبيعات اليومية': 'Sales by day',
  'فواتير كل يوم ومبيعاتها قبل الضريبة، ناقص الإشعارات الدائنة في يومها، ثم الضريبة والإجمالي. تصحيح الفاتورة يُخصم من المبيعات لا من المرتجعات، ولا تُعد الفاتورة البديلة فاتورة إضافية. لا تشمل فواتير الإفراج عن محتجزات المشروعات.':
    "Each day's invoices and sales before tax, less credit notes on their own day, then tax and the total. An invoice correction comes off sales, not into returns, and its replacement is not another invoice. Releases of project retention are not included.",
  'الصافي شامل الضريبة': 'Net including tax',
  'أداء مندوبي المبيعات': 'Salesperson performance',
  'مبيعات كل مندوب ومرتجعاتها قبل الضريبة، وما حُصّل من فواتيره نقدًا أو بشيك حسب تاريخ سند القبض دون الضريبة المستقطعة. الدفعة المقدمة المخصصة لاحقًا تُحتسب بتاريخ سندها. تصحيح الفاتورة يُخصم من المبيعات لا من المرتجعات، ويلغي تخصيص المقبوض عليها إلى أن تُرحَّل البديلة، فقد يتغير تحصيل فترات سابقة.':
    "Each salesperson's sales and returns before tax, and what was collected on their invoices in cash or by cheque, by receipt date and without withholding tax. An advance allocated later counts on the receipt's date. An invoice correction comes off sales, not into returns, and releases what was collected on the invoice until the replacement is posted, so collections of past periods may change.",
  'نسبة المرتجعات': 'Return rate',
  'عروض الأسعار ونسبة التحويل': 'Quotations and conversion rate',
  'العروض المؤكدة المؤرخة في الفترة وحالتها اليوم: المقبول منها ما تحول إلى أمر بيع، والقريب من الانتهاء ما بقي له سبعة أيام أو أقل. القيم قبل الضريبة.':
    'Confirmed quotations dated in the period and their state today: accepted means converted to a sales order, expiring means seven days or fewer left. Values are before tax.',
  'القيمة قبل الضريبة': 'Value before tax',
  'بانتظار الرد': 'Awaiting reply',
  'قارب على الانتهاء': 'Expiring soon',
  'العروض الصادرة': 'Quotations issued',
  'العروض المقبولة': 'Quotations accepted',
  'نسبة التحويل': 'Conversion rate',
  'قيمة العروض المقبولة': 'Value of accepted quotations',
  'أوامر البيع المفتوحة': 'Open sales orders',
  'الكميات التي لم تُفوتر بعد من أوامر البيع المؤكدة وقيمتها قبل الضريبة. الفواتير المسودة تُحتسب مفوترة، وتسليم البضاعة يتم بترحيل الفاتورة.':
    'Quantities of confirmed sales orders not yet invoiced, with their value before tax. Draft invoices count as invoiced; goods are delivered when an invoice is posted.',
  'الكمية المفوترة': 'Invoiced quantity',
  'قيمة المتبقي': 'Value remaining',
  'المقبوضات حسب اليوم والحساب': 'Receipts by day and account',
  'المبالغ المقبوضة من العملاء في كل صندوق أو بنك، ناقص السندات الملغاة والمبالغ المردودة كلٌّ في يومه. الضريبة المستقطعة تظهر منفصلة وليست نقدًا. الشيكات تُحتسب يوم سند القبض على حساب «شيكات تحت التحصيل» ولو لم تُحصَّل بعد.':
    'Money taken from customers into each cash box or bank, less voided receipts and refunds, each on its own day. Withholding tax is shown apart and is not cash. Cheques count on the receipt\u2019s day on the cheques under collection account, even if not yet collected.',
  'الضريبة المستقطعة': 'Withholding tax',
  'صافي المقبوضات': 'Net receipts',
  'الدفعات المقدمة غير المخصصة من العملاء': 'Unallocated customer advances',
  'سندات قبض بعملة المنشأة بقي منها مبلغ لم يُخصص لفاتورة ولم يُرد، وتشمل مبالغ الضمان والحجوزات. لا تشمل الأرصدة الناشئة عن الإشعارات الدائنة.':
    "Receipts in the company's currency with money not yet allocated to an invoice or refunded, including deposits and booking payments. Balances from credit notes are not included.",
  'رقم السند': 'Voucher number',
  'مبلغ السند': 'Voucher amount',
  'غير المخصص': 'Unallocated',
  الشيك: 'Cheque',
  'لم يُحصّل بعد': 'Not collected yet',
  'مرتجعات المبيعات حسب السبب والصنف': 'Sales returns by reason and item',
  'ما أُثبت في الإشعارات الدائنة المرحّلة قبل الضريبة، حسب السبب كما كُتب والصنف، ولا تشمل إشعارات تصحيح الفواتير.':
    'Posted credit notes before tax, by the reason as written and by item, invoice correction notes not included.',
  'خصومات بنود الفواتير قبل الضريبة لكل صنف، ناقص نصيب المرتجع منها. تشمل خصم العروض لأن الفاتورة لا تميّزه عن الخصم اليدوي.':
    'Discounts on invoice lines before tax per item, less the share of returned goods. Offer discounts are included, as an invoice does not tell them from manual ones.',
  'المبيعات قبل الخصم': 'Sales before discount',
  'العملاء المنقطعون عن الشراء': 'Lapsed customers',
  'العملاء النشطون الذين اشتروا قبل الفترة ولم يشتروا خلالها، مع مشترياتهم في الاثني عشر شهرًا السابقة لها. عند تقييد الفرع تُحتسب مشترياتهم منه فقط.':
    'Active customers who bought before the period and not during it, with their purchases in the twelve months before it. For one branch, only purchases from that branch count.',
  'أيام منذ آخر شراء': 'Days since last purchase',
  'العملاء المتجاوزون للحد الائتماني': 'Customers over their credit limit',
  'العملاء الذين يزيد رصيدهم في حساب العملاء بجميع الفروع على حدهم الائتماني، وهو الرصيد الذي تُراجع عليه الفاتورة الجديدة.':
    'Customers whose balance on the receivables account, all branches together, is above their credit limit: the balance a new invoice is checked against.',
  'الرصيد المستحق': 'Balance due',
  'مبلغ التجاوز': 'Amount over limit',
  'نسبة استخدام الحد': 'Limit used',
};
