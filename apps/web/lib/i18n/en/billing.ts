import type { Dictionary } from '../index';

export const billing: Dictionary = {
  'أُفرج عن المحتجز بالفعل، فلا يُلغى المستخلص.':
    'The retention was already released, so the claim cannot be cancelled.',
  'أُنشئت مسودة فاتورة. راجعها ورحّلها من المبيعات.':
    'A draft invoice was created. Review and post it from Sales.',
  'إضافة بند': 'Add line',
  'إنشاء مستخلص': 'Create claim',
  'إنشاء مسودة فاتورة': 'Create draft invoice',
  'اختر صنف خدمة غير مخزني.': 'Choose a service item that is not stocked.',
  'اختر طاولة عليها طلب': 'Choose a table with an order',
  'اختر طلبًا آخر للدمج.': 'Choose a different order to merge.',
  'اختر عميلًا للمشروع أولًا.': 'Choose a customer for the project first.',
  'البند عليه مستخلص، فلا يُحذف ولا تقل كميته عن المستخلص.':
    'This line has claims: it cannot be deleted or reduced below what was claimed.',
  البند: 'Line',
  'التراكمي الآن': 'Cumulative now',
  'الحجز غير موجود. حدّث الصفحة.': 'The reservation was not found. Refresh the page.',
  الحجوزات: 'Reservations',
  'الضريبة تُحسب على كامل قيمة المستخلص، والمحتجز والدفعة المقدمة يغيّران المتبقي فقط. راجع المعالجة الضريبية مع المحاسب.':
    'VAT is charged on the full claim value; retention and the advance only change what is left to pay. Have an accountant review the tax treatment.',
  'الطاولة محجوزة في وقت قريب من هذا.': 'The table is already booked close to this time.',
  الطاولة: 'Table',
  'الطلبان من فرعين مختلفين.': 'The two orders belong to different branches.',
  'العقد والمستخلصات': 'Contract and progress claims',
  'الفاتورة من مستخلص أو إفراج محتجز. احذف المسودة وأنشئها من المشروع.':
    'This invoice comes from a claim or a retention release. Delete the draft and create it again from the project.',
  'الكمية التراكمية أقل من المستخلص السابق.':
    'The cumulative quantity is below what was claimed before.',
  'الكمية التراكمية أكبر من كمية العقد.': 'The cumulative quantity is above the contract quantity.',
  'المبلغ أكبر من المحتجز.': 'The amount is more than what is held.',
  'المتاح: {amount}': 'Available: {amount}',
  'المحتجز القائم': 'Retention held',
  'المراحل والساعات': 'Milestones and hours',
  'المرحلة مفوترة بالفعل.': 'The milestone is already billed.',
  'المستخلص سابقًا': 'Claimed before',
  'بدون رسم خدمة': 'No service charge',
  'بند العقد غير موجود. حدّث الصفحة.': 'The contract line was not found. Refresh the page.',
  'بند العقد': 'Contract line',
  'بيانات الفاتورة': 'Invoice details',
  'حجز الطاولات بدون دفعة مقدمة.': 'Table bookings without a deposit.',
  حجز: 'Book',
  'حدّد سعر فوترة الساعة للمشروع أو للشخص أولًا.':
    'Set an hourly billing rate for the project or the person first.',
  حضر: 'Seated',
  'حفظ الأسعار': 'Save rates',
  'حفظ العقد': 'Save contract',
  'حُفظ العقد.': 'Contract saved.',
  'حُفظت الأسعار.': 'Rates saved.',
  'خصم الدفعة المقدمة أكبر من صافي المستخلص.':
    'The advance deduction is more than the claim leaves to pay.',
  'خصم من الدفعة المقدمة': 'Deduct from the advance',
  'دقائق غير مفوترة: {n}': 'Unbilled minutes: {n}',
  'دمج طاولة': 'Merge table',
  دمج: 'Merge',
  'رسم الخدمة': 'Service charge',
  'رمز ضريبة بنسبة صفر': 'Zero-rate tax code',
  'سعر الساعة': 'Hourly rate',
  'سعر فوترة الساعة': 'Hourly billing rate',
  'سعر لشخص': 'Rate for a person',
  'صنف الخدمة': 'Service item',
  'صنف رسم الخدمة (يُضاف لطلبات الصالة عند الإرسال)':
    'Service charge item (added to dine-in orders when sent)',
  'فاتورة الإفراج عن المحتجز تأخذ رمز ضريبة بنسبة صفر، لأن الضريبة حُسبت في المستخلص.':
    'A retention release takes a zero-rate tax code: the tax was charged on the claim.',
  'فاتورة الإفراج عن المحتجز لا يصدر عليها إشعار دائن.':
    'A retention release invoice cannot have a credit note.',
  'فاتورة الإفراج عن المحتجز': 'Retention release invoice',
  'فاتورة المستخلص ذات المحتجز تُلغى بإشعار دائن بكامل قيمتها فقط.':
    'A claim invoice with retention can only be credited in full.',
  'فوترة الساعات حتى تاريخ': 'Bill hours up to',
  'لا توجد حجوزات في هذا اليوم': 'No reservations on this day',
  'لا توجد دفعات مقدمة كافية غير مخصصة لهذا العميل.':
    'This customer has not enough unallocated advance money.',
  'لا يوجد ما يُفوتر.': 'There is nothing to bill.',
  'للمرحلة المختارة لا يوجد مبلغ.': 'The chosen milestone has no amount.',
  'لم يحضر': 'No-show',
  'مبلغ الإفراج': 'Amount to release',
  محتجز: 'Retention',
  محجوز: 'Booked',
  'مرتبط بأوامر شراء': 'Committed on purchase orders',
  'مستخلص {n}': 'Claim {n}',
  'من طاولة': 'From table',
  'نسبة المحتجز %': 'Retention %',
  'هذا السند يمثل محتجز ضمان، ولا يُعكس من هنا.':
    'This receipt is retention held and cannot be reversed here.',
  'هذه الساعات مفوترة. احذف مسودة الفاتورة أو أصدر إشعارًا دائنًا بكاملها أولًا.':
    'These hours are billed. Delete the draft invoice or credit it in full first.',
  '(بعد خصم خاص {percent}%)': '(after a special {percent}% discount)',
};
