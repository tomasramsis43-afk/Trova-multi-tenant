import type { AccountType, FiscalPeriod, JournalRow } from './types';

export const ACCOUNT_TYPE: Record<AccountType, string> = {
  asset: 'أصول',
  liability: 'خصوم',
  equity: 'حقوق ملكية',
  revenue: 'إيرادات',
  expense: 'مصروفات',
};

export const ENTRY_STATUS: Record<JournalRow['status'], { text: string; tone: string }> = {
  draft: { text: 'مسودة', tone: '' },
  posted: { text: 'مرحّل', tone: 'is-ok' },
  reversed: { text: 'معكوس', tone: 'is-warn' },
};

export const PERIOD_STATUS: Record<FiscalPeriod['status'], { text: string; tone: string }> = {
  open: { text: 'مفتوحة', tone: 'is-ok' },
  soft_closed: { text: 'مقفلة مؤقتًا', tone: 'is-warn' },
  closed: { text: 'مقفلة', tone: 'is-bad' },
};

export const SOURCE_TYPE: Record<string, string> = {
  manual: 'يدوي',
  year_close: 'إقفال السنة',
  reversal: 'قيد عكسي',
  'pos.refund': 'رد مبلغ من الكاشير',
  'pos.cash_difference': 'فرق صندوق الكاشير',
  'purchases.receipt': 'استلام بضاعة',
  'purchases.receipt_reversal': 'عكس استلام بضاعة',
  'purchases.invoice': 'فاتورة مشتريات',
  'purchases.return': 'مرتجع مشتريات',
  'payroll.run': 'مسير رواتب',
  'payroll.run_reversal': 'عكس مسير رواتب',
  'payroll.payment': 'صرف رواتب',
  'payroll.payment_reversal': 'عكس صرف رواتب',
  'payroll.loan': 'سلفة موظف',
  'payroll.loan_reversal': 'عكس سلفة موظف',
};

export const DOC_TYPE: Record<string, string> = {
  'sales.quote': 'عرض سعر',
  'sales.invoice': 'فاتورة مبيعات',
  'sales.credit_note': 'إشعار دائن',
  'purchases.order': 'أمر شراء',
  'purchases.invoice': 'فاتورة مشتريات',
  'purchases.return': 'مرتجع مشتريات',
  'payments.payment': 'سند صرف',
  'accounting.journal': 'قيد يومية',
  'inventory.adjustment': 'تسوية مخزون',
  'fixed_assets.disposal': 'استبعاد أصل',
  'payroll.run': 'مسير رواتب',
};

export const MEMBER_STATUS: Record<string, { text: string; tone: string }> = {
  active: { text: 'نشط', tone: 'is-ok' },
  disabled: { text: 'موقوف', tone: 'is-bad' },
  invited: { text: 'مدعو', tone: 'is-info' },
};

export const MODULE_NAME: Record<string, string> = {
  core: 'النواة',
  accounting: 'المحاسبة',
  sales: 'المبيعات',
  crm: 'العملاء المحتملون',
  purchases: 'المشتريات',
  inventory: 'المخزون',
  pos: 'نقاط البيع',
  hr: 'الموظفون',
  payroll: 'الرواتب',
  projects: 'المشاريع',
  fixed_assets: 'الأصول الثابتة',
  approvals: 'الموافقات',
  e_invoicing: 'الفوترة الإلكترونية',
};

export const SUBSCRIPTION_STATUS: Record<string, { text: string; tone: string }> = {
  trialing: { text: 'فترة تجريبية', tone: 'is-info' },
  active: { text: 'نشط', tone: 'is-ok' },
  past_due: { text: 'متأخر السداد', tone: 'is-warn' },
  suspended: { text: 'متوقف', tone: 'is-bad' },
  cancelled: { text: 'ملغي', tone: 'is-bad' },
};

export const BILLING_INTERVAL: Record<string, string> = { month: 'شهريًا', year: 'سنويًا' };

export const MODULE_CHOICES = [
  'accounting',
  'sales',
  'crm',
  'purchases',
  'inventory',
  'pos',
  'hr',
  'payroll',
  'projects',
  'fixed_assets',
  'approvals',
  'e_invoicing',
] as const;

