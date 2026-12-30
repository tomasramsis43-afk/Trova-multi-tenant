import type { Dictionary } from '../index';

export const manufacturingReports: Dictionary = {
  'الإنتاج اليومي حسب المنتج': 'Daily production by product',
  'ما أُنتج كل يوم، وتُخصم الدفعة المعكوسة في يوم عكسها. لكن عكس آخر دفعة من أمر متعدد الدفعات يعيده قيد التنفيذ فيُحذف تالفه من يومه السابق. لا تظهر الأوامر المنتهية قبل بدء تسجيل الدفعات.':
    'What was produced each day, less a reversed run on the day of reversal. Reversing the last run of a multi-run order reopens it and removes its scrap from the earlier day. Orders finished before runs were recorded do not appear.',
  'دفعات الإنتاج': 'Production runs',
  'الدفعات المعكوسة': 'Reversed runs',
  'الكمية التالفة': 'Scrapped quantity',
  'التالف ونسبة الجودة وتحقيق الخطة': 'Scrap, quality rate and plan achievement',
  'للأوامر المنتهية: المنتج والتالف مقابل المخطط. الجودة هي السليم من السليم والتالف، والنسب من الإنهاءات دون خصم العكس. عكس آخر دفعة من أمر متعدد الدفعات يعيده قيد التنفيذ فيخرج من أيامه السابقة.':
    'Finished orders: output and scrap against the plan. Quality is good out of good plus scrapped; rates use completions without netting reversals. Reversing the last run of a multi-run order reopens it and removes it from earlier days.',
  'الأوامر المنتهية': 'Finished orders',
  'الكمية المخططة': 'Planned quantity',
  'نسبة الجودة': 'Quality rate',
  'نسبة تحقيق الخطة': 'Plan achievement',
  'حالة أوامر الإنتاج': 'Production order status',
  'الأوامر المخطط لها في الفترة بحالتها الحالية، وأيام التأخير عن التاريخ المخطط حتى الإنهاء أو حتى اليوم.':
    'Orders planned for the period with their current status, and days late against the planned date until finished or until today.',
  'أمر الإنتاج': 'Production order',
  'أوامر الإنتاج المتأخرة': 'Late production orders',
  'الأوامر المفتوحة التي مضى تاريخها المخطط، مع الكمية المتبقية منها.':
    'Open orders past their planned date, with the quantity still to be made.',
  'الكمية المتبقية': 'Remaining quantity',
  'استهلاك المواد الخام: المخطط والفعلي': 'Material consumption: planned and actual',
  'للأوامر المنتهية. المعياري هو المخطط معدّلًا على المنتج، والانحراف الفعلي ناقصه، ونسبته من الإنهاءات دون خصم العكس. عكس آخر دفعة من أمر متعدد الدفعات يعيده قيد التنفيذ فيخرج من أيامه السابقة.':
    'Finished orders. Standard is the plan adjusted to output; variance is actual less standard, and its rate uses completions without netting reversals. Reversing the last run of a multi-run order reopens it and removes it from earlier days.',
  'الكمية المعيارية': 'Standard quantity',
  'الكمية الفعلية': 'Actual quantity',
  الانحراف: 'Variance',
  'نسبة الانحراف': 'Variance rate',
  'وقت مراكز العمل: المخطط والفعلي': 'Work centre time: planned and actual',
  'خطوات الأوامر المنتهية. المخطط معدّل على الكمية المنتجة، والخطوة التي لم يُدخل وقتها يُسجل لها وقت الأمر المخطط كاملًا، والكفاءة دون خصم العكس. عكس آخر دفعة من أمر متعدد الدفعات يخرجه من أيامه السابقة.':
    'Steps of finished orders. Planned time is adjusted to output; a step with no time entered is recorded at the full planned time of the order; efficiency does not net reversals. Reversing the last run of a multi-run order removes it from earlier days.',
  'مركز العمل': 'Work centre',
  'الخطوات المنفذة': 'Steps performed',
  'الوقت المخطط': 'Planned time',
  'الوقت الفعلي': 'Actual time',
  'الفرق بالدقائق': 'Difference in minutes',
  'كفاءة الوقت': 'Time efficiency',
  'الأحمال المنتظرة على مراكز العمل': 'Work waiting at work centres',
  'الوقت المخطط لما تبقى من الأوامر المفتوحة، ومنه ما تأخر عن تاريخه. لا يُقارن بطاقة المركز لأنها غير مسجلة.':
    'Planned time for what is left of open orders, including what is past its date. Not compared with capacity, which is not recorded.',
  'الأوامر المفتوحة': 'Open orders',
  الخطوات: 'Steps',
  'الوقت المتبقي': 'Time remaining',
  'منه متأخر': 'Of which overdue',
  'أقدم تاريخ مخطط': 'Earliest planned date',
  'ما دخل المخزون من منتجات ثانوية في الفترة وقيمته من حركة المخزون، بعد خصم المعكوس في يوم عكسه.':
    'By-products that entered stock in the period and their value from stock movements, less reversals on the day they were made.',
  'تكلفة وحدة الإنتاج حسب المنتج': 'Production unit cost by product',
  'التكلفة الفعلية لما أُنتج في الفترة دون فروق التكلفة اللاحقة، وتكلفة الوحدة من الدفعات دون خصم العكس. لا تظهر الأوامر المنتهية قبل بدء تسجيل الدفعات.':
    'Actual cost of what was produced in the period without later cost corrections; unit cost comes from runs without netting reversals. Orders finished before runs were recorded do not appear.',
  'تكلفة العمالة': 'Labour cost',
  'التكاليف غير المباشرة': 'Overheads',
  'قيمة المنتجات الثانوية المخصومة': 'By-product value deducted',
  'عناصر تكلفة أوامر الإنتاج': 'Cost elements of production orders',
  'المواد الخام والعمالة والتكاليف غير المباشرة لما أنتجه كل أمر، وتكلفة الوحدة من الدفعات دون خصم العكس. لا تظهر الأوامر المنتهية قبل بدء تسجيل الدفعات.':
    'Materials, labour and overheads of what each order produced; unit cost comes from runs without netting reversals. Orders finished before runs were recorded do not appear.',
  'نتائج فحص الجودة حسب الصنف': 'Quality inspection results by item',
  'الكميات المفحوصة والمقبولة والمرفوضة من فحوص الاستلام والإنتاج في الفترة. لا يدخل فحص أُعيد تسجيله لنفس الكمية.':
    'Inspected, accepted and rejected quantities of receipt and production inspections in the period. A re-recorded inspection of the same quantity is left out.',
  'نسبة الرفض': 'Rejection rate',
  'أوامر الإنتاج المسندة إلى مورد مُصنِّع: الأجر المسجل في الأمر، وقيمة المواد الخام التي لديه للأوامر قيد التنفيذ، وما رُحّل من فواتيره قبل الضريبة.':
    'Orders given to a subcontractor: the fee on the order, materials held for orders in progress, and posted invoices before tax.',
  'قيمة المواد لدى المورد': 'Materials held by supplier',
  'المفوتر من المورد': 'Invoiced by supplier',
};
