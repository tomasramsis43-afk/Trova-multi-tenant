import { describe, expect, it } from 'vitest';
import { schedule, type Centre, type Job } from '../src/manufacturing/capacity.js';

const centre = (more: Partial<Centre> = {}): Centre => ({
  id: 'c',
  capacity: 120,
  workDays: [0, 1, 2, 3, 4],
  down: new Map(),
  ...more,
});
const job = (id: string, minutes: number, plannedDate = '2027-01-03'): Job => ({
  id,
  plannedDate,
  steps: [{ workCentreId: 'c', minutes }],
});

describe('finite-capacity schedule', () => {
  // 2027-01-03 is a Sunday.
  it('spills what does not fit into the next working day', () => {
    const r = schedule([centre()], [job('a', 100), job('b', 100)], '2027-01-03');
    expect(r.slots.get('a')).toEqual({ start: '2027-01-03', finish: '2027-01-03' });
    expect(r.slots.get('b')).toEqual({ start: '2027-01-03', finish: '2027-01-04' });
    expect(r.load.get('c|2027-01-03')).toBe(120);
    expect(r.load.get('c|2027-01-04')).toBe(80);
  });

  it('skips days off and the time the machine is stopped', () => {
    const down = new Map([['2027-01-07', 120]]);
    const r = schedule([centre({ down })], [job('a', 60, '2027-01-07')], '2027-01-03');
    // Thursday is stopped, Friday and Saturday are off.
    expect(r.slots.get('a')).toEqual({ start: '2027-01-10', finish: '2027-01-10' });
  });

  it('makes each step wait for the one before and leaves an unlimited centre unfilled', () => {
    const free = centre({ id: 'free', capacity: null });
    const r = schedule(
      [centre(), free],
      [
        {
          id: 'a',
          plannedDate: '2027-01-01',
          steps: [
            { workCentreId: 'c', minutes: 180 },
            { workCentreId: 'free', minutes: 999 },
          ],
        },
      ],
      '2027-01-03',
    );
    expect(r.slots.get('a')).toEqual({ start: '2027-01-03', finish: '2027-01-04' });
    expect(r.load.get('free|2027-01-04')).toBe(999);
  });

  it('says when there is no capacity at all', () => {
    const r = schedule([centre({ workDays: [] })], [job('a', 1)], '2027-01-03');
    expect(r.slots.get('a')).toEqual({ start: null, finish: null });
  });
});
