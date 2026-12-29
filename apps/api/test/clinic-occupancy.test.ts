import { describe, expect, it } from 'vitest';
import { absolute, overlaps, spanOf, type Timed } from '../src/clinic/occupancy.js';

const day = new Date('2031-03-10T00:00:00.000Z');
const at = (minute: number) => absolute(day, minute);
const op = (extra: Partial<Timed> = {}): Timed => ({
  status: 'scheduled',
  date: day,
  startMinute: 540,
  durationMinutes: 60,
  started: null,
  ended: null,
  ...extra,
});

describe('when an operation holds its room and people', () => {
  it('is the planned time until it starts, and nothing without a time', () => {
    expect(spanOf(op(), at(0))).toEqual({ from: at(540), to: at(600) });
    expect(spanOf(op({ startMinute: null }), at(0))).toBeNull();
    expect(spanOf(op({ durationMinutes: null }), at(0))).toBeNull();
  });

  it('lasts until now once it runs past its planned end, over midnight too', () => {
    const running = op({ status: 'in_progress', started: at(550) });
    expect(spanOf(running, at(560))).toEqual({ from: at(540), to: at(610) });
    expect(spanOf(running, at(1500))).toEqual({ from: at(540), to: at(1501) });
    // Started early: held from then.
    expect(spanOf(op({ status: 'in_progress', started: at(500) }), at(505))!.from).toBe(at(500));
  });

  it('is what actually happened once done', () => {
    const done = op({ status: 'done', started: at(600), ended: at(700) });
    expect(spanOf(done, at(0))).toEqual({ from: at(600), to: at(700) });
  });

  it('lets ends touch, unless the room needs cleaning', () => {
    const [a, b] = [spanOf(op(), 0)!, spanOf(op({ startMinute: 600 }), 0)!];
    expect(overlaps(a, b)).toBe(false);
    expect(overlaps(a, b, 1)).toBe(true);
    expect(overlaps(b, a, 1)).toBe(true);
  });
});
