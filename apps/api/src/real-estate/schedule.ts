// The instalment schedule shared by contracts (leases now; unit sales and school fees later).
import { add, compare, div, mul, roundToCurrency } from '@trova/money';

export const MAX_INSTALLMENTS = 600;

export interface ScheduleInput {
  start: Date;
  /** Length of the contract; a whole number of periods. */
  months: number;
  frequencyMonths: number;
  /** One period's amount in the first year. */
  amount: string;
  /** Raise applied to the amount at the start of each later year. */
  escalationPercent: string;
  currency: string;
}

export interface Planned {
  seq: number;
  dueDate: Date;
  periodFrom: Date;
  periodTo: Date;
  amount: string;
}

/** `n` months after `d`, on the same day or the month's last one. */
export function monthsAfter(d: Date, n: number): Date {
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d.getUTCDate(), last));
  return first;
}

/** Each period is paid in advance: it falls due on the day it starts. */
export function schedule(i: ScheduleInput): Planned[] {
  const count = i.months / i.frequencyMonths;
  if (!Number.isInteger(count) || count < 1 || count > MAX_INSTALLMENTS) return [];
  const factor = add('1', div(i.escalationPercent, '100', 6));
  const out: Planned[] = [];
  let yearly = i.amount;
  let year = 0;
  for (let n = 0; n < count; n += 1) {
    while (Math.floor((n * i.frequencyMonths) / 12) > year) {
      yearly = compare(i.escalationPercent, '0') > 0 ? mul(yearly, factor) : yearly;
      year += 1;
    }
    const from = monthsAfter(i.start, n * i.frequencyMonths);
    const to = new Date(monthsAfter(i.start, (n + 1) * i.frequencyMonths).getTime() - 86_400_000);
    out.push({
      seq: n + 1,
      dueDate: from,
      periodFrom: from,
      periodTo: to,
      amount: roundToCurrency(yearly, i.currency),
    });
  }
  return out;
}
