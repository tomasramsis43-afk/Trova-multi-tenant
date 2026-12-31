import { tr } from './i18n';
import { journeyOf, type JourneyTab } from './journey';
import { namesFor, suits } from './sector-screens';
// Every screen the app has, and who may see it. The top bar, its section panels, the
// sections page and the command bar are all built from this list. The server still checks every call:
// hiding a screen here is for clarity, not for security (docs/AUTHORIZATION.md).

export interface Access {
  companyId: string;
  company: {
    legalName: string;
    tradeName: string | null;
    countryCode: string;
    baseCurrency: string;
    /** The line of business. Missing on a server that does not send it yet. */
    sector?: string | null;
  };
  isOwner: boolean;
  support?: boolean;
  mfaSetupRequired: boolean;
  /** When two-step verification becomes compulsory. Missing on an older server. */
  mfaDueAt?: string | null;
  permissions: string[];
  /** Held for branches only. Missing on a server that has not been redeployed yet. */
  branchOnly?: string[];
  modules: string[];
  subscription: { status: string; writable: boolean; trialEndsAt: string | null };
  /** Null outside Saudi Arabia and Egypt. Missing: the server is older than e-invoicing. */
  eInvoicing?: 'on' | 'test' | 'off' | null;
}

export type GroupId =
  | 'home'
  | 'pos'
  | 'restaurant'
  | 'sales'
  | 'web'
  | 'purchases'
  | 'inventory'
  | 'manufacturing'
  | 'maintenance'
  | 'clinic'
  | 'distribution'
  | 'pharmacy'
  | 'realestate'
  | 'hotel'
  | 'fleet'
  | 'school'
  | 'assets'
  | 'projects'
  | 'people'
  | 'reports'
  | 'accounting'
  | 'approvals'
  | 'settings'
  | 'account';

export interface Screen {
  id: string;
  title: string;
  href: string;
  group: GroupId;
  /** Shown when the user has any of these permissions. None: everyone in the company. */
  anyOf?: string[];
  /**
   * Not shown to someone who holds this permission for some branches only. A list: shown to who
   * holds any of them for the whole company.
   */
  wholeCompany?: string | string[];
  /** The company must have this module switched on. */
  module?: string;
  /** A second module it cannot work without. */
  alsoModule?: string;
  /** Only where e-invoicing with the tax authority exists (Saudi Arabia, Egypt). */
  eInvoicing?: boolean;
  /** Only for a company whose line of business has its own short road (lib/journey). */
  journey?: boolean;
  /** Extra words people may type in Ctrl K. */
  keywords?: string[];
  /** A "create" shortcut rather than a list. */
  create?: boolean;
}

/** Anyone who works in the clinic, as the server's CLINIC_STAFF. */
const CLINIC_STAFF = [
  'clinic.patients.manage',
  'clinic.appointments.manage',
  'clinic.records.write',
  'clinic.nursing.write',
  'clinic.billing.collect',
  'clinic.billing.adjust',
  'clinic.inpatient.manage',
  'clinic.emergency.manage',
  'clinic.lab.manage',
  'clinic.lab.verify',
  'clinic.setup.manage',
  'clinic.payouts.manage',
  'clinic.equipment.manage',
  'clinic.quality.manage',
  'clinic.blood.manage',
  'clinic.sterilization.manage',
];

