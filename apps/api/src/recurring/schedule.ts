import { addDays, fmt, toDate } from '../accounting/dates.js';

export const FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;
export type Frequency = (typeof FREQUENCIES)[number];

/** The dates a template may start and end on, and the most steps any walk over them takes. */
export const LAST_DATE = '2100-12-31';
export const YEARS_BACK = 2;
export const MAX_STEPS = 10_000;

const MONTHS = { monthly: 1, quarterly: 3, yearly: 12 } as const;

/**
 * The k-th due date (from 0), always counted from the start date so that month ends do not
 * drift: a start on the 31st falls on the last day of a shorter month and on the 31st again.
 */
export function dueDate(start: string, frequency: Frequency, k: number): string {
  const d = toDate(start);
  if (frequency === 'weekly') return fmt(addDays(d, 7 * k));
  const month = d.getUTCMonth() + MONTHS[frequency] * k;
  const year = d.getUTCFullYear();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return fmt(new Date(Date.UTC(year, month, Math.min(d.getUTCDate(), last))));
}

/** The first index, from `from` on, whose date passes `ok`. */
export function firstIndex(
  start: string,
  frequency: Frequency,
  ok: (date: string) => boolean,
  from = 0,
): number {
  for (let k = from; k < from + MAX_STEPS; k += 1) {
    if (ok(dueDate(start, frequency, k))) return k;
  }
  throw new RangeError('No due date within reach');
}
