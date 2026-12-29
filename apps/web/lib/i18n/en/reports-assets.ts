import type { Dictionary } from '../index';

export const assetsReports: Dictionary = {
  'فئة الأصل': 'Asset category',
  'لم يحن استحقاقه': 'Not yet due',
  'يستحق اليوم': 'Due today',
  'مستحق ولم يُسوَّ': 'Due and not settled',
  مسوّى: 'Settled',
  'مرتد أو ملغى': 'Bounced or cancelled',
  'تاريخ السند': 'Voucher date',
  'تاريخ التسوية': 'Settlement date',
  'المبلغ القائم': 'Outstanding amount',
  'إجمالي الشيكات عدا المرتدة والملغاة': 'Total cheques excluding bounced and cancelled',
  'المسوّى منها': 'Of which settled',
  'سجل الأصول الثابتة وقيمتها الدفترية': 'Fixed asset register and book values',
  'الأصول القائمة في نهاية الفترة بتكلفتها ومجمع إهلاكها وقيمتها الدفترية. الأصول المستبعدة في تقرير الإضافات والاستبعادات. ويُترك المجمع والقيمة الدفترية فارغين لأصل له إهلاك سابق إذا انتهت الفترة قبل بدء إهلاكه في البرنامج، فلا يدخلان في إجماليهما.':
    'Assets held at the end of the period with cost, accumulated depreciation and book value. Disposed assets are in the additions and disposals report. Accumulated depreciation and book value are blank, and left out of their totals, for an asset with earlier depreciation when the period ends before its depreciation starts in the program.',
  'مجمع الإهلاك أول الفترة': 'Opening accumulated depreciation',
  'إهلاك الفترة': 'Depreciation for the period',
  'إهلاك الفترة حسب الفئة': 'Depreciation by category',
  'الإهلاك المرحّل للأشهر المنتهية خلال الفترة، دون الدورات المعكوسة.':
    'Posted depreciation for the months ending in the period, excluding reversed runs.',
  'عدد الأصول': 'Number of assets',
  'عدد الأشهر': 'Number of months',
  'إضافات الأصول واستبعاداتها': 'Asset additions and disposals',
  'ما أُضيف إلى السجل وما استُبعد منه خلال الفترة، والربح أو الخسارة من الاستبعاد (الخسارة بالسالب) قبل الضريبة. الأصل القائم يظهر بتاريخ تسجيله في البرنامج.':
    'What was added to and removed from the register in the period, with the gain or loss on disposal (a loss is negative) before tax. An existing asset is shown on the day it was registered in the program.',
  'تسجيل أصل قائم': 'Existing asset registered',
  'تكلفة الإضافات': 'Cost of additions',
  'تكلفة المستبعد': 'Cost of disposals',
  'مجمع إهلاك المستبعد': 'Accumulated depreciation of disposals',
  'متحصلات الاستبعاد': 'Disposal proceeds',
  'ربح أو خسارة الاستبعاد': 'Gain or loss on disposal',
  'الأصول المهلكة دفتريًا': 'Fully depreciated assets',
  'أصول ما زالت في الخدمة ولم يبق من قيمتها ما يُهلك غير القيمة المتبقية.':
    'Assets still in service with nothing left to depreciate beyond the residual value.',
  'استحقاقات شيكات العملاء': 'Customer cheques falling due',
  'الشيكات المستلمة التي يحل استحقاقها خلال الفترة وحالتها اليوم.':
    'Cheques received that fall due in the period, with their status today.',
  'سند القبض': 'Receipt voucher',
  'استحقاقات الشيكات الصادرة للموردين': 'Supplier cheques falling due',
  'شيكات الشركة التي يحل استحقاقها خلال الفترة وحالتها اليوم، لتدبير السيولة.':
    "The company's cheques that fall due in the period, with their status today, for planning cash.",
  'سند الصرف': 'Payment voucher',
  'شيكات العملاء المرتدة والملغاة': 'Bounced and cancelled customer cheques',
  'شيكات العملاء التي عُكس سندها خلال الفترة، لارتدادها أو لإلغاء السند، مع السبب.':
    'Customer cheques whose voucher was reversed in the period, because they bounced or the voucher was cancelled, with the reason.',
  'تاريخ الارتداد أو الإلغاء': 'Bounce or cancellation date',
};
