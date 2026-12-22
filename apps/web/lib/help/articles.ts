// The in-app help center (docs/MASTER_PLAN.md part 5). Arabic, written from what the
// screens actually do. When a screen changes, change its article in the same pull request.
import { normalize, type Access } from '../nav';

export interface Article {
  id: string;
  title: string;
  summary: string;
  /** Hidden when the company does not have this module. */
  module?: string;
  /** Screens this article explains: opening help from one of them shows it first. */
  screens: string[];
  steps: string[];
  notes?: string[];
  keywords?: string[];
}

export interface Topic {
  id: string;
  title: string;
  articles: Article[];
}

export const TOPICS: readonly Topic[] = [
  {
    id: 'start',
    title: 'البداية',
    articles: [
      {
        id: 'getting-started',
        title: 'ترتيب البدء في شركة جديدة',
        summary: 'الخطوات بالترتيب من إنشاء الشركة حتى أول فاتورة.',
        screens: ['/'],
        steps: [
          'فعّل التحقق بخطوتين من «الأمان والأجهزة». هو مطلوب لمالك الشركة قبل أي شيء.',
          'راجع «بيانات الشركة» و«الفروع» من قسم الإعدادات.',
          'أنشئ دليل الحسابات وأول سنة مالية من «دليل الحسابات».',
          'أضف رموز الضريبة وحسابات ترحيل المبيعات من «إعدادات المبيعات والضرائب».',
          'أضف المستودعات ثم الأصناف.',
          'أضف العملاء والموردين، ثم سجّل أول فاتورة.',
        ],
        keywords: ['إعداد', 'ابدأ'],
      },
      {
        id: 'navigation',
        title: 'التنقل في البرنامج',
        summary: 'الشريط السفلي والبحث واختصارات لوحة المفاتيح.',
        screens: [],
        steps: [
          'اضغط على قسم في الشريط السفلي لترى شاشاته.',
          'اضغط Ctrl K وابحث باسم الشاشة لتفتحها مباشرة.',
          'زر + في الشريط ينشئ قيد يومية جديدًا، ويظهر لمن لديه الصلاحية.',
          'بدّل الشركة من اسمها في أعلى الشاشة.',
          'الجرس يعرض الإشعارات، وعلامة الاستفهام تفتح المساعدة للشاشة الحالية.',
        ],
        keywords: ['بحث', 'اختصار'],
      },
      {
        id: 'security',
        title: 'التحقق بخطوتين والأجهزة المتصلة',
        summary: 'حماية حسابك وتسجيل الخروج من أجهزة أخرى.',
        screens: ['/account/security'],
        steps: [
          'افتح «الأمان والأجهزة» واضغط «إعداد التحقق بخطوتين».',
          'امسح الرمز بتطبيق مصادقة ثم اكتب الرمز المكوّن من 6 أرقام.',
          'احفظ رموز الاسترداد في مكان آمن، فلن تُعرض مرة أخرى.',
          'من قائمة الأجهزة تقدر تسجّل الخروج من جهاز لا تعرفه أو من كل الأجهزة الأخرى.',
        ],
        keywords: ['كلمة المرور', 'mfa', 'رمز'],
      },
      {
        id: 'subscription',
        title: 'الفترة التجريبية والاشتراك',
        summary: 'ماذا يحدث عند انتهاء التجربة أو الاشتراك.',
        screens: ['/settings/subscription'],
        steps: [
          'الفترة التجريبية 14 يومًا، ويظهر تنبيه قبل انتهائها.',
          'لتفعيل الاشتراك أو تجديده افتح تذكرة دعم من نوع «الاشتراك والدفع».',
          'إذا توقف الاشتراك تظل بياناتك متاحة للعرض لمدة محدودة. تاريخ الحذف يظهر في شاشة «الاشتراك»، فانتبه له.',
        ],
        keywords: ['باقة', 'دفع', 'تجديد'],
      },
    ],
  },
  {
    id: 'company',
    title: 'الشركة والمستخدمون',
    articles: [
      {
        id: 'members',
        title: 'دعوة موظف وتحديد صلاحياته',
        summary: 'الأدوار تحدد ما يراه كل مستخدم وما يفعله.',
        screens: ['/settings/members', '/settings/roles'],
        steps: [
          'أنشئ دورًا بالصلاحيات المطلوبة من «الأدوار والصلاحيات»، أو استخدم دورًا موجودًا.',
          'من «المستخدمون والدعوات» اضغط «دعوة مستخدم» واكتب البريد واختر الدور.',
          'يصل للموظف رابط دعوة على بريده، ويظهر في القائمة بعد قبولها.',
          'تقدر تغيّر أدوار المستخدم أو توقفه من نفس الشاشة.',
        ],
        keywords: ['مستخدم', 'موظف', 'دعوة'],
      },
      {
        id: 'approvals',
        title: 'الموافقات والتفويض',
        summary: 'اعتماد المستندات قبل ترحيلها، وتفويض غيرك أثناء غيابك.',
        screens: ['/approvals', '/approvals/delegations', '/settings/approval-policies'],
        steps: [
          'من «سياسات الموافقة» حدّد نوع المستند والشرط ومراحل الاعتماد.',
          'المستند المطابق لسياسة يظهر في «صندوق الموافقات» عند المعتمد، ولا يُرحَّل قبل اعتماده.',
          'بدون سياسة يُرحَّل المستند مباشرة.',
          'قبل إجازتك فوّض زميلًا من «تفويض الموافقات» بتاريخ بداية ونهاية.',
        ],
        keywords: ['اعتماد', 'رفض', 'إجازة'],
      },
    ],
  },
  {
    id: 'accounting',
    title: 'المحاسبة',
    articles: [
      {
        id: 'chart-of-accounts',
        title: 'دليل الحسابات وأول سنة مالية',
        summary: 'ابدأ بدليل جاهز لبلد شركتك.',
        module: 'accounting',
        screens: ['/accounting/accounts', '/accounting/periods'],
        steps: [
          'افتح «دليل الحسابات»، اختر بداية أول سنة مالية واضغط «إنشاء الدليل والسنة المالية».',
          'أضف حساباتك الخاصة بزر «حساب جديد» تحت حساب تجميعي.',
          'الحساب التجميعي لا يُرحَّل عليه، وحساب الرقابة يُرحَّل عليه من المستندات فقط.',
          'من «السنوات والفترات» أقفل الفترة بعد مراجعتها، بعد ترحيل أو حذف كل مسوداتها.',
        ],
        keywords: ['شجرة', 'إقفال', 'سنة'],
      },
      {
        id: 'journal',
        title: 'قيد يومية يدوي وعكسه',
        summary: 'المسودة تُعدّل، والمرحَّل يُعكس بقيد جديد.',
        module: 'accounting',
        screens: ['/accounting/journal', '/accounting/journal/new'],
        steps: [
          'من «قيود اليومية» اضغط «قيد جديد».',
          'أضف السطور حتى يتساوى مجموع المدين مع مجموع الدائن.',
          'احفظ كمسودة، ثم «ترحيل».',
          'القيد المرحَّل لا يُعدَّل. لتصحيحه اضغط «عكس القيد».',
        ],
        notes: ['القيود الناتجة من الفواتير والسندات تُصحَّح من مستندها وليس يدويًا.'],
        keywords: ['مدين', 'دائن', 'ترحيل'],
      },
      {
        id: 'reports',
        title: 'التقارير المالية',
        summary: 'ميزان المراجعة ودفتر الأستاذ وقائمة الدخل والميزانية.',
        module: 'accounting',
        screens: ['/accounting/reports'],
        steps: [
          'افتح «التقارير المالية» واختر التقرير.',
          'حدّد الفترة أو التاريخ.',
          'التقارير تشمل القيود المرحَّلة فقط، فرحّل المسودات أولًا.',
        ],
        keywords: ['ميزان', 'أستاذ', 'دخل', 'ميزانية'],
      },
    ],
  },
  {
    id: 'sales-purchases',
    title: 'المبيعات والمشتريات',
    articles: [
      {
        id: 'sales-setup',
        title: 'رموز الضريبة وحسابات المبيعات',
        summary: 'مطلوبة قبل أول فاتورة مبيعات.',
        module: 'sales',
        screens: ['/sales/settings'],
        steps: [
          'من «إعدادات المبيعات والضرائب» اضغط «رمز جديد» وحدد الفئة والنسبة.',
          'اختر حسابات ترحيل المبيعات الثلاثة ثم «حفظ الحسابات».',
          'نسبة الرمز لا تتغير بعد حفظه: أضف رمزًا جديدًا وأوقف القديم.',
        ],
        keywords: ['ضريبة', 'vat'],
      },
      {
        id: 'sales-invoice',
        title: 'فاتورة مبيعات وتحصيلها',
        summary: 'من المسودة إلى الترحيل ثم سند القبض.',
        module: 'sales',
        screens: ['/sales/invoices', '/sales/customers', '/sales/receipts', '/sales/orders'],
        steps: [
          'أضف العميل من «العملاء».',
          'من «فواتير المبيعات» اضغط «فاتورة جديدة» وأضف الأصناف.',
          'راجع المسودة ثم «ترحيل». الترحيل يصرف المخزون ويكتب القيد.',
          'سجّل التحصيل من الفاتورة نفسها أو من «سندات القبض» ووزّعه على الفواتير المفتوحة.',
        ],
        notes: ['الفاتورة المرحَّلة لا تُعدَّل. للمرتجع أو التصحيح استخدم الإشعار الدائن.'],
        keywords: ['قبض', 'تحصيل', 'عميل'],
      },
      {
        id: 'credit-note',
        title: 'مرتجع مبيعات (إشعار دائن)',
        summary: 'إرجاع كل الفاتورة أو جزء منها.',
        module: 'sales',
        screens: ['/sales/credit-notes'],
        steps: [
          'افتح الفاتورة المرحَّلة واضغط «إشعار دائن».',
          'حدد الكميات المرتجعة واحفظ، ثم رحّل الإشعار.',
        ],
        keywords: ['مرتجع', 'إرجاع'],
      },
      {
        id: 'purchase-invoice',
        title: 'فاتورة شراء وسداد المورد',
        summary: 'استلام المخزون وإثبات المستحق للمورد.',
        module: 'purchases',
        screens: [
          '/purchases/invoices',
          '/purchases/suppliers',
          '/purchases/payments',
          '/purchases/returns',
        ],
        steps: [
          'أضف المورد من «الموردون».',
          'من «فواتير الشراء» اضبط «إعدادات المشتريات» أول مرة، ثم «فاتورة جديدة» برقم فاتورة المورد.',
          'رحّل الفاتورة: يدخل المخزون ويُكتب القيد وتظهر المديونية.',
          'سجّل السداد من «سندات الصرف».',
          'للإرجاع افتح الفاتورة واضغط «إرجاع أصناف»، حدد الكميات واحفظ، ثم رحّل المرتجع.',
        ],
        keywords: ['صرف', 'مورد', 'مرتجع'],
      },
    ],
  },
  {
    id: 'inventory',
    title: 'المخزون',
    articles: [
      {
        id: 'items',
        title: 'الأصناف والمستودعات والرصيد الافتتاحي',
        summary: 'تعريف الأصناف وإدخال كميات البداية.',
        module: 'inventory',
        screens: [
          '/inventory/items',
          '/inventory/warehouses',
          '/inventory/stock',
          '/inventory/adjustments',
          '/inventory/transfers',
        ],
        steps: [
          'أضف المستودعات من «المستودعات».',
          'من «الأصناف» اضغط «صنف جديد». حدد سعر البيع وضريبة البيع لو ستبيعه من الكاشير.',
          'من «تسويات المخزون» أنشئ مستندًا من نوع رصيد افتتاحي بالكمية وتكلفة الوحدة ثم رحّله.',
          'تابع الأرصدة من «أرصدة المخزون والتقارير»، وانقل الكميات من «تحويل بين المستودعات».',
        ],
        keywords: ['صنف', 'باركود', 'تسوية', 'تحويل'],
      },
      {
        id: 'stock-count',
        title: 'الجرد الفعلي',
        summary: 'مقارنة الموجود بالدفتري وتسوية الفرق.',
        module: 'inventory',
        screens: ['/inventory/counts'],
        steps: [
          'من «الجرد الفعلي» اضغط «جرد جديد» واختر المستودع.',
          'أدخل الكمية المعدودة لكل سطر (صفر لما لم تجده) واضغط «حفظ العدّ».',
          'اضغط «إنهاء الجرد». إن وُجدت فروق تُنشأ مسودة تسوية بها.',
          'راجع التسوية ثم رحّلها.',
        ],
        keywords: ['عد', 'فروق'],
      },
    ],
  },
  {
    id: 'other',
    title: 'نقطة البيع والأصول',
    articles: [
      {
        id: 'pos',
        title: 'تشغيل الكاشير',
        summary: 'تسجيل الجهاز وفتح الوردية والبيع حتى بدون إنترنت.',
        module: 'pos',
        screens: ['/pos', '/pos-admin'],
        steps: [
          'جهّز مستودعًا، وحساب صندوق، وعميلًا نقديًا بدون حد ائتمان، وأصنافًا لها سعر بيع ورمز ضريبة.',
          'افتح «الكاشير» على الجهاز وسجّله برمز واسم ورمز PIN.',
          'افتح الوردية برصيد الصندوق، ثم ابحث بالاسم أو الباركود وحصّل نقدًا.',
          'بدون إنترنت تُحفظ المبيعات على الجهاز وتُرسل عند عودة الاتصال.',
          'أغلق الوردية بعد عدّ النقد. المبيعات المرفوضة تظهر في «إدارة نقاط البيع».',
        ],
        notes: [
          'تسجيل الجهاز وفتح الوردية وإغلاقها تحتاج اتصالًا بالإنترنت، وكذلك إرسال كل المبيعات قبل الإغلاق.',
          'البيع بدون إنترنت يقف عند نفاد أرقام الفواتير المحجوزة حتى يعود الاتصال.',
          'البيع من الكاشير نقدي فقط حاليًا، ولا يشمل الأصناف المتتبعة بتشغيلة أو رقم تسلسلي.',
        ],
        keywords: ['وردية', 'pin', 'فاتورة مبسطة'],
      },
      {
        id: 'fixed-assets',
        title: 'الأصول الثابتة والإهلاك',
        summary: 'تسجيل الأصل وتشغيل إهلاك الشهر.',
        module: 'fixed_assets',
        screens: ['/assets', '/assets/categories', '/assets/depreciation'],
        steps: [
          'أنشئ فئة من «فئات الأصول» بحساباتها وطريقة الإهلاك.',
          'سجّل الأصل من «سجل الأصول الثابتة».',
          'كل شهر شغّل الإهلاك من «الإهلاك»، بترتيب الأشهر.',
        ],
        keywords: ['إهلاك', 'استبعاد'],
      },
    ],
  },
];

/** The topics this company can use: articles of switched-off modules are left out. */
export function topicsFor(access: Access, query = ''): Topic[] {
  const words = normalize(query).split(' ').filter(Boolean);
  return TOPICS.map((t) => ({
    ...t,
    articles: t.articles.filter((a) => {
      if (a.module && !access.modules.includes(a.module)) return false;
      const hay = normalize([a.title, a.summary, ...a.steps, ...(a.keywords ?? [])].join(' '));
      return words.every((w) => hay.includes(w));
    }),
  })).filter((t) => t.articles.length > 0);
}

/** Articles about the screen at `path`, taking the most specific screen that has any. */
export function articlesForScreen(access: Access, path: string): Article[] {
  const all = topicsFor(access).flatMap((t) => t.articles);
  let best = 0;
  let hits: Article[] = [];
  for (const a of all) {
    const len = Math.max(
      0,
      ...a.screens
        .filter((s) => (s === '/' ? path === '/' : path === s || path.startsWith(`${s}/`)))
        .map((s) => s.length),
    );
    if (len > best) [best, hits] = [len, [a]];
    else if (len === best && len > 0) hits.push(a);
  }
  return hits;
}
