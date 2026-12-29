import type { Dictionary } from '../index';

export const realEstateReports: Dictionary = {
  العقار: 'Property',
  الأقساط: 'Instalments',
  'إشغال العقارات': 'Property occupancy',
  'وحدات كل عقار اليوم: المؤجرة والمحجوزة والشاغرة والمباعة، ونسبة المؤجر من غير المباع. تشمل الوحدات غير الموقوفة.':
    'Each property’s units today: rented, reserved, vacant and sold, and the share of unsold units that is rented. Excludes suspended units.',
  'سجل الإيجارات السارية': 'Rent roll',
  'العقود السارية اليوم بقيمة دفعة الفترة الحالية وما يقابلها سنويًا شاملةً الضريبة، ومبلغ الضمان المحفوظ.':
    'Leases running today with the current period’s payment and its yearly equivalent, tax included, and the deposit held.',
  'الأشهر في الدفعة': 'Months per payment',
  'قيمة الدفعة': 'Amount per payment',
  'الإيجار السنوي': 'Yearly rent',
  'مبلغ الضمان المحفوظ': 'Deposit held',
  'الوحدات الشاغرة': 'Vacant units',
  'الوحدات غير المشغولة اليوم ومنذ متى: من اليوم التالي لآخر عقد، أو من تاريخ إضافتها إن لم تؤجر من قبل. الوحدة الملغى بيعها تظهر شاغرة بعد إشغال من تاريخ الإشعار الدائن.':
    'Units unoccupied today and since when: the day after the last lease, or the day added if never rented. A unit whose sale was cancelled shows as vacated from the credit note date.',
  'لم تؤجر من قبل': 'Never rented',
  'شغرت بعد إشغال': 'Vacated',
  'شاغرة منذ': 'Vacant since',
  'الإيجار المعتاد للدفعة': 'Usual rent per payment',
  'بداية العقد القادم': 'Next lease starts',
  'العقود المنتهية والقريبة من الانتهاء': 'Lease expiry',
  'العقود التي ينتهي آخر يوم فيها خلال الفترة، وحالتها اليوم، وما تأخر سداده عليها. «انتهت مدته ولم يُنهَ» عقد لم يُسجَّل إنهاؤه.':
    'Leases whose last day falls in the period, their state today and what is overdue on them. “Expired, not closed” is a lease whose end was never recorded.',
  'انتهت مدته ولم يُنهَ': 'Expired, not closed',
  'تم إنهاؤه': 'Closed',
  'بداية العقد التالي': 'Following lease starts',
  'الإيجار المستحق والمحصل': 'Rent due and collected',
  'أقساط الإيجار التي يقع استحقاقها في الفترة حسب الشهر والعقار، وما سُدد منها نقدًا حتى اليوم، بعد طرح الإشعارات الدائنة من المستحق، شاملةً الضريبة.':
    'Rent instalments falling due in the period by month and property, and the money paid of them to date, with credit notes taken off what is due, tax included.',
  المستحق: 'Due',
  'الأقساط المتأخرة وأعمارها': 'Overdue instalments ageing',
  'أقساط الإيجار وبيع الوحدات التي فات تاريخ استحقاقها ولم تُسدَّد، موزعة على أيام التأخير حتى اليوم.':
    'Rent and unit sale instalments past their due date and unpaid, by days late as of today.',
  'بيع وحدة': 'Unit sale',
  'أقدم استحقاق': 'Oldest due date',
  'من 1 إلى 30 يومًا': '1 to 30 days',
  'من 31 إلى 60 يومًا': '31 to 60 days',
  'من 61 إلى 90 يومًا': '61 to 90 days',
  'أكثر من 90 يومًا': 'Over 90 days',
  'إجمالي المتأخر': 'Total overdue',
  'تحصيلات العقارات': 'Real estate collections',
  'المبالغ المستلمة عن الإيجار وبيع الوحدات في كل صندوق أو بنك، ناقص الملغى في يومه. لا تشمل مبالغ الضمان ولا المردود من شاشة المبيعات.':
    'Money received for rent and unit sales in each cash box or bank, less reversals on their own day. Excludes deposits and refunds made in Sales.',
  'إيجار أملاك الشركة': 'Rent, company property',
  'إيجار لحساب الملاك': 'Rent for owners',
  'عمليات التحصيل': 'Collections',
  'مبالغ الضمان': 'Security deposits',
  'المحفوظ من ضمان كل عقد أول الفترة وآخرها، وما استُلم ورُد وخُصم مقابل التلفيات خلالها.':
    'The deposit held for each lease at the start and end of the period, and what was received, returned and deducted for damages in it.',
  'أول الفترة': 'Opening',
  المخصوم: 'Deducted',
  'المحفوظ آخر الفترة': 'Held at period end',
  'ملخص أرصدة الملاك': 'Owner balances',
  'لكل مالك: الرصيد أول الفترة، والمحصل له، وأتعاب الإدارة شاملة الضريبة، والمصروفات، والمسدد، والمستحق له آخرها.':
    'For each owner: opening balance, rent collected, management fees with tax, expenses, payments, and what is owed at the end.',
  'الإيجار المحصل': 'Rent collected',
  'خصم من الضمان': 'Kept from deposits',
  'المسدد للمالك': 'Paid to owner',
  'المستحق للمالك': 'Owed to owner',
  'إيراد أتعاب إدارة العقارات': 'Management fee income',
  'فواتير أتعاب الإدارة الصادرة للملاك وإشعاراتها المدينة والدائنة في الفترة، قبل الضريبة ومعها. لا تشمل الأتعاب التي لم تُخصم بعد.':
    'Management fee invoices to owners and their debit and credit notes in the period, before and with tax. Fees not yet charged are not included.',
  'عقود بيع الوحدات وأقساطها': 'Unit sales and instalments',
  'كل عقد بيع وموقفه اليوم: السعر شامل الضريبة، والإشعارات الدائنة، والمسدد، والمتبقي، والمتأخر، وعدد الأقساط المسددة.':
    'Every sale contract and where it stands today: price with tax, credit notes, paid, remaining, overdue and instalments settled.',
  'الأقساط المسددة': 'Instalments settled',
  'أقدم قسط غير مسدد': 'Oldest unpaid instalment',
  'مسدد بالكامل': 'Paid in full',
};
