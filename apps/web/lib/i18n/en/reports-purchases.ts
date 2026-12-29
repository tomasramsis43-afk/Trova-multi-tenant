import type { Dictionary } from '../index';

export const purchasesReports: Dictionary = {
  'المشتريات الشهرية': 'Purchases by month',
  'فواتير كل شهر ومشترياتها قبل الضريبة، ناقص مرتجعات المشتريات في تاريخها، ثم الضريبة والإجمالي. لا تشمل فواتير الإفراج عن المحتجز.':
    "Each month's invoices and purchases before tax, less purchase returns on their date, then tax and the total. Retention releases are not included.",
  'المشتريات قبل الضريبة': 'Purchases before tax',
  'صافي المشتريات': 'Net purchases',
  'حصص الموردين وتركّز المشتريات': 'Supplier share and concentration',
  'صافي المشتريات من كل مورد قبل الضريبة، وحصته من الإجمالي، والحصة التراكمية من الأكبر إلى الأصغر.':
    'Net purchases from each supplier before tax, their share of the total, and the running share from the largest down.',
  الحصة: 'Share',
  'الحصة التراكمية': 'Cumulative share',
  'عدد الموردين': 'Number of suppliers',
  'حصة أكبر مورد': "Largest supplier's share",
  'حصة أكبر خمسة موردين': "Top five suppliers' share",
  'أوامر الشراء المفتوحة': 'Open purchase orders',
  'الأصناف المخزنية التي لم تُستلم بعد من أوامر الشراء المؤكدة وقيمتها قبل الضريبة. لا تشمل بنود الخدمات.':
    'Stocked items of confirmed purchase orders not yet received, with their value before tax. Service lines are not included.',
  'رقم الأمر': 'Order number',
  'تاريخ التوريد المتوقع': 'Expected delivery date',
  'الكمية المستلمة': 'Received quantity',
  'التوريدات المتأخرة': 'Late deliveries',
  'أوامر الشراء المحدد توريدها في الفترة التي اكتمل استلامها بعد الموعد، أو فات موعدها ولم يكتمل. تقيس الأصناف المخزنية، ونسبة الالتزام على الأوامر التي حان الحكم عليها.':
    'Purchase orders due in the period that were completed after their date, or are past it and incomplete. Stocked items only; the on-time rate is over orders that can already be judged.',
  'آخر استلام': 'Last receipt',
  'اكتمل متأخرًا': 'Completed late',
  'بانتظار التوريد': 'Awaiting delivery',
  'أُغلق قبل اكتماله': 'Closed incomplete',
  'الأوامر المقيَّمة': 'Orders judged',
  'الأوامر المتأخرة': 'Late orders',
  'نسبة الالتزام بالموعد': 'On-time rate',
  'بضاعة مستلمة لم تُفوتر': 'Goods received not invoiced',
  'سندات الاستلام المرحّلة التي لم تكتمل فوترتها وقيمة المتبقي منها قبل الضريبة، كما يحمله حساب البضاعة المستلمة غير المفوترة.':
    'Posted goods receipts not fully invoiced and the value left before tax, as held on the goods received not invoiced account.',
  'رقم سند الاستلام': 'Goods receipt number',
  'قيمة الاستلام': 'Receipt value',
  'طلبات الشراء ومدة اعتمادها': 'Purchase requests and approval time',
  'طلبات الشراء المؤرخة في الفترة حسب حالتها اليوم دون المسودات، والمدة من إنشاء الطلب إلى اعتماده أو رفضه.':
    'Purchase requests dated in the period by their state today, drafts aside, and the time from creating a request to approving or rejecting it.',
  'صدر به أمر شراء': 'Issued as purchase order',
  'عدد الطلبات': 'Number of requests',
  'ما تم البت فيه': 'Decided',
  'متوسط مدة البت': 'Average decision time',
  'أطول مدة': 'Longest time',
  'المدفوعات للموردين حسب اليوم والحساب': 'Supplier payments by day and account',
  'المبالغ المدفوعة للموردين من كل صندوق أو بنك، ناقص السندات الملغاة وما رده المورد كلٌّ في يومه. الضريبة المستقطعة تظهر منفصلة وليست نقدًا. الشيكات تُحتسب يوم سند الصرف على حساب «شيكات تحت الدفع» ولو لم تُصرف بعد.':
    'Money paid to suppliers from each cash box or bank, less voided payments and supplier refunds, each on its own day. Withholding tax is shown apart and is not cash. Cheques count on the payment\u2019s day on the cheques payable account, even if not yet paid.',
  'صافي المدفوعات': 'Net payments',
  'الدفعات المقدمة غير المخصصة للموردين': 'Unallocated supplier advances',
  'سندات صرف بعملة المنشأة بقي منها مبلغ لم يُخصص لفاتورة ولم يرده المورد. لا تشمل الأرصدة الناشئة عن المرتجعات.':
    "Payments in the company's currency with money not yet allocated to an invoice or refunded by the supplier. Balances from returns are not included.",
  'لم يُصرف بعد': 'Not cashed yet',
  'مرتجعات المشتريات حسب المورد والسبب': 'Purchase returns by supplier and reason',
  'مرتجعات المشتريات المرحّلة قبل الضريبة لكل مورد وسبب وصنف، وتشمل تخفيضات السعر دون إرجاع بضاعة.':
    'Posted purchase returns before tax for each supplier, reason and item, including price reductions with no goods returned.',
};
