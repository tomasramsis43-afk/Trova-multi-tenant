import type { Dictionary } from '../index';

export const pharmacyReports: Dictionary = {
  الملغى: 'Voided',
  التركيز: 'Strength',
  'مبيعات الأدوية وربحيتها': 'Medicine sales and profit',
  'كمية كل دواء وإيراده قبل الضريبة بعد المرتجعات، وتكلفته من حركة المخزون وربحه. الأدوية هي الأصناف المسجلة في قائمة الأدوية.':
    'Each medicine’s quantity and revenue before tax after returns, with its cost from stock movements and its profit. Medicines are the items in the medicines list.',
  'المبيعات حسب المادة الفعالة': 'Sales by active ingredient',
  'إيراد كل مادة فعالة قبل الضريبة بعد المرتجعات وتكلفتها وربحها ونسبتها من مبيعات الأدوية.':
    'Each active ingredient’s revenue before tax after returns, its cost, profit and share of medicine sales.',
  'عدد الأدوية': 'Medicines',
  'النسبة من المبيعات': 'Share of sales',
  'سجل صرف أدوية الوصفة الطبية': 'Prescription medicines register',
  'كل بيع أو إرجاع لدواء مصنف «بوصفة» حاليًا. اسم المريض مسجل في الصرف على التأمين فقط، ولا يُحفظ رقم الوصفة ولا الطبيب.':
    'Every sale or return of a medicine now marked prescription-only. A patient name is recorded on insurance dispensing only; no prescription number or doctor is kept.',
  'مبيعات الأدوية: التأمين والبيع المباشر': 'Medicine sales: insurance and direct',
  'إيراد الأدوية لكل يوم قبل الضريبة بعد المرتجعات: ما صُرف على التأمين، وما بيع مباشرة بأي وسيلة دفع أو بالآجل.':
    'Daily medicine revenue before tax after returns: dispensed on insurance, and sold directly by any payment method or on credit.',
  'نسبة التأمين': 'Insurance share',
  'فواتير التأمين': 'Insurance invoices',
  'مبيعات التأمين': 'Insurance sales',
  'فواتير البيع المباشر': 'Direct invoices',
  'البيع المباشر': 'Direct sales',
  'فواتير الصرف على التأمين خلال الفترة لكل شركة، شاملة الضريبة بعد المرتجعات، والمسدد والمتبقي حتى الآن حسب عمر الفاتورة.':
    'The period’s insurance dispensing invoices by insurer, with tax and after returns, with what is paid and still open to date by invoice age.',
  'قيمة الفواتير': 'Invoiced',
  'المتبقي على المرضى': 'Due from patients',
  'المسدد من الشركة': 'Paid by insurer',
  'المتبقي على الشركة': 'Due from insurer',
  'تحصيل حصة المرضى': 'Patient share collected',
  'ما حُصّل من المرضى عند الصرف على التأمين، ناقص السندات الملغاة في يوم إلغائها. لا يشمل المبالغ المردودة بسند صرف.':
    'Collected from patients at insurance dispensing, less reversed receipts on the day of reversal. Money refunded by a payment voucher is not included.',
  المحصّل: 'Collected',
  'مرتجعات الأدوية': 'Medicine returns',
  'الأدوية المرتجعة من العملاء بإشعارات دائنة مرحّلة، بقيمتها وسبب إرجاعها.':
    'Medicines returned by customers on posted credit notes, with their value and reason.',
  'رقم الإشعار': 'Credit note no.',
  'رقم الفاتورة': 'Invoice no.',
  'القيمة مع الضريبة': 'Value with tax',
  'إتلاف الأدوية المنتهية': 'Expired medicines written off',
  'ما أُخرج بتسوية مخزون من تشغيلات انتهت صلاحيتها قبل تاريخ التسوية، بتكلفته. لا يشمل العجز ولا التالف غير المنتهي.':
    'Stock removed by adjustment from batches that had expired before the adjustment date, at cost. Shortages and unexpired damage are not included.',
  'رقم التسوية': 'Adjustment no.',
};