export const SUBSCRIPTION_ACTION: Record<string, string> = {
  activate: 'تفعيل الاشتراك',
  extend_trial: 'تمديد الفترة التجريبية',
  suspend: 'إيقاف',
  cancel: 'إلغاء',
};

export const AUDIT_ACTION: Record<string, string> = {
  'company.update': 'تعديل بيانات الشركة',
  'member.disable': 'إيقاف مستخدم',
  'role.update': 'تعديل دور',
  'role.delete': 'حذف دور',
  'invitation.create': 'دعوة مستخدم',
  'period.status': 'تغيير حالة فترة',
  'fx_rate.set': 'تحديد سعر صرف',
  'accounting.setup': 'إعداد المحاسبة',
  'subscription.modules.set': 'تحديد وحدات الاشتراك',
  'approval_delegation.create': 'تفويض موافقات',
  'pos.device_register': 'تسجيل جهاز نقطة بيع',
  'pos.device_revoke': 'إيقاف جهاز نقطة بيع',
  'pos.shift_close': 'إغلاق وردية',
  'pos.sale_rejected': 'رفض بيعة من جهاز',
  'crm.lead.create': 'إضافة فرصة بيع',
  'crm.lead.update': 'تعديل فرصة بيع',
  'crm.lead.customer': 'ربط فرصة بعميل',
  'crm.lead.won': 'ربح فرصة بيع',
  'crm.lead.lost': 'خسارة فرصة بيع',
  'crm.lead.reopen': 'إعادة فتح فرصة بيع',
  'crm.lead.delete': 'حذف فرصة بيع',
  'crm.stage.create': 'إضافة مرحلة بيع',
  'crm.stage.update': 'تسمية مرحلة بيع',
  'crm.stage.order': 'ترتيب مراحل البيع',
  'crm.stage.delete': 'حذف مرحلة بيع',
  'projects.project.create': 'إضافة مشروع',
  'projects.project.update': 'تعديل مشروع',
  'projects.project.status': 'تغيير حالة مشروع',
  'projects.project.delete': 'حذف مشروع',
  'projects.task.delete': 'حذف مهمة',
  'projects.time.create': 'تسجيل ساعات لشخص آخر',
  'projects.time.update': 'تعديل ساعات شخص آخر',
  'projects.time.delete': 'حذف ساعات شخص آخر',
  'hr.employee.create': 'إضافة موظف',
  'hr.employee.update': 'تعديل بيانات موظف',
  'hr.employee.delete': 'حذف موظف',
  'hr.employee.end': 'إنهاء خدمة موظف',
  'hr.employee.reinstate': 'التراجع عن إنهاء خدمة',
  'hr.leave.create': 'تسجيل إجازة',
  'hr.leave.delete': 'حذف إجازة',
  'payroll.settings.update': 'تعديل حسابات الرواتب',
  'payroll.pay.update': 'تعديل بيانات أجر موظف',
  'payroll.salary.set': 'تحديد راتب موظف',
  'payroll.salary.delete': 'حذف راتب موظف',
  'payroll.loan.create': 'صرف سلفة موظف',
  'payroll.loan.reverse': 'عكس سلفة موظف',
  'payroll.run.create': 'إنشاء مسير رواتب',
  'payroll.run.settlement': 'إنشاء تصفية نهائية',
  'payroll.run.delete': 'حذف مسودة رواتب',
  'payroll.run.post': 'ترحيل مسير رواتب',
  'payroll.run.reverse': 'عكس مسير رواتب',
  'payroll.run.pay': 'صرف رواتب',
  'payroll.run.payment_reverse': 'عكس صرف رواتب',
  'purchases.order.confirm': 'تأكيد أمر شراء',
  'purchases.order.cancel': 'إلغاء أمر شراء',
  'purchases.order.close': 'إقفال أمر شراء',
  'purchases.receipt.post': 'ترحيل استلام بضاعة',
  'purchases.receipt.reverse': 'عكس استلام بضاعة',
  'e_invoicing.connect': 'الربط مع هيئة الزكاة والضريبة والجمارك',
  'e_invoicing.connect_eta': 'الربط مع مصلحة الضرائب المصرية',
  'e_invoicing.codes': 'تعديل أكواد مصلحة الضرائب',
  'e_invoicing.switch': 'تشغيل أو إيقاف الفوترة الإلكترونية',
  'e_invoicing.retry': 'إعادة إرسال فاتورة إلكترونية',
};
