import { compare } from '@trova/money';
import { tr } from '../../lib/i18n';

/** Where a claim stands, in words; `open` is what is still owed on it, when known. */
export function claimState(
  status: string,
  open: string | null | undefined,
  money: (v: string) => string,
): { text: string; tone: string } {
  if (status === 'draft') return { text: tr('مسودة لم تُعتمد بعد'), tone: '' };
  if (status === 'pending_approval') return { text: tr('بانتظار الموافقة'), tone: 'is-warn' };
  if (status === 'rejected') return { text: tr('مرفوض'), tone: 'is-bad' };
  if (open === null || open === undefined) return { text: tr('معتمد'), tone: 'is-ok' };
  return compare(open, '0') > 0
    ? { text: tr('باقي على العميل {amount}', { amount: money(open) }), tone: 'is-warn' }
    : { text: tr('تم تحصيله'), tone: 'is-ok' };
}
