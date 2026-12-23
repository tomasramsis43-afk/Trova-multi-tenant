import { tr } from './i18n';
// Numbers and dates as the design shows them: Latin digits, Gregorian dates (owner's decision).

const CURRENCY_AR: Record<string, string> = { SAR: 'ر.س', EGP: 'ج.م', USD: '$', EUR: '€' };

export function currencyLabel(code: string): string {
  return tr(CURRENCY_AR[code] ?? code);
}

/** For what stays Arabic whatever the screen's language: print and customer messages. */
export function currencyLabelAr(code: string): string {
  return CURRENCY_AR[code] ?? code;
}

/**
 * Formats a decimal string from the API (money is never a JS number) with
 * thousands separators and a fixed number of decimals. Rounds half away from zero.
 */
export function formatAmount(value: string, decimals = 2): string {
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) return value;
  const neg = m[1] === '-';
  let int = m[2]!.replace(/^0+(?=\d)/, '');
  let frac = (m[3] ?? '').padEnd(decimals + 1, '0');
  const roundUp = Number(frac[decimals]) >= 5;
  frac = frac.slice(0, decimals);
  if (roundUp) {
    const digits = (int + frac).split('').map(Number);
    let i = digits.length - 1;
    while (i >= 0) {
      if (digits[i] === 9) {
        digits[i] = 0;
        i -= 1;
      } else {
        digits[i]! += 1;
        break;
      }
    }
    if (i < 0) digits.unshift(1);
    const all = digits.join('');
    int = all.slice(0, all.length - decimals) || '0';
    frac = all.slice(all.length - decimals);
  }
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const isZero = /^[0,]*$/.test(grouped) && /^0*$/.test(frac);
  return `${neg && !isZero ? '-' : ''}${grouped}${decimals > 0 ? `.${frac}` : ''}`;
}

/** 2026-12-20 or a Date -> 20/12/2026 */
export function formatDate(value: string | Date | null | undefined): string {
  if (!value) return '';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** Date and local time for activity lists: 20/12/2026 14:05 */
export function formatDateTime(value: string | Date | null | undefined): string {
  if (!value) return '';
  const d = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()} ${hh}:${mi}`;
}

/** Whole days from now until a moment, never below zero. */
export function daysUntil(value: string | Date, now = new Date()): number {
  const d = typeof value === 'string' ? new Date(value) : value;
  return Math.max(0, Math.ceil((d.getTime() - now.getTime()) / 86_400_000));
}

/** "بعد 3 أيام" style counts with Arabic number agreement. */
export function daysText(n: number): string {
  if (n === 0) return tr('اليوم');
  if (n === 1) return tr('يوم واحد');
  if (n === 2) return tr('يومان');
  if (n >= 3 && n <= 10) return tr('{n} أيام', { n });
  return tr('{n} يومًا', { n });
}
