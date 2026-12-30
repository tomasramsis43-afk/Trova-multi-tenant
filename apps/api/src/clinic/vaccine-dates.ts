import { addDays, fmt, toDate } from '../accounting/dates.js';
import { after } from '../maintenance/plan-dates.js';

export interface DoseRule {
  doseNo: number;
  dueAge: number;
  dueUnit: string;
  minIntervalDays: number | null;
}
export interface Given {
  doseNo: number;
  givenOn: string;
}
export type DoseState = 'given' | 'overdue' | 'due' | 'upcoming' | 'later';

/** A dose this many days past its date is shown as overdue rather than due. */
export const OVERDUE_DAYS = 30;
/** How far ahead a dose counts as coming up. */
export const UPCOMING_DAYS = 30;

const plus = (date: string, days: number) => fmt(addDays(toDate(date), days));

/** Past this age the childhood schedule is no longer owed. */
export const CHILD_YEARS = 18;

/** A grown patient and a dose the schedule places in childhood. */
export function pastChildhood(birth: string, rule: DoseRule, today: string): boolean {
  const grown = after(birth, CHILD_YEARS * 12, 'month');
  return grown <= today && dueDate(birth, rule, []) < grown;
}

/** The first day the schedule allows this dose: by age, and after the one before it. */
export function dueDate(birth: string, rule: DoseRule, given: Given[]): string {
  const byAge =
    rule.dueUnit === 'month' ? after(birth, rule.dueAge, 'month') : plus(birth, rule.dueAge);
  const before = given.find((g) => g.doseNo === rule.doseNo - 1);
  if (!before || rule.minIntervalDays === null) return byAge;
  const spaced = plus(before.givenOn, rule.minIntervalDays);
  return spaced > byAge ? spaced : byAge;
}

/**
 * Before its age (when the birth date is known), or closer than the minimum interval to the dose
 * before it or, when entered late, to the one after it.
 */
export function tooClose(
  at: { doseNo: number; givenOn: string },
  rules: DoseRule[],
  near: Given[],
  birth: string | null,
): boolean {
  const rule = rules.find((r) => r.doseNo === at.doseNo);
  const before = near.find((g) => g.doseNo === at.doseNo - 1);
  const next = near.find((g) => g.doseNo === at.doseNo + 1);
  const gap = rules.find((r) => r.doseNo === at.doseNo + 1)?.minIntervalDays;
  return (
    (!!rule && !!birth && at.givenOn < dueDate(birth, rule, [])) ||
    (!!before &&
      !!rule?.minIntervalDays &&
      at.givenOn < plus(before.givenOn, rule.minIntervalDays)) ||
    (!!next && !!gap && next.givenOn < plus(at.givenOn, gap))
  );
}

export function doseState(date: string, today: string): Exclude<DoseState, 'given'> {
  if (date > today) return date <= plus(today, UPCOMING_DAYS) ? 'upcoming' : 'later';
  return date < plus(today, -OVERDUE_DAYS) ? 'overdue' : 'due';
}
