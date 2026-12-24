import { tr } from './i18n';

// The server writes these in English on the entries it makes itself, and they are already in
// the books of companies, so they are worded at display time. Anything else is the user's own
// text and is returned as it is.
const EXACT: Record<string, string> = {
  Receipt: 'سند قبض',
  Payment: 'سند صرف',
  Refund: 'رد رصيد',
  Withholding: 'ضريبة مستقطعة',
  'Sales invoice': 'فاتورة مبيعات',
  'Credit note': 'إشعار دائن',
  'Purchase invoice': 'فاتورة مشتريات',
  'Purchase return': 'مرتجع مشتريات',
  'Goods received': 'استلام بضاعة',
  'Goods receipt reversal': 'عكس استلام بضاعة',
  'POS refund': 'مرتجع نقطة البيع',
  'Stock in': 'إضافة مخزون',
  'Stock out': 'صرف مخزون',
  Closing: 'إقفال',
  'Net result for the year': 'صافي نتيجة السنة',
  'Realised FX gain': 'ربح فرق عملة محقق',
  'Realised FX loss': 'خسارة فرق عملة محققة',
};

const PATTERNS: [RegExp, string][] = [
  [/^Employee advance (\S+)$/, 'سلفة موظف {x}'],
  [/^Advance repayment (\S+)$/, 'سداد سلفة {x}'],
  [/^Final settlement (\d{4}-\d{2})$/, 'تصفية مستحقات {x}'],
  [/^Payroll (\d{4}-\d{2})$/, 'رواتب {x}'],
  [/^Payment of (PAY\S+)$/, 'صرف {x}'],
  [/^Depreciation (\d{4}-\d{2})$/, 'إهلاك {x}'],
  [/^Year-end close (.+) to (.+)$/, 'إقفال السنة من {x} إلى {y}'],
  [/^FX revaluation (\S+) at (\S+)$/, 'إعادة تقييم {x} بسعر {y}'],
  [/^Reversal of FX revaluation (\S+) (\S+)$/, 'عكس إعادة تقييم {x} {y}'],
  [/^FX leftover cleared (\S+)$/, 'تصفية فرق عملة {x}'],
  [/^Reversal of ([A-Z]+-\S+)$/, 'عكس {x}'],
];

export function autoText(text: string | null | undefined): string {
  if (!text) return '';
  if (Object.hasOwn(EXACT, text)) return tr(EXACT[text]!);
  for (const [pattern, sentence] of PATTERNS) {
    const m = pattern.exec(text);
    if (m) return tr(sentence, { x: m[1]!, y: m[2] ?? '' });
  }
  return text;
}
