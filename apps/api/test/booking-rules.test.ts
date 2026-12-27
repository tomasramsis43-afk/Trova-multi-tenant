import { describe, expect, it } from 'vitest';
import { canMove, clashes } from '../src/booking/rules.js';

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
});
