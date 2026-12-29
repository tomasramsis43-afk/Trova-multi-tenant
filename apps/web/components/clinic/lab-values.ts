import { compare } from '@trova/money';
import type { Bounds, ResultFlag } from './data';

export const FLAG: Record<ResultFlag, { text: string; tone: string }> = {
  normal: { text: 'طبيعي', tone: 'is-ok' },
  low: { text: 'منخفض', tone: 'is-warn' },
  high: { text: 'مرتفع', tone: 'is-warn' },
  critical_low: { text: 'منخفض حرج', tone: 'is-bad' },
  critical_high: { text: 'مرتفع حرج', tone: 'is-bad' },
  abnormal: { text: 'غير طبيعي', tone: 'is-warn' },
};

const NUMBER = /^([<>]?)\s*(-?\d{1,12}(?:\.\d{1,6})?)$/;

export const isNumberValue = (value: string): boolean => NUMBER.test(value.trim());

/**
 * The flag shown while typing, by the rules of apps/api/src/clinic/lab-flags.ts. The one kept
 * with the result is the server's.
 */
export function liveFlag(value: string, range: Bounds | null): ResultFlag | null {
  const m = value.trim().match(NUMBER);
  if (!m || !range) return null;
  const [, prefix, number] = m;
  const { low, high, criticalLow, criticalHigh } = range;
  const against = (bound: string) => compare(number!, bound);
  if (prefix === '<') {
    if (criticalLow !== null && against(criticalLow) <= 0) return 'critical_low';
    if (low !== null && against(low) <= 0) return 'low';
    return low === null && criticalLow === null && high !== null && against(high) <= 0
      ? 'normal'
      : null;
  }
  if (prefix === '>') {
    if (criticalHigh !== null && against(criticalHigh) >= 0) return 'critical_high';
    if (high !== null && against(high) >= 0) return 'high';
    return high === null && criticalHigh === null && low !== null && against(low) >= 0
      ? 'normal'
      : null;
  }
  if (criticalLow !== null && against(criticalLow) <= 0) return 'critical_low';
  if (criticalHigh !== null && against(criticalHigh) >= 0) return 'critical_high';
  if (low !== null && against(low) < 0) return 'low';
  if (high !== null && against(high) > 0) return 'high';
  return low === null && high === null ? null : 'normal';
}

/** "12 - 16", "حتى 5", or the normal wording of a text item. */
export function rangeText(
  r: { low: string | null; high: string | null; normalText: string | null },
  upTo: string,
  from: string,
): string {
  if (r.low !== null && r.high !== null) {
    // Isolated left to right: in an Arabic line the two numbers would change places.
    return `\u2066${r.low} - ${r.high}\u2069`;
  }
  if (r.high !== null) return `${upTo} ${r.high}`;
  if (r.low !== null) return `${from} ${r.low}`;
  return r.normalText ?? '';
}

export type AgeUnit = 'day' | 'month' | 'year';
const DAYS: Record<AgeUnit, number> = { day: 1, month: 30.4375, year: 365.25 };

export const toDays = (n: number, unit: AgeUnit): number => Math.round(n * DAYS[unit]);

/** The largest unit that says the same number of days. */
export function fromDays(days: number): { n: number; unit: AgeUnit } {
  for (const unit of ['year', 'month'] as const) {
    const n = Math.round(days / DAYS[unit]);
    if (n > 0 && toDays(n, unit) === days) return { n, unit };
  }
  return { n: days, unit: 'day' };
}

/** Whole years, or months or days for the very young. */
export function ageParts(days: number): { n: number; unit: AgeUnit } {
  if (days >= 730) return { n: Math.floor(days / DAYS.year), unit: 'year' };
  if (days >= 60) return { n: Math.floor(days / DAYS.month), unit: 'month' };
  return { n: days, unit: 'day' };
}
