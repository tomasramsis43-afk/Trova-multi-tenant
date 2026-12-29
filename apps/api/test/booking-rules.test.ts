import { describe, expect, it } from 'vitest';
import {
  canMove,
  clashes,
  fitsHours,
  freeStarts,
  isAway,
  periodsOverlap,
  weekdayOf,
} from '../src/booking/rules.js';

describe('booking rules', () => {
  it('lets a visit go forward and undoes only a mistaken step', () => {
    expect(canMove('booked', 'arrived')).toBe(true);
    expect(canMove('arrived', 'in_room')).toBe(true);
    expect(canMove('in_room', 'done')).toBe(true);
    expect(canMove('arrived', 'booked')).toBe(true);
    expect(canMove('booked', 'done')).toBe(false);
    expect(canMove('done', 'in_room')).toBe(false);
    expect(canMove('cancelled', 'booked')).toBe(false);
  });

  it('sees overlapping times, not touching ones', () => {
    const taken = [{ startMinute: 600, duration: 20 }];
    expect(clashes({ startMinute: 600, duration: 20 }, taken)).toBe(true);
    expect(clashes({ startMinute: 590, duration: 20 }, taken)).toBe(true);
    expect(clashes({ startMinute: 620, duration: 20 }, taken)).toBe(false);
    expect(clashes({ startMinute: 580, duration: 20 }, taken)).toBe(false);
  });

  it('counts Sunday as day zero', () => {
    expect(weekdayOf(new Date('2027-01-03T00:00:00Z'))).toBe(0);
    expect(weekdayOf(new Date('2027-01-09T00:00:00Z'))).toBe(6);
  });

  it('finds periods of one day that overlap, not ones that touch', () => {
    const at = (weekday: number, startMinute: number, endMinute: number) => ({
      weekday,
      startMinute,
      endMinute,
    });
    expect(periodsOverlap([at(1, 540, 600), at(1, 600, 660), at(2, 540, 660)])).toBe(false);
    expect(periodsOverlap([at(1, 540, 600), at(1, 599, 660)])).toBe(true);
  });

  it('wants a whole appointment inside one period', () => {
    const periods = [
      { startMinute: 540, endMinute: 600 },
      { startMinute: 600, endMinute: 660 },
    ];
    expect(fitsHours(periods, { startMinute: 580, duration: 20 })).toBe(true);
    expect(fitsHours(periods, { startMinute: 590, duration: 20 })).toBe(false);
    expect(fitsHours([], { startMinute: 540, duration: 20 })).toBe(false);
  });

  it('keeps a walk-in out for a whole day away only', () => {
    const part = { startMinute: 600, endMinute: 660 };
    expect(isAway([part], null)).toBe(false);
    expect(isAway([{ startMinute: null, endMinute: null }], null)).toBe(true);
    expect(isAway([part], { startMinute: 590, duration: 20 })).toBe(true);
    expect(isAway([part], { startMinute: 580, duration: 20 })).toBe(false);
    expect(isAway([part], { startMinute: 660, duration: 20 })).toBe(false);
  });

  it('offers no time that is taken, away or already past', () => {
    const starts = freeStarts({
      periods: [{ startMinute: 540, endMinute: 650 }],
      step: 20,
      duration: 20,
      taken: [{ startMinute: 580, duration: 20 }],
      absences: [{ startMinute: 600, endMinute: 620 }],
      from: 541,
    });
    // 540 is past, 580 taken, 600 away, and 640 would run over the end.
    expect(starts).toEqual([560, 620]);
  });
});
