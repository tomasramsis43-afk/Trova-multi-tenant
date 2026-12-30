import { describe, expect, it } from 'vitest';
import { afterCheck } from '../src/clinic/device-dates.js';
import { doseState, dueDate, pastChildhood, tooClose } from '../src/clinic/vaccine-dates.js';

const rule = (doseNo: number, dueAge: number, dueUnit: string, minIntervalDays = 28) => ({
  doseNo,
  dueAge,
  dueUnit,
  minIntervalDays,
});

describe('vaccine due dates', () => {
  it('counts age in days or months, and keeps the interval after a late dose', () => {
    expect(dueDate('2026-01-31', rule(1, 1, 'month'), [])).toBe('2026-02-28');
    expect(dueDate('2026-01-01', rule(1, 10, 'day'), [])).toBe('2026-01-11');
    const late = [{ doseNo: 1, givenOn: '2026-05-01' }];
    expect(dueDate('2026-01-01', rule(2, 4, 'month'), late)).toBe('2026-05-29');
    expect(dueDate('2026-01-01', rule(2, 12, 'month'), late)).toBe('2027-01-01');
  });

  it('keeps the minimum interval both ways, with or without a birth date', () => {
    const rules = [rule(1, 2, 'month'), rule(2, 4, 'month')];
    const first = [{ doseNo: 1, givenOn: '2026-05-01' }];
    const second = [{ doseNo: 2, givenOn: '2026-05-10' }];
    expect(tooClose({ doseNo: 2, givenOn: '2026-05-10' }, rules, first, null)).toBe(true);
    expect(tooClose({ doseNo: 2, givenOn: '2026-05-29' }, rules, first, null)).toBe(false);
    expect(tooClose({ doseNo: 1, givenOn: '2026-05-01' }, rules, second, null)).toBe(true);
    expect(tooClose({ doseNo: 1, givenOn: '2026-04-12' }, rules, second, null)).toBe(false);
  });

  it('drops childhood doses for a grown patient only', () => {
    const today = '2026-06-30';
    expect(pastChildhood('2000-01-01', rule(1, 2, 'month'), today)).toBe(true);
    expect(pastChildhood('2000-01-01', rule(1, 600, 'month'), today)).toBe(false);
    expect(pastChildhood('2020-01-01', rule(1, 2, 'month'), today)).toBe(false);
  });

  it('tells late from due and coming', () => {
    const today = '2026-06-30';
    expect(doseState('2026-05-30', today)).toBe('overdue');
    expect(doseState('2026-05-31', today)).toBe('due');
    expect(doseState(today, today)).toBe('due');
    expect(doseState('2026-07-30', today)).toBe('upcoming');
    expect(doseState('2026-07-31', today)).toBe('later');
  });
});

describe('device check dates', () => {
  const plan = { nextDue: '2026-03-01', lastDone: '2025-09-01', intervalDays: 180 };

  it('moves only on a pass no older than the last one', () => {
    expect(afterCheck(plan, '2026-02-01', true)).toMatchObject({
      nextDue: '2026-07-31',
      lastDone: '2026-02-01',
    });
    expect(afterCheck(plan, '2026-02-01', false)).toBe(plan);
    expect(afterCheck(plan, '2025-08-01', true)).toBe(plan);
  });
});
