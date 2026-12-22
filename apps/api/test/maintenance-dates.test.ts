import { describe, expect, it } from 'vitest';
import { nextDue, type Rule, type Unit } from '../src/maintenance/plan-dates.js';

const rule = (unit: Unit, every: number, startsOn: string, fromCompletion: boolean): Rule => ({
  startsOn,
  every,
  unit,
  fromCompletion,
});

describe('nextDue counting from completion', () => {
  it.each([
    ['day', 10, '2026-12-25', '2027-01-04'],
    ['week', 2, '2026-03-01', '2026-03-15'],
    ['month', 1, '2026-01-31', '2026-02-28'],
    ['month', 1, '2028-01-31', '2028-02-29'],
    ['month', 13, '2026-11-15', '2027-12-15'],
    ['year', 1, '2028-02-29', '2029-02-28'],
  ] as const)('%s x %i after %s is %s', (unit, every, done, next) => {
    expect(nextDue(rule(unit, every, '2020-01-01', true), '2020-01-01', done)).toBe(next);
  });
});

describe('nextDue on a fixed calendar', () => {
  const monthly = rule('month', 1, '2026-01-31', false);

  it('does not drift after a short month', () => {
    expect(nextDue(monthly, '2026-01-31', '2026-01-31')).toBe('2026-02-28');
    expect(nextDue(monthly, '2026-02-28', '2026-02-28')).toBe('2026-03-31');
  });

  it('ignores the day it was done while that is before the next date', () => {
    expect(nextDue(monthly, '2026-03-31', '2026-04-02')).toBe('2026-04-30');
  });

  it('skips the dates that went by before it was done', () => {
    expect(nextDue(monthly, '2026-01-31', '2026-05-10')).toBe('2026-05-31');
    // Done on a date of the calendar: that one is looked after.
    expect(nextDue(monthly, '2026-01-31', '2026-05-31')).toBe('2026-06-30');
  });

  it('goes past the date it was for when done early', () => {
    expect(nextDue(monthly, '2026-03-31', '2026-03-01')).toBe('2026-04-30');
  });

  it('returns the start while it is still ahead', () => {
    expect(nextDue(rule('week', 1, '2030-01-01', false), '2026-01-01', '2026-01-02')).toBe(
      '2030-01-01',
    );
  });
});
