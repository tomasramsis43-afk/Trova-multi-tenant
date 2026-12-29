import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';

export const PAY = '/v1/clinic/payouts';

export interface PayoutRow {
  providerId: string;
  name: string;
  pending: string;
  balance: string;
}
export interface Account {
  id: string;
  code: string;
  name: string;
}
export interface StatementItem {
  id: string;
  type: 'settlement' | 'payment' | 'bonus' | 'deduction' | 'opening';
  number: number | null;
  date: string;
  note: string | null;
  amount: string;
  reversed: boolean;
  reason: string | null;
  balance: string;
}
export interface Statement {
  doctor: { id: string; name: string };
  brought: string;
  items: StatementItem[];
  balance: string;
  settledUntil: string | null;
  opened: boolean;
  /** Null for a doctor looking at their own. */
  accounts: {
    expense: Account[];
    payable: Account[];
    equity: Account[];
    cash: Account[];
    last: { expense: string | null; payable: string | null };
  } | null;
}
export interface ShareLine {
  date: string;
  fileNo: string;
  kind: string;
  role: string;
  invoice: string;
  service: string | null;
  patient: string | null;
  base: string;
  mode: string;
  value: string;
  basis: string;
  amount: string;
  over: boolean;
}
export interface Preview {
  until: string;
  total: string;
  lines: ShareLine[];
}
export interface Settlement {
  id: string;
  number: number;
  doctor: { id: string; name: string };
  until: string;
  total: string;
  reversed: boolean;
  lines: ShareLine[];
}

export const KIND: Record<string, string> = {
  visit: 'كشف',
  lab: 'تحليل',
  imaging: 'أشعة',
  service: 'خدمة علاجية',
  operation: 'عملية جراحية',
};
export const ROLE: Record<string, string> = {
  surgeon: 'الجراح',
  assistant: 'جراح مساعد',
  anesthetist: 'طبيب التخدير',
  scrub_nurse: 'ممرض التعقيم',
  circulating_nurse: 'ممرض العمليات المتجول',
  technician: 'فني',
  other: 'عضو في الفريق',
};
export const ENTRY: Record<StatementItem['type'], string> = {
  settlement: 'تسوية مستحقات',
  payment: 'دفعة',
  bonus: 'مكافأة',
  deduction: 'خصم',
  opening: 'رصيد افتتاحي',
};
export const BASIS: Record<string, string> = { collected: 'من المحصّل', billed: 'من المفوتر' };

export const money = (v: string) => formatAmount(v, 2);

/** «50%» or «مبلغ 30». */
export const ruleText = (r: { mode: string; value: string }) =>
  r.mode === 'percent'
    ? `${r.value}%`
    : r.mode === 'fixed'
      ? `${tr('مبلغ')} ${money(r.value)}`
      : tr('إنهاء القاعدة');