export const SCREENS: readonly Screen[] = [
  {
    id: 'home',
    title: 'اليوم',
    href: '/',
    group: 'home',
    keywords: ['الرئيسية', 'لوحة التحكم', 'dashboard'],
  },
  {
    id: 'sections',
    title: 'كل الأقسام',
    href: '/sections',
    group: 'home',
    keywords: ['الأقسام', 'تثبيت', 'sections'],
  },
  {
    id: 'notifications',
    title: 'الإشعارات',
    href: '/notifications',
    group: 'home',
    keywords: ['تنبيهات', 'notifications'],
  },
  {
    id: 'help',
    title: 'مركز المساعدة',
    href: '/help',
    group: 'home',
    keywords: ['مساعدة', 'شرح', 'جولة', 'help'],
  },
  {
    id: 'support',
    title: 'تذاكر الدعم',
    href: '/help/tickets',
    group: 'home',
    keywords: ['دعم', 'تذكرة', 'مشكلة', 'support'],
  },
  {
    id: 'cashier',
    title: 'الكاشير',
    href: '/pos',
    group: 'pos',
    anyOf: ['pos.sales.create'],
    // The till syncs for the whole company; a branch role cannot open it.
    wholeCompany: 'pos.sales.create',
    module: 'pos',
    keywords: ['نقطة البيع', 'بيع', 'pos'],
  },
  {
    id: 'pos-admin',
    title: 'إدارة نقاط البيع',
    href: '/pos-admin',
    group: 'pos',
    anyOf: ['pos.devices.manage', 'pos.sales.view'],
    module: 'pos',
    keywords: ['أجهزة', 'مبيعات مرفوضة', 'إيقاف جهاز', 'devices'],
  },
  {
    id: 'restaurant',
    title: 'الطاولات والطلبات',
    href: '/restaurant',
    group: 'restaurant',
    anyOf: ['restaurant.orders.view'],
    module: 'restaurant',
    keywords: ['مطعم', 'طاولة', 'سفري', 'توصيل', 'restaurant'],
  },
  {
    id: 'restaurant-orders',
    title: 'سجل الطلبات',
    href: '/restaurant/orders',
    group: 'restaurant',
    anyOf: ['restaurant.orders.view'],
    module: 'restaurant',
    keywords: ['طلبات', 'orders'],
  },
  {
    id: 'restaurant-gift-cards',
    title: 'بطاقات الهدايا والأرصدة',
    href: '/restaurant/gift-cards',
    group: 'restaurant',
    anyOf: ['restaurant.giftcards.manage'],
    module: 'restaurant',
    keywords: ['هدية', 'رصيد', 'قسيمة', 'gift card'],
  },
  {
    id: 'restaurant-delivery',
    title: 'متابعة التوصيل',
    href: '/restaurant/delivery',
    group: 'restaurant',
    anyOf: ['restaurant.orders.view'],
    module: 'restaurant',
    keywords: ['سائق', 'مندوب توصيل', 'delivery'],
  },
  {
    id: 'restaurant-reservations',
    title: 'الحجوزات',
    href: '/restaurant/reservations',
    group: 'restaurant',
    anyOf: ['restaurant.orders.view'],
    module: 'restaurant',
    keywords: ['حجز', 'reservations'],
  },
  {
    id: 'kitchen',
    title: 'شاشة المطبخ',
    href: '/kitchen',
    group: 'restaurant',
    anyOf: ['restaurant.kitchen.manage'],
    module: 'restaurant',
    keywords: ['مطبخ', 'kitchen'],
  },
  {
    id: 'restaurant-menu',
    title: 'قائمة الطعام',
    href: '/restaurant/menu',
    group: 'restaurant',
    anyOf: ['restaurant.settings.manage', 'restaurant.orders.manage'],
    module: 'restaurant',
    keywords: ['منيو', 'خيارات', 'خلص', 'menu'],
  },
  {
    id: 'restaurant-waste',
    title: 'الهالك والتالف',
    href: '/restaurant/waste',
    group: 'restaurant',
    anyOf: ['restaurant.waste.manage', 'restaurant.reports.view'],
    module: 'restaurant',
    keywords: ['هدر', 'تالف', 'فاقد', 'waste'],
  },
  {
    id: 'restaurant-setup',
    title: 'الطاولات والمحطات',
    href: '/restaurant/setup',
    group: 'restaurant',
    anyOf: ['restaurant.settings.manage'],
    module: 'restaurant',
    keywords: ['منطقة', 'محطة', 'إعدادات المطعم'],
  },
  {
    id: 'crm',
    title: 'العملاء المحتملون',
    href: '/crm',
    group: 'sales',
    anyOf: ['crm.leads.view'],
    module: 'crm',
    keywords: ['فرصة', 'فرص البيع', 'crm', 'leads'],
  },
  {
    id: 'crm-activities',
    title: 'المتابعات',
    href: '/crm/activities',
    group: 'sales',
    anyOf: ['crm.leads.view'],
    module: 'crm',
    keywords: ['متابعة', 'اتصال', 'موعد', 'follow up'],
  },
  {
    id: 'crm-report',
    title: 'نسبة الفوز بالفرص',
    href: '/crm/report',
    group: 'sales',
    anyOf: ['crm.leads.view'],
    module: 'crm',
    keywords: ['تقرير', 'رابحة', 'خاسرة', 'win rate'],
  },
  {
    id: 'crm-stages',
    title: 'مراحل البيع',
    href: '/crm/stages',
    group: 'sales',
    anyOf: ['crm.settings.manage'],
    module: 'crm',
    keywords: ['مرحلة', 'pipeline', 'stages'],
  },
  {
    id: 'marketing',
    title: 'الحملات التسويقية',
    href: '/marketing',
    group: 'sales',
    anyOf: ['marketing.campaigns.view'],
    module: 'marketing',
    keywords: ['تسويق', 'حملة', 'رسائل', 'واتساب', 'marketing'],
  },
  {
    id: 'marketing-optouts',
    title: 'قائمة إلغاء الاشتراك',
    href: '/marketing/optouts',
    group: 'sales',
    anyOf: ['marketing.campaigns.manage'],
    module: 'marketing',
    keywords: ['من أوقف الرسائل', 'إلغاء الاشتراك', 'إيقاف الرسائل', 'unsubscribe'],
  },
  {
    id: 'sales-invoices',
    title: 'فواتير المبيعات',
    href: '/sales/invoices',
    group: 'sales',
    anyOf: ['sales.invoices.view'],
    module: 'sales',
    keywords: ['فاتورة', 'invoice'],
  },
  {
    id: 'customers',
    title: 'العملاء',
    href: '/sales/customers',
    group: 'sales',
    anyOf: ['sales.customers.view'],
    module: 'sales',
    keywords: ['عميل', 'customers'],
  },
  {
    id: 'price-lists',
    title: 'قوائم الأسعار',
    href: '/sales/price-lists',
    group: 'sales',
    anyOf: ['sales.settings.manage'],
    module: 'sales',
    keywords: ['سعر', 'جملة', 'price list'],
  },
  {
    id: 'installment-sales',
    title: 'البيع بالتقسيط',
    href: '/sales/installments',
    group: 'sales',
    anyOf: ['sales.invoices.view'],
    module: 'sales',
    keywords: ['قسط', 'أقساط', 'تقسيط', 'installment'],
  },
  {
    id: 'sales-offers',
    title: 'العروض',
    href: '/sales/offers',
    group: 'sales',
    anyOf: ['sales.settings.manage'],
    module: 'sales',
    keywords: ['عرض', 'خصم', 'بونص', 'offers'],
  },
  {
    id: 'sales-commissions',
    title: 'عمولات المبيعات',
    href: '/sales/commissions',
    group: 'sales',
    anyOf: ['sales.settings.manage', 'accounting.journal.post'],
    module: 'sales',
    keywords: ['عمولات البائعين', 'عمولة', 'هدف', 'commission'],
  },
  {
    id: 'sales-orders',
    title: 'عروض الأسعار وأوامر البيع',
    href: '/sales/orders',
    group: 'sales',
    anyOf: ['sales.invoices.view'],
    module: 'sales',
    keywords: ['عرض سعر', 'أمر بيع', 'quotation'],
  },
  {
    id: 'credit-notes',
    title: 'الإشعارات الدائنة',
    href: '/sales/credit-notes',
    group: 'sales',
    anyOf: ['sales.invoices.view'],
    module: 'sales',
    keywords: ['مرتجع', 'credit note'],
  },
  {
    id: 'receipts',
    title: 'سندات القبض',
    href: '/sales/receipts',
    group: 'sales',
    anyOf: ['sales.receipts.view'],
    module: 'sales',
    keywords: ['تحصيل', 'receipt'],
  },
  {
    id: 'cheques',
    title: 'الشيكات ورد الأرصدة',
    href: '/accounting/cheques',
    group: 'accounting',
    anyOf: ['sales.receipts.view', 'purchases.payments.view'],
    keywords: ['شيك', 'رد', 'cheque', 'refund'],
  },
  {
    id: 'withholding',
    title: 'ضريبة الخصم والاستقطاع',
    href: '/accounting/withholding',
    group: 'accounting',
    anyOf: ['accounting.accounts.view'],
    module: 'accounting',
    keywords: ['استقطاع', 'خصم', 'withholding'],
  },
  {
    id: 'sales-settings',
    title: 'إعدادات المبيعات والضرائب',
    href: '/sales/settings',
    group: 'sales',
    anyOf: ['sales.settings.manage'],
    module: 'sales',
    keywords: ['ضريبة', 'tax'],
  },
  {
    id: 'shop-orders',
    title: 'طلبات المتجر',
    href: '/shop',
    group: 'web',
    anyOf: ['shop.orders.view'],
    module: 'shop',
    keywords: ['متجر', 'طلب أونلاين', 'shop', 'orders'],
  },
  {
    id: 'shop-products',
    title: 'منتجات المتجر',
    href: '/shop/products',
    group: 'web',
    anyOf: ['shop.orders.view'],
    module: 'shop',
    keywords: ['متجر', 'تصنيفات', 'products'],
  },
  {
    id: 'shop-settings',
    title: 'إعدادات المتجر',
    href: '/shop/settings',
    group: 'web',
    anyOf: ['shop.settings.manage'],
    module: 'shop',
    keywords: ['توصيل', 'دفع', 'فتح المتجر'],
  },
  {
    id: 'site',
    title: 'الموقع',
    href: '/site',
    group: 'web',
    anyOf: ['website.site.view'],
    module: 'website',
    keywords: ['موقع الشركة', 'website'],
  },
  {
    id: 'site-pages',
    title: 'صفحات الموقع',
    href: '/site/pages',
    group: 'web',
    anyOf: ['website.site.view'],
    module: 'website',
    keywords: ['سياسة الخصوصية', 'سياسة الاسترجاع', 'pages'],
  },
  {
    id: 'site-messages',
    title: 'رسائل الزوار',
    href: '/site/messages',
    group: 'web',
    anyOf: ['website.messages.manage'],
    module: 'website',
    keywords: ['تواصل', 'messages'],
  },
  {
    id: 'purchase-requests',
    title: 'طلبات الشراء',
    href: '/purchases/requests',
    group: 'purchases',
    anyOf: ['purchases.requests.view'],
    module: 'purchases',
    keywords: ['طلب شراء', 'عرض مورد', 'rfq', 'requisition'],
  },
  {
    id: 'purchase-orders',
    title: 'أوامر الشراء',
    href: '/purchases/orders',
    group: 'purchases',
    anyOf: ['purchases.orders.view'],
    module: 'purchases',
    keywords: ['أمر شراء', 'purchase order', 'po'],
  },
  {
    id: 'goods-receipts',
    title: 'استلام البضاعة',
    href: '/purchases/receipts',
    group: 'purchases',
    anyOf: ['purchases.receipts.view'],
    module: 'purchases',
    keywords: ['استلام', 'سند استلام', 'grn', 'goods receipt'],
  },
  {
    id: 'purchase-invoices',
    title: 'فواتير الشراء',
    href: '/purchases/invoices',
    group: 'purchases',
    anyOf: ['purchases.invoices.view'],
    module: 'purchases',
    keywords: ['شراء', 'bill'],
  },
  {
    id: 'suppliers',
    title: 'الموردون',
    href: '/purchases/suppliers',
    group: 'purchases',
    anyOf: ['purchases.suppliers.view'],
    module: 'purchases',
    keywords: ['مورد', 'suppliers'],
  },
  {
    id: 'payments',
    title: 'سندات الصرف',
    href: '/purchases/payments',
    group: 'purchases',
    anyOf: ['purchases.payments.view'],
    module: 'purchases',
    keywords: ['دفع', 'payment'],
  },
  {
    id: 'purchase-returns',
    title: 'مرتجعات الشراء',
    href: '/purchases/returns',
    group: 'purchases',
    anyOf: ['purchases.invoices.view'],
    module: 'purchases',
    keywords: ['مرتجع', 'return'],
  },
  {
    id: 'items',
    title: 'الأصناف',
    href: '/inventory/items',
    group: 'inventory',
    anyOf: ['inventory.items.view'],
    module: 'inventory',
    keywords: ['صنف', 'منتج', 'باركود', 'items'],
  },
  {
    id: 'labels',
    title: 'ملصقات الباركود',
    href: '/inventory/labels',
    group: 'inventory',
    anyOf: ['inventory.items.view'],
    module: 'inventory',
    keywords: ['ملصق', 'طباعة', 'label'],
  },
  {
    id: 'warehouses',
    title: 'المستودعات',
    href: '/inventory/warehouses',
    group: 'inventory',
    anyOf: ['inventory.warehouses.view'],
    module: 'inventory',
    keywords: ['مخزن', 'warehouse'],
  },
  {
    id: 'stock',
    title: 'أرصدة المخزون والتقارير',
    href: '/inventory/stock',
    group: 'inventory',
    anyOf: ['inventory.stock.view'],
    module: 'inventory',
    keywords: ['رصيد', 'تقييم', 'stock'],
  },
  {
    id: 'adjustments',
    title: 'تسويات المخزون',
    href: '/inventory/adjustments',
    group: 'inventory',
    anyOf: ['inventory.adjustments.view'],
    module: 'inventory',
    keywords: ['رصيد افتتاحي', 'تسوية'],
  },
  {
    id: 'counts',
    title: 'الجرد الفعلي',
    href: '/inventory/counts',
    group: 'inventory',
    anyOf: ['inventory.counts.view'],
    module: 'inventory',
    keywords: ['جرد', 'count'],
  },
  {
    id: 'storage-locations',
    title: 'أماكن التخزين',
    href: '/inventory/locations',
    group: 'inventory',
    anyOf: ['inventory.counts.view'],
    module: 'inventory',
    keywords: ['رف', 'ممر', 'shelf'],
  },
  {
    id: 'transfers',
    title: 'تحويل بين المستودعات',
    href: '/inventory/transfers',
    group: 'inventory',
    anyOf: ['inventory.transfers.create'],
    module: 'inventory',
    keywords: ['تحويل', 'transfer'],
  },
  {
    id: 'manufacturing-orders',
    title: 'أوامر الإنتاج',
    href: '/manufacturing',
    group: 'manufacturing',
    anyOf: ['manufacturing.orders.view'],
    module: 'manufacturing',
    keywords: ['تصنيع', 'إنتاج', 'manufacturing', 'production'],
  },
  {
    id: 'manufacturing-recipes',
    title: 'قوائم المكونات',
    href: '/manufacturing/recipes',
    group: 'manufacturing',
    anyOf: ['manufacturing.recipes.view'],
    module: 'manufacturing',
    keywords: ['الوصفات', 'وصفة', 'مكونات', 'تكلفة المنتج', 'recipe', 'bom'],
  },
  {
    id: 'manufacturing-schedule',
    title: 'جدولة مراكز العمل',
    href: '/manufacturing/schedule',
    group: 'manufacturing',
    anyOf: ['manufacturing.orders.view'],
    module: 'manufacturing',
    keywords: ['جدولة', 'طاقة', 'مراكز العمل', 'ماكينة', 'schedule', 'capacity'],
  },
  {
    id: 'manufacturing-standard-costs',
    title: 'التكلفة المعيارية',
    href: '/manufacturing/standard-costs',
    group: 'manufacturing',
    anyOf: ['manufacturing.costs.view'],
    module: 'manufacturing',
    keywords: ['معيارية', 'انحراف', 'standard cost', 'variance'],
  },
  {
    id: 'manufacturing-shop-floor',
    title: 'صالة الإنتاج',
    href: '/manufacturing/shop-floor',
    group: 'manufacturing',
    anyOf: ['manufacturing.shopfloor.use'],
    module: 'manufacturing',
    keywords: ['العامل', 'خطوات التشغيل', 'shop floor', 'worker'],
  },
  {
    id: 'manufacturing-quality',
    title: 'فحص الجودة',
    href: '/manufacturing/quality',
    group: 'manufacturing',
    anyOf: ['manufacturing.quality.view'],
    module: 'manufacturing',
    keywords: ['جودة', 'فحص', 'مرفوض', 'quality', 'inspection'],
  },
  {
    id: 'manufacturing-materials',
    title: 'احتياج المواد الخام',
    href: '/manufacturing/materials',
    group: 'manufacturing',
    anyOf: ['manufacturing.orders.view'],
    module: 'manufacturing',
    keywords: ['احتياج الخامات', 'مواد ناقصة', 'خامات', 'تخطيط', 'requirements'],
  },
  {
    id: 'manufacturing-settings',
    title: 'إعدادات التصنيع',
    href: '/manufacturing/settings',
    group: 'manufacturing',
    anyOf: ['manufacturing.settings.manage'],
    module: 'manufacturing',
    keywords: ['حسابات التصنيع', 'إنتاج تحت التشغيل'],
  },
  {
    id: 'maintenance-orders',
    title: 'أوامر الصيانة',
    href: '/maintenance',
    group: 'maintenance',
    anyOf: ['maintenance.orders.view', 'maintenance.orders.report', 'maintenance.orders.manage'],
    module: 'maintenance',
    keywords: ['عطل', 'بلاغ', 'صيانة', 'maintenance'],
  },
  {
    id: 'maintenance-visits',
    title: 'زياراتي',
    href: '/maintenance/today',
    group: 'maintenance',
    anyOf: ['maintenance.orders.report', 'maintenance.orders.manage'],
    module: 'maintenance',
    keywords: ['الفني', 'زيارة اليوم', 'توقيع العميل'],
  },
  {
    id: 'maintenance-calendar',
    title: 'تقويم الفنيين',
    href: '/maintenance/calendar',
    group: 'maintenance',
    anyOf: ['maintenance.orders.view', 'maintenance.orders.manage'],
    module: 'maintenance',
    keywords: ['جدولة', 'توزيع الزيارات', 'مواعيد الفنيين'],
  },
  {
    id: 'maintenance-equipment',
    title: 'المعدات',
    href: '/maintenance/equipment',
    group: 'maintenance',
    anyOf: ['maintenance.equipment.view'],
    module: 'maintenance',
    keywords: ['معدة', 'ماكينة', 'أجهزة', 'equipment'],
  },
  {
    id: 'maintenance-plans',
    title: 'الصيانة الدورية',
    href: '/maintenance/plans',
    group: 'maintenance',
    anyOf: ['maintenance.equipment.view'],
    module: 'maintenance',
    keywords: ['خطة صيانة', 'وقائية', 'preventive'],
  },
  {
    id: 'maintenance-contracts',
    title: 'عقود الصيانة',
    href: '/maintenance/contracts',
    group: 'maintenance',
    anyOf: ['maintenance.orders.manage', 'maintenance.costs.view'],
    module: 'maintenance',
    keywords: ['عقد سنوي', 'أقساط', 'زيارات', 'AMC'],
  },
  {
    id: 'maintenance-settings',
    title: 'حساب الصيانة',
    href: '/maintenance/settings',
    group: 'maintenance',
    anyOf: ['maintenance.settings.manage'],
    module: 'maintenance',
    keywords: ['قطع الغيار', 'إعدادات الصيانة'],
  },
  {
    id: 'distribution-day',
    title: 'الزيارات',
    href: '/distribution',
    group: 'distribution',
    anyOf: ['distribution.route.work', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.route.work',
    keywords: ['مندوب', 'خط السير', 'توزيع', 'visits'],
  },
  {
    id: 'distribution-settle',
    title: 'التسوية اليومية',
    href: '/distribution/settle',
    group: 'distribution',
    anyOf: ['distribution.settle.manage'],
    module: 'distribution',
    keywords: ['تسوية آخر اليوم', 'تسوية', 'توريد', 'جرد', 'settlement'],
  },
  {
    id: 'distribution-loads',
    title: 'تحميل السيارات',
    href: '/distribution/loads',
    group: 'distribution',
    anyOf: ['distribution.route.work', 'distribution.load.manage', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.route.work',
    keywords: ['تحميل', 'سيارة', 'loads', 'van'],
  },
  {
    id: 'distribution-routes',
    title: 'خطوط السير',
    href: '/distribution/routes',
    group: 'distribution',
    anyOf: ['distribution.setup.manage', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.visits.view',
    keywords: ['خط سير', 'routes'],
  },
  {
    id: 'distribution-areas',
    title: 'المناطق والتغطية',
    href: '/distribution/areas',
    group: 'distribution',
    anyOf: ['distribution.setup.manage', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.visits.view',
    keywords: ['منطقة', 'تغطية', 'areas', 'coverage'],
  },
  {
    id: 'distribution-assets',
    title: 'الثلاجات والاستاندات',
    href: '/distribution/assets',
    group: 'distribution',
    anyOf: ['distribution.setup.manage', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.visits.view',
    keywords: ['ثلاجة', 'ستاند', 'أصول عند العملاء', 'fridge'],
  },
  {
    id: 'distribution-targets',
    title: 'أهداف المناديب',
    href: '/distribution/targets',
    group: 'distribution',
    anyOf: ['distribution.setup.manage', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.visits.view',
    keywords: ['هدف', 'أهداف', 'targets'],
  },
  {
    id: 'distribution-reps',
    title: 'المناديب',
    href: '/distribution/reps',
    group: 'distribution',
    anyOf: ['distribution.setup.manage', 'distribution.visits.view'],
    module: 'distribution',
    wholeCompany: 'distribution.visits.view',
    keywords: ['مندوب', 'سيارة', 'reps'],
  },
  {
    id: 'pharmacy-drugs',
    title: 'الأدوية',
    href: '/pharmacy',
    group: 'pharmacy',
    anyOf: ['pharmacy.drugs.view'],
    module: 'pharmacy',
    keywords: ['دواء', 'صيدلية', 'بدائل', 'drugs'],
  },
  {
    id: 'pharmacy-expiry',
    title: 'الصلاحية',
    href: '/pharmacy/expiry',
    group: 'pharmacy',
    anyOf: ['inventory.stock.view'],
    module: 'pharmacy',
    keywords: ['تشغيلات', 'منتهي', 'expiry'],
  },
  {
    id: 'pharmacy-reorder',
    title: 'اقتراح الشراء',
    href: '/pharmacy/reorder',
    group: 'pharmacy',
    anyOf: ['purchases.orders.create'],
    module: 'pharmacy',
    keywords: ['طلب شراء', 'نواقص', 'reorder'],
  },
  {
    id: 'pharmacy-controlled',
    title: 'سجل الأدوية المراقبة',
    href: '/pharmacy/controlled',
    group: 'pharmacy',
    anyOf: ['pharmacy.register.view'],
    module: 'pharmacy',
    keywords: ['مراقب', 'سجل', 'controlled'],
  },
  {
    id: 'pharmacy-patients',
    title: 'ملفات المرضى',
    href: '/pharmacy/patients',
    group: 'pharmacy',
    anyOf: ['pharmacy.patients.view'],
    module: 'pharmacy',
    keywords: ['مريض', 'إعادة صرف', 'patients'],
  },
  {
    id: 'pharmacy-interactions',
    title: 'تعارض الأدوية',
    href: '/pharmacy/interactions',
    group: 'pharmacy',
    anyOf: ['pharmacy.drugs.view'],
    module: 'pharmacy',
    keywords: ['تعارض', 'تداخل', 'interactions'],
  },
  {
    id: 'pharmacy-prescriptions',
    title: 'صرف الوصفات', // terminology-ignore: medical prescriptions, not recipes
    href: '/pharmacy/prescriptions',
    group: 'pharmacy',
    anyOf: ['pharmacy.prescriptions.dispense'],
    module: 'pharmacy',
    alsoModule: 'clinic',
    keywords: ['وصفة', 'وصفات', 'صرف', 'prescriptions'],
  },
  {
    id: 'pharmacy-insurance',
    title: 'صرف التأمين',
    href: '/pharmacy/insurance',
    group: 'pharmacy',
    anyOf: ['pharmacy.insurance.sell'],
    module: 'pharmacy',
    keywords: ['تأمين', 'مطالبات', 'insurance'],
  },
  {
    id: 'realestate-properties',
    title: 'العقارات',
    href: '/realestate',
    group: 'realestate',
    anyOf: ['realestate.properties.view'],
    module: 'real_estate',
    keywords: ['عقار', 'وحدة', 'شقة', 'property'],
  },
  {
    id: 'realestate-due',
    title: 'مستحقات الإيجار',
    href: '/realestate/due',
    group: 'realestate',
    anyOf: ['realestate.leases.view', 'realestate.sales.view'],
    module: 'real_estate',
    keywords: ['أقساط', 'تحصيل', 'rent'],
  },
  {
    id: 'realestate-leases',
    title: 'عقود الإيجار',
    href: '/realestate/leases',
    group: 'realestate',
    anyOf: ['realestate.leases.view'],
    module: 'real_estate',
    keywords: ['عقد', 'إيجار', 'lease'],
  },
  {
    id: 'realestate-sales',
    title: 'بيع الوحدات',
    href: '/realestate/sales',
    group: 'realestate',
    anyOf: ['realestate.sales.view'],
    module: 'real_estate',
    keywords: ['بيع', 'تمليك', 'مشتري'],
  },
  {
    id: 'realestate-requests',
    title: 'طلبات الصيانة',
    href: '/realestate/requests',
    group: 'realestate',
    anyOf: ['realestate.leases.view'],
    module: 'real_estate',
    keywords: ['صيانة', 'بلاغ', 'maintenance'],
  },
  {
    id: 'realestate-bills',
    title: 'المرافق والخدمات',
    href: '/realestate/bills',
    group: 'realestate',
    anyOf: ['realestate.leases.view'],
    module: 'real_estate',
    keywords: ['مياه', 'كهرباء', 'utility', 'bill'],
  },
  {
    id: 'realestate-owners',
    title: 'أرصدة الملاك',
    href: '/realestate/owners',
    group: 'realestate',
    anyOf: ['realestate.leases.view'],
    module: 'real_estate',
    keywords: ['مالك', 'توريد', 'أتعاب', 'owner'],
  },
  {
    id: 'school-groups',
    title: 'الفصول',
    href: '/school',
    group: 'school',
    anyOf: ['school.students.view'],
    module: 'school',
    keywords: ['فصل', 'دورة', 'حضور', 'درجات', 'class'],
  },
  {
    id: 'school-students',
    title: 'الطلاب',
    href: '/school/students',
    group: 'school',
    anyOf: ['school.students.view'],
    module: 'school',
    keywords: ['طالب', 'متدرب', 'ولي أمر', 'student'],
  },
  {
    id: 'school-timetable',
    title: 'جدول الحصص',
    href: '/school/timetable',
    group: 'school',
    anyOf: ['school.students.view'],
    module: 'school',
    keywords: ['جدول', 'حصة', 'مادة', 'timetable'],
  },
  {
    id: 'school-transport',
    title: 'النقل المدرسي',
    href: '/school/transport',
    group: 'school',
    anyOf: ['school.students.view'],
    module: 'school',
    keywords: ['باص', 'حافلة', 'خط', 'سائق', 'bus'],
  },
  {
    id: 'school-messages',
    title: 'رسائل أولياء الأمور',
    href: '/school/messages',
    group: 'school',
    anyOf: ['school.students.manage'],
    module: 'school',
    keywords: ['رسالة', 'إعلان', 'ولي أمر', 'message'],
  },
  {
    id: 'school-staff',
    title: 'المواد والمعلمون',
    href: '/school/teachers',
    group: 'school',
    anyOf: ['school.students.manage'],
    module: 'school',
    keywords: ['مادة', 'معلم', 'مدرب', 'teacher', 'subject'],
  },
  {
    id: 'school-due',
    title: 'أقساط الرسوم',
    href: '/school/due',
    group: 'school',
    anyOf: ['school.fees.view'],
    module: 'school',
    keywords: ['رسوم', 'تحصيل', 'متأخرات', 'fees'],
  },
  {
    id: 'fleet-trips',
    title: 'الرحلات',
    href: '/fleet',
    group: 'fleet',
    anyOf: ['fleet.trips.view'],
    module: 'fleet',
    keywords: ['رحلة', 'شحنة', 'نقل', 'trip'],
  },
  {
    id: 'fleet-contracts',
    title: 'عقود النقل الشهرية',
    href: '/fleet/contracts',
    group: 'fleet',
    anyOf: ['fleet.trips.view'],
    module: 'fleet',
    keywords: ['عقد', 'نقل شهري', 'contract'],
  },
  {
    id: 'fleet-rentals',
    title: 'التأجير',
    href: '/fleet/rentals',
    group: 'fleet',
    anyOf: ['fleet.rentals.view'],
    module: 'fleet',
    keywords: ['تأجير', 'حجز', 'استلام', 'rental'],
  },
  {
    id: 'fleet-vehicles',
    title: 'السيارات',
    href: '/fleet/vehicles',
    group: 'fleet',
    anyOf: ['fleet.vehicles.view'],
    module: 'fleet',
    keywords: ['سيارة', 'شاحنة', 'استمارة', 'تأمين', 'vehicle'],
  },
  {
    id: 'fleet-drivers',
    title: 'السائقون',
    href: '/fleet/drivers',
    group: 'fleet',
    anyOf: ['fleet.vehicles.view'],
    module: 'fleet',
    keywords: ['السائقين', 'سائق', 'رخصة', 'driver'],
  },
  {
    id: 'fleet-report',
    title: 'ربحية السيارات',
    href: '/fleet/report',
    group: 'fleet',
    anyOf: ['fleet.reports.view'],
    module: 'fleet',
    keywords: ['ربح', 'مصروفات', 'وقود', 'report'],
  },
  {
    id: 'hotel-board',
    title: 'الغرف اليوم',
    href: '/hotel',
    group: 'hotel',
    anyOf: ['hotel.rooms.view'],
    module: 'hotel',
    keywords: ['غرفة', 'فندق', 'تسكين', 'نظافة'],
  },
  {
    id: 'hotel-reservations',
    title: 'الحجوزات',
    href: '/hotel/reservations',
    group: 'hotel',
    anyOf: ['hotel.reservations.view'],
    module: 'hotel',
    keywords: ['حجز', 'نزيل', 'booking'],
  },
  {
    id: 'hotel-requests',
    title: 'طلبات الحجز',
    href: '/hotel/requests',
    group: 'hotel',
    anyOf: ['hotel.reservations.manage', 'hotel.rooms.manage'],
    module: 'hotel',
    alsoModule: 'website',
    keywords: ['حجز من الموقع', 'طلب حجز', 'booking requests'],
  },
  {
    id: 'hotel-rooms',
    title: 'أنواع الغرف وأسعارها',
    href: '/hotel/rooms',
    group: 'hotel',
    anyOf: ['hotel.rooms.manage'],
    module: 'hotel',
    keywords: ['سعر', 'شقة', 'رسوم'],
  },
  {
    id: 'hotel-report',
    title: 'الإشغال وسجل النزلاء',
    href: '/hotel/report',
    group: 'hotel',
    anyOf: ['hotel.rooms.manage', 'hotel.reservations.manage'],
    module: 'hotel',
    keywords: ['كشف النزلاء', 'شموس', 'إشغال', 'تقرير', 'occupancy'],
  },
  {
    id: 'clinic-appointments',
    title: 'المواعيد',
    href: '/clinic',
    group: 'clinic',
    anyOf: ['clinic.appointments.view'],
    module: 'clinic',
    wholeCompany: 'clinic.appointments.view',
    keywords: ['حجز', 'دور', 'عيادة', 'appointments'],
  },
  {
    id: 'clinic-requests',
    title: 'طلبات المواعيد',
    href: '/clinic/requests',
    group: 'clinic',
    anyOf: ['clinic.appointments.manage'],
    module: 'clinic',
    alsoModule: 'website',
    wholeCompany: 'clinic.appointments.manage',
    keywords: ['طلب موعد', 'حجز من الموقع', 'appointment requests'],
  },
  {
    id: 'clinic-emergency',
    title: 'الطوارئ',
    href: '/clinic/emergency',
    group: 'clinic',
    anyOf: ['clinic.emergency.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.emergency.manage',
    keywords: ['الإسعاف', 'الفرز', 'حالة طارئة', 'emergency', 'triage'],
  },
  {
    id: 'clinic-patients',
    title: 'المرضى',
    href: '/clinic/patients',
    group: 'clinic',
    anyOf: ['clinic.patients.view'],
    module: 'clinic',
    wholeCompany: 'clinic.patients.view',
    keywords: ['مريض', 'ملف طبي', 'patients'],
  },
  {
    id: 'clinic-doctors',
    title: 'الأطباء',
    href: '/clinic/doctors',
    group: 'clinic',
    anyOf: ['clinic.appointments.view', 'clinic.setup.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.appointments.view',
    keywords: ['طبيب', 'قسم', 'doctors'],
  },
  {
    id: 'clinic-insurance',
    title: 'التأمين',
    href: '/clinic/insurance',
    group: 'clinic',
    anyOf: ['clinic.billing.collect', 'clinic.setup.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.billing.collect',
    keywords: ['تأمين', 'مطالبات', 'insurance'],
  },
  {
    id: 'clinic-payouts',
    title: 'مستحقات الأطباء',
    href: '/clinic/payouts',
    group: 'clinic',
    // A doctor, who writes medical records, sees their own statement here.
    anyOf: ['clinic.payouts.manage', 'clinic.records.write'],
    module: 'clinic',
    wholeCompany: 'clinic.payouts.manage',
    keywords: ['نسبة الطبيب', 'كشف حساب الطبيب', 'مستحقات', 'payouts', 'doctor share'],
  },
  {
    id: 'clinic-lab',
    title: 'المختبر والأشعة',
    href: '/clinic/lab',
    group: 'clinic',
    anyOf: ['clinic.lab.manage', 'clinic.setup.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.lab.manage',
    keywords: ['المعمل', 'تحاليل', 'أشعة', 'معمل', 'lab'],
  },
  {
    id: 'clinic-inpatient',
    title: 'القسم الداخلي والجراحة',
    href: '/clinic/inpatient',
    group: 'clinic',
    anyOf: ['clinic.inpatient.manage', 'clinic.setup.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.inpatient.manage',
    keywords: ['الإقامة والعمليات', 'أسرة', 'تنويم', 'عمليات', 'inpatient', 'beds'],
  },
  {
    id: 'clinic-operations',
    title: 'العمليات الجراحية',
    href: '/clinic/operations',
    group: 'clinic',
    anyOf: ['clinic.inpatient.manage', 'clinic.records.view', 'clinic.setup.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.inpatient.manage',
    keywords: ['غرف العمليات', 'جراحة', 'تخدير', 'operations', 'surgery'],
  },
  {
    id: 'clinic-handover',
    title: 'تسليم الوردية',
    href: '/clinic/handover',
    group: 'clinic',
    anyOf: ['clinic.records.write', 'clinic.nursing.write'],
    module: 'clinic',
    wholeCompany: 'clinic.records.write',
    keywords: ['ورديات', 'تسليم', 'تمريض', 'handover', 'shift'],
  },
  {
    id: 'clinic-equipment',
    title: 'الأجهزة الطبية',
    href: '/clinic/equipment',
    group: 'clinic',
    anyOf: CLINIC_STAFF,
    module: 'clinic',
    wholeCompany: CLINIC_STAFF,
    keywords: ['صيانة وقائية', 'معايرة', 'عطل جهاز', 'medical equipment', 'calibration'],
  },
  {
    id: 'clinic-quality',
    title: 'الجودة والحوادث',
    href: '/clinic/quality',
    group: 'clinic',
    anyOf: CLINIC_STAFF,
    module: 'clinic',
    wholeCompany: CLINIC_STAFF,
    keywords: ['تقرير حادث', 'أخطاء دوائية', 'سقوط', 'incident', 'quality', 'OVR'],
  },
  {
    id: 'clinic-blood-bank',
    title: 'بنك الدم',
    href: '/clinic/blood-bank',
    group: 'clinic',
    anyOf: ['clinic.blood.manage', 'clinic.records.view'],
    module: 'clinic',
    wholeCompany: ['clinic.blood.manage', 'clinic.records.view'],
    keywords: ['نقل دم', 'متبرعون', 'توافق', 'فصيلة', 'blood bank', 'transfusion'],
  },
  {
    id: 'clinic-sterilization',
    title: 'التعقيم المركزي',
    href: '/clinic/sterilization',
    group: 'clinic',
    anyOf: ['clinic.sterilization.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.sterilization.manage',
    keywords: ['تعقيم', 'أدوات جراحية', 'أوتوكلاف', 'CSSD', 'sterilization'],
  },
  {
    id: 'clinic-immunizations',
    title: 'التطعيمات',
    href: '/clinic/immunizations',
    group: 'clinic',
    anyOf: ['clinic.records.view', 'clinic.setup.manage'],
    module: 'clinic',
    wholeCompany: 'clinic.records.view',
    keywords: ['لقاح', 'تطعيم', 'vaccines', 'immunization'],
  },
  {
    id: 'assets',
    title: 'سجل الأصول الثابتة',
    href: '/assets',
    group: 'assets',
    anyOf: ['fixed_assets.assets.view'],
    module: 'fixed_assets',
    keywords: ['أصول', 'إهلاك', 'assets'],
  },
  {
    id: 'asset-categories',
    title: 'فئات الأصول',
    href: '/assets/categories',
    group: 'assets',
    anyOf: ['fixed_assets.assets.view'],
    module: 'fixed_assets',
    keywords: ['فئة'],
  },
  {
    id: 'depreciation',
    title: 'الإهلاك',
    href: '/assets/depreciation',
    group: 'assets',
    anyOf: ['fixed_assets.assets.view', 'fixed_assets.depreciation.run'],
    module: 'fixed_assets',
    keywords: ['إهلاك', 'depreciation'],
  },
  {
    id: 'claims',
    title: 'المستخلصات',
    href: '/projects/claims',
    group: 'projects',
    anyOf: ['projects.finance.view'],
    wholeCompany: 'projects.finance.view',
    module: 'projects',
    journey: true,
    keywords: ['مستخلص', 'claims'],
  },
  {
    id: 'estimates',
    title: 'المقايسات',
    href: '/projects/estimates',
    group: 'projects',
    anyOf: ['projects.finance.view'],
    wholeCompany: 'projects.projects.view_all',
    module: 'projects',
    keywords: ['مقايسة', 'عرض سعر', 'تسعير', 'estimates'],
  },
  {
    id: 'guarantees',
    title: 'خطابات الضمان',
    href: '/projects/guarantees',
    group: 'projects',
    anyOf: ['projects.finance.view'],
    wholeCompany: 'projects.projects.view_all',
    module: 'projects',
    keywords: ['ضمان', 'خطاب ضمان', 'ضمان بنكي', 'guarantees'],
  },
  {
    id: 'money',
    title: 'الماليات',
    href: '/money',
    group: 'accounting',
    anyOf: ['accounting.reports.view', 'projects.finance.view'],
    journey: true,
    keywords: ['قبض', 'دفع', 'مصروف', 'مكسب', 'ربح', 'الفلوس', 'money'],
  },
  {
    id: 'projects',
    title: 'المشاريع',
    href: '/projects',
    group: 'projects',
    anyOf: ['projects.projects.view'],
    module: 'projects',
    keywords: ['مشروع', 'ربحية', 'تكلفة المشروع', 'projects'],
  },
  {
    id: 'project-tasks',
    title: 'مهامي',
    href: '/projects/tasks',
    group: 'projects',
    anyOf: ['projects.projects.view'],
    module: 'projects',
    keywords: ['مهمة', 'مهام الفريق', 'tasks'],
  },
  {
    id: 'project-time',
    title: 'ساعات العمل',
    href: '/projects/time',
    group: 'projects',
    anyOf: ['projects.projects.view'],
    module: 'projects',
    keywords: ['وقت', 'ساعات', 'timesheet'],
  },
  {
    id: 'employees',
    title: 'الموظفون',
    href: '/hr',
    group: 'people',
    anyOf: ['hr.employees.view'],
    module: 'hr',
    keywords: ['موظف', 'عامل', 'employees', 'hr'],
  },
  {
    id: 'leaves',
    title: 'الإجازات',
    href: '/hr/leaves',
    group: 'people',
    anyOf: ['hr.employees.view'],
    module: 'hr',
    keywords: ['إجازة', 'غياب', 'مرضي', 'leave'],
  },
  {
    id: 'payroll',
    title: 'مسيرات الرواتب',
    href: '/payroll',
    group: 'people',
    anyOf: ['payroll.runs.view'],
    module: 'payroll',
    keywords: ['راتب', 'مرتبات', 'مسير', 'قسيمة', 'payroll', 'salary'],
  },
  {
    id: 'payroll-employees',
    title: 'الأجور والسلف',
    href: '/payroll/employees',
    group: 'people',
    anyOf: ['payroll.runs.view'],
    module: 'payroll',
    keywords: ['سلفة', 'أجر', 'تأمينات', 'تصفية', 'نهاية الخدمة', 'loan'],
  },
  {
    id: 'payroll-settings',
    title: 'حسابات الرواتب',
    href: '/payroll/settings',
    group: 'people',
    anyOf: ['payroll.settings.manage'],
    module: 'payroll',
    keywords: ['إعدادات الرواتب', 'payroll settings'],
  },
  {
    id: 'activity-reports',
    title: 'كل التقارير',
    href: '/reports',
    group: 'reports',
    // One permission each kind of report needs; the server lists the ones that open.
    anyOf: [
      'accounting.reports.view',
      'pos.reports.view',
      'restaurant.reports.view',
      'pharmacy.reports.view',
      'distribution.reports.view',
      'realestate.reports.view',
      'hotel.reports.view',
      'school.reports.view',
      'shop.reports.view',
      'manufacturing.orders.view',
      'manufacturing.costs.view',
      'maintenance.orders.view',
      'maintenance.costs.view',
      'projects.finance.view',
      'projects.projects.view_all',
      'hr.employees.view',
      'payroll.runs.view',
      'sales.invoices.view',
      'sales.receipts.view',
      'purchases.orders.view',
      'purchases.invoices.view',
      'purchases.payments.view',
      'fixed_assets.assets.view',
      'clinic.reports.view',
      'clinic.appointments.view',
      'clinic.records.view',
      'clinic.lab.manage',
      'clinic.inpatient.manage',
      // The reports with a screen of their own.
      'inventory.stock.view',
      'crm.leads.view',
      'hotel.rooms.manage',
      'hotel.reservations.manage',
      'fleet.reports.view',
    ],
    keywords: ['تقرير', 'تقارير', 'إحصائيات', 'reports'],
  },
  {
    id: 'accounts',
    title: 'دليل الحسابات',
    href: '/accounting/accounts',
    group: 'accounting',
    anyOf: ['accounting.accounts.view'],
    module: 'accounting',
    keywords: ['الحسابات', 'شجرة الحسابات', 'chart of accounts'],
  },
  {
    id: 'journal',
    title: 'قيود اليومية',
    href: '/accounting/journal',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['القيود', 'يومية', 'journal'],
  },
  {
    id: 'journal-new',
    title: 'قيد جديد',
    href: '/accounting/journal/new',
    group: 'accounting',
    anyOf: ['accounting.journal.create'],
    module: 'accounting',
    keywords: ['إضافة قيد', 'new entry'],
    create: true,
  },
  {
    id: 'expenses',
    title: 'سندات المصروفات',
    href: '/accounting/expenses',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['سند صرف', 'مصروف', 'expense voucher'],
  },
  {
    id: 'recurring',
    title: 'المستندات المتكررة',
    href: '/accounting/recurring',
    group: 'accounting',
    anyOf: ['accounting.journal.view', 'sales.invoices.view'],
    module: 'accounting',
    keywords: ['متكرر', 'قيد متكرر', 'إيجار', 'اشتراك', 'recurring'],
  },
  {
    id: 'bank-reconciliation',
    title: 'التسوية البنكية',
    href: '/accounting/bank-reconciliation',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['كشف البنك', 'مطابقة البنك', 'تسوية بنكية', 'bank reconciliation'],
  },
  {
    id: 'periods',
    title: 'السنوات والفترات',
    href: '/accounting/periods',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['الفترات المالية', 'إقفال', 'السنة المالية', 'periods'],
  },
  {
    id: 'fx',
    title: 'أسعار الصرف',
    href: '/accounting/fx',
    group: 'accounting',
    anyOf: ['accounting.journal.view'],
    module: 'accounting',
    keywords: ['العملات', 'سعر الصرف', 'فروق الصرف', 'exchange rates'],
  },
  {
    id: 'reports',
    title: 'التقارير المالية',
    href: '/accounting/reports',
    group: 'accounting',
    anyOf: ['accounting.reports.view'],
    module: 'accounting',
    keywords: ['ميزان المراجعة', 'دفتر الأستاذ', 'قائمة الدخل', 'الميزانية', 'كشف حساب', 'reports'],
  },
  {
    id: 'approvals',
    title: 'صندوق الموافقات',
    href: '/approvals',
    group: 'approvals',
    keywords: ['الموافقات', 'اعتماد', 'approvals'],
  },
  {
    id: 'delegations',
    title: 'تفويض الموافقات',
    href: '/approvals/delegations',
    group: 'approvals',
    keywords: ['تفويض', 'غياب', 'إجازة', 'delegation'],
  },
  {
    id: 'members',
    title: 'المستخدمون والدعوات',
    href: '/settings/members',
    group: 'settings',
    anyOf: ['members.view'],
    keywords: ['الموظفين', 'دعوة', 'users', 'members'],
  },
  {
    id: 'roles',
    title: 'الأدوار والصلاحيات',
    href: '/settings/roles',
    group: 'settings',
    anyOf: ['roles.view'],
    keywords: ['صلاحيات', 'roles'],
  },
  {
    id: 'company',
    title: 'بيانات الشركة',
    href: '/settings/company',
    group: 'settings',
    anyOf: ['company.settings.view'],
    keywords: ['الشركة', 'الرقم الضريبي', 'السجل التجاري', 'company'],
  },
  {
    id: 'e-invoicing',
    title: 'الفوترة الإلكترونية',
    href: '/settings/e-invoicing',
    group: 'settings',
    anyOf: ['e_invoicing.documents.view'],
    module: 'e_invoicing',
    eInvoicing: true,
    keywords: ['زاتكا', 'الهيئة', 'المصلحة', 'فاتورة', 'zatca', 'eta', 'e-invoicing'],
  },
  {
    id: 'branches',
    title: 'الفروع',
    href: '/settings/branches',
    group: 'settings',
    anyOf: ['branches.view'],
    keywords: ['فرع', 'branches'],
  },
  {
    id: 'apps',
    title: 'الأقسام والنشاط',
    href: '/settings/apps',
    group: 'settings',
    anyOf: ['company.settings.view'],
    keywords: ['الوحدات', 'تفعيل قسم', 'نشاط الشركة', 'القطاع', 'apps', 'modules'],
  },
  {
    id: 'subscription',
    title: 'الاشتراك',
    href: '/settings/subscription',
    group: 'settings',
    anyOf: ['company.settings.view'],
    keywords: ['الباقة', 'الفوترة', 'subscription', 'plan'],
  },
  {
    id: 'data-export',
    title: 'تنزيل البيانات',
    href: '/settings/export',
    group: 'settings',
    anyOf: ['company.data.export'],
    keywords: ['تصدير', 'نسخة', 'تحميل', 'export', 'backup'],
  },
  {
    id: 'audit',
    title: 'سجل التدقيق',
    href: '/settings/audit',
    group: 'settings',
    anyOf: ['audit.view'],
    keywords: ['سجل', 'تدقيق', 'audit'],
  },
  {
    id: 'approval-policies',
    title: 'سياسات الموافقة',
    href: '/settings/approval-policies',
    group: 'settings',
    anyOf: ['approvals.policies.view'],
    keywords: ['موافقات', 'مستويات الاعتماد', 'policies'],
  },
  {
    id: 'imports',
    title: 'استيراد البيانات',
    href: '/imports',
    group: 'settings',
    anyOf: [
      'accounting.accounts.manage',
      'sales.customers.manage',
      'purchases.suppliers.manage',
      'inventory.items.manage',
      'fixed_assets.assets.manage',
      'inventory.adjustments.create',
      'accounting.journal.create',
    ],
    keywords: [
      'اكسل',
      'ملف',
      'ترحيل',
      'رصيد افتتاحي',
      'أرصدة افتتاحية',
      'قيود',
      'دفترة',
      'excel',
      'csv',
      'import',
    ],
  },
  {
    id: 'security',
    title: 'الأمان والأجهزة',
    href: '/account/security',
    group: 'account',
    keywords: ['التحقق بخطوتين', 'كلمة المرور', 'الجلسات', 'mfa'],
  },
];

export interface Group {
  id: GroupId;
  title: string;
  hint: string;
}

export const GROUPS: readonly Group[] = [
  { id: 'home', title: 'اليوم', hint: '' },
  { id: 'pos', title: 'نقطة البيع', hint: 'الكاشير والأجهزة' },
  { id: 'restaurant', title: 'المطاعم', hint: 'الطاولات والطلبات والمطبخ' },
  { id: 'sales', title: 'المبيعات', hint: 'العملاء والفواتير والتحصيل' },
  { id: 'web', title: 'الموقع والمتجر', hint: 'موقع الشركة وطلبات المتجر' },
  { id: 'purchases', title: 'المشتريات', hint: 'الموردون والفواتير والمدفوعات' },
  { id: 'inventory', title: 'المخزون', hint: 'الأصناف والأرصدة والجرد' },
  { id: 'manufacturing', title: 'التصنيع', hint: 'قوائم المكونات وأوامر الإنتاج' },
  { id: 'maintenance', title: 'الصيانة', hint: 'الأعطال والصيانة الدورية' },
  { id: 'accounting', title: 'المحاسبة', hint: 'القيود والتقارير المالية' },
  { id: 'reports', title: 'التقارير', hint: 'تقارير النشاط والتقارير المالية' },
  { id: 'assets', title: 'الأصول', hint: 'الأصول الثابتة والإهلاك' },
  { id: 'projects', title: 'المشاريع', hint: 'المهام والساعات والربحية' },
  { id: 'distribution', title: 'التوزيع', hint: 'المناديب وخطوط السير' },
  { id: 'pharmacy', title: 'الصيدلية', hint: 'الأدوية والصلاحية' },
  { id: 'realestate', title: 'العقارات', hint: 'الوحدات والعقود والتحصيل' },
  { id: 'hotel', title: 'الفندق', hint: 'الغرف والحجوزات' },
  { id: 'school', title: 'المدرسة', hint: 'الفصول والطلاب والرسوم' },
  { id: 'fleet', title: 'النقل', hint: 'السيارات والرحلات' },
  { id: 'clinic', title: 'العيادة', hint: 'المواعيد وملفات المرضى' },
  { id: 'people', title: 'الموظفون', hint: 'الملفات والإجازات والرواتب' },
  { id: 'approvals', title: 'الموافقات', hint: 'المستندات بانتظار قرارك والتفويض' },
  { id: 'settings', title: 'الإعدادات', hint: 'الشركة والمستخدمون والاشتراك' },
];

export function canSee(screen: Screen, access: Access | null): boolean {
  if (screen.group === 'account') return true;
  if (!access) return false;
  if (screen.journey && !journeyOf(access.company?.sector)) return false;
  if (screen.eInvoicing && !access.eInvoicing) return false;
  if (screen.module && !access.modules.includes(screen.module)) return false;
  if (screen.alsoModule && !access.modules.includes(screen.alsoModule)) return false;
  if (screen.anyOf && !screen.anyOf.some((p) => access.permissions.includes(p))) return false;
  const whole = screen.wholeCompany;
  if (typeof whole === 'string' && access.branchOnly?.includes(whole)) return false;
  if (Array.isArray(whole) && !whole.some((p) => canCompany(access, p))) return false;
  return suits(screen.id, access);
}

/** A screen's name as this company knows it. */
export const screenTitle = (screen: Pick<Screen, 'id' | 'title'>, access: Access | null): string =>
  namesFor(access?.company?.sector).screens?.[screen.id] ?? screen.title;

export function visibleScreens(
  access: Access | null,
  screens: readonly Screen[] = SCREENS,
): Screen[] {
  return screens
    .filter((s) => canSee(s, access))
    .map((s) => ({ ...s, title: screenTitle(s, access) }));
}

/** The tabs of this company's road that the user may open; empty without a road. */
export function journeyTabs(access: Access): JourneyTab[] {
  const journey = journeyOf(access.company.sector);
  const open = (t: JourneyTab) => {
    const screen = SCREENS.find((s) => s.id === t.screen);
    return screen !== undefined && canSee(screen, access);
  };
  return (journey?.tabs ?? []).flatMap((t) => {
    if (open(t)) return [t];
    return t.fallback && open(t.fallback) ? [t.fallback] : [];
  });
}

export interface NavGroup extends Group {
  /**
   * Alt + digit opens the group's panel: its place among this user's sections, 0 for the tenth.
   * Empty after that: the keyboard has no more digits.
   */
  digit: string;
  screens: Screen[];
}

/** Groups that have at least one screen this user can open, in menu order. */
export function navGroups(access: Access | null, screens: readonly Screen[] = SCREENS): NavGroup[] {
  const visible = visibleScreens(access, screens);
  const names = namesFor(access?.company?.sector).groups;
  return GROUPS.map((g) => ({
    ...g,
    ...names?.[g.id],
    screens: visible.filter((s) => s.group === g.id),
  }))
    .filter((g) => g.id === 'home' || g.screens.length > 0)
    .map((g, i) => ({ ...g, digit: i < 10 ? String((i + 1) % 10) : '' }));
}

/** Folds Arabic spelling variants and case so a search matches what people type. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // harakat
    .replace(/[إأآٱ]/g, 'ا') // i18n-ignore: spelling folding
    .replace(/ى/g, 'ي') // i18n-ignore: spelling folding
    .replace(/ة/g, 'ه') // i18n-ignore: spelling folding
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function searchScreens(query: string, screens: Screen[]): Screen[] {
  const q = normalize(query);
  if (!q) return screens;
  const words = q.split(' ');
  return screens.filter((s) => {
    const own = [s.title, ...(s.keywords ?? [])];
    // Found by the Arabic words and, in English, by their translations.
    const hay = normalize([...own, ...own.map((w) => tr(w))].join(' '));
    return words.every((w) => hay.includes(w));
  });
}

/** Which group a path belongs to, for the "current" mark in the bar. */
export function groupOfPath(path: string, screens: readonly Screen[] = SCREENS): GroupId | null {
  let best: Screen | null = null;
  for (const s of screens) {
    const match = s.href === '/' ? path === '/' : path === s.href || path.startsWith(`${s.href}/`);
    if (match && (!best || s.href.length > best.href.length)) best = s;
  }
  return best?.group ?? null;
}

/** Only same-site paths may be used after sign-in, so a link cannot send people elsewhere. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//')) return '/';
  // The URL parser reads a backslash as a slash and drops tabs and newlines.
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f-\u009f]/.test(next)) return '/';
  return next;
}

/** Where a notice leads. There is one approvals screen, not one per request. */
export function noticeHref(link: string): string {
  return /^\/approvals\/[0-9a-f-]{36}$/.test(link) ? '/approvals' : safeNext(link);
}

/** Owners hold every permission; everyone else needs it listed. */
export function can(access: Access, permission: string): boolean {
  return access.isOwner || access.permissions.includes(permission);
}

/** Held over the whole company, not only for some branches. */
export function canCompany(access: Access, permission: string): boolean {
  return can(access, permission) && !access.branchOnly?.includes(permission);
}
