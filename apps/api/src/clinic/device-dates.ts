import { addDays, fmt, toDate } from '../accounting/dates.js';

export interface Due {
  nextDue: string;
  lastDone: string | null;
  intervalDays: number;
}

/**
 * The plan's dates after a check. A passing one moves the next date an interval on from that
 * day. A failed one moves nothing: the check is still owed. Neither does a pass older than the
 * last one, entered late.
 */
export function afterCheck(plan: Due, day: string, passed: boolean): Due {
  if (!passed || (plan.lastDone !== null && day < plan.lastDone)) return plan;
  return { ...plan, lastDone: day, nextDue: fmt(addDays(toDate(day), plan.intervalDays)) };
}
