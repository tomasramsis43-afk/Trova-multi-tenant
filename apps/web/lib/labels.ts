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
  year_close: 'إقفال السنة',
  reversal: 'قيد عكسي',
};

export const DOC_TYPE: Record<string, string> = {
  'sales.quote': 'عرض سعر',
  'sales.invoice': 'فاتورة مبيعات',
  'sales.credit_note': 'إشعار دائن',
  'purchases.order': 'أمر شراء',
  'purchases.invoice': 'فاتورة مشتريات',
  'payments.payment': 'سند صرف',
  'accounting.journal': 'قيد يومية',
  'inventory.adjustment': 'تسوية مخزون',
  'fixed_assets.disposal': 'استبعاد أصل',
};
