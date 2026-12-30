import { addDays, fmt, toDate } from '../accounting/dates.js';

export type Unit = 'day' | 'week' | 'month' | 'year';

export interface Rule {
  startsOn: string;
  every: number;
  unit: Unit;
  fromCompletion: boolean;
}

/** `count` units after `date`; a month end stays inside the month it lands in. */
export function after(date: string, count: number, unit: Unit): string {
  const d = toDate(date);
  if (unit === 'day' || unit === 'week') {
    return fmt(addDays(d, unit === 'week' ? count * 7 : count));
  }
  const months = d.getUTCMonth() + (unit === 'year' ? count * 12 : count);
  const year = d.getUTCFullYear();
  const last = new Date(Date.UTC(year, months + 1, 0)).getUTCDate();
  return fmt(new Date(Date.UTC(year, months, Math.min(d.getUTCDate(), last))));
}

/**
 * The due date that follows the one of `planDue`, which was looked after on `doneOn`.
 * From completion it counts from that day; otherwise it is the next date of the fixed
 * calendar, each counted from the start so that month ends do not drift.
 */
export function nextDue(rule: Rule, planDue: string, doneOn: string): string {
  if (rule.fromCompletion) return after(doneOn, rule.every, rule.unit);
  const past = planDue > doneOn ? planDue : doneOn;
  let next = rule.startsOn;
  for (let k = 1; next <= past; k += 1) next = after(rule.startsOn, k * rule.every, rule.unit);
  return next;
}
