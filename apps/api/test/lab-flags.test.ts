import { describe, expect, it } from 'vitest';
import {
  ageInDays,
  badBounds,
  flagOf,
  overlapping,
  pickRange,
  readValue,
  type Range,
} from '../src/clinic/lab-flags.js';

const range = (over: Partial<Range> = {}): Range => ({
  gender: null,
  minDays: null,
  maxDays: null,
  low: '12',
  high: '16',
  criticalLow: '7',
  criticalHigh: '20',
  ...over,
});
const flag = (value: string, r = range()) => flagOf(readValue(value)!, r);

describe('lab ranges', () => {
  it('counts age in days, and knows none without a birth date', () => {
    expect(ageInDays('2027-01-01', '2027-01-31')).toBe(30);
    expect(ageInDays(null, '2027-01-31')).toBeNull();
    expect(ageInDays('2027-02-01', '2027-01-31')).toBeNull();
  });

  it('picks by age, up to but not including the upper bound, and by gender first', () => {
    const child = range({ maxDays: 100 });
    const adult = range({ minDays: 100 });
    const at = (ageDays: number) => pickRange([child, adult], { gender: null, ageDays });
    expect(at(99)).toBe(child);
    expect(at(100)).toBe(adult);
    const anyone = range();
    const women = range({ gender: 'female' });
    expect(pickRange([anyone, women], { gender: 'female', ageDays: 1 })).toBe(women);
    expect(pickRange([anyone, women], { gender: 'male', ageDays: 1 })).toBe(anyone);
  });

  it('applies none when it depends on what is not known', () => {
    expect(pickRange([range({ minDays: 100 })], { gender: 'male', ageDays: null })).toBeNull();
    expect(pickRange([range({ gender: 'male' })], { gender: null, ageDays: 5 })).toBeNull();
    const anyone = range();
    expect(pickRange([anyone], { gender: null, ageDays: null })).toBe(anyone);
  });

  it('finds overlaps within one gender only', () => {
    expect(overlapping([range({ maxDays: 10 }), range({ minDays: 10 })])).toBe(false);
    expect(overlapping([range({ maxDays: 11 }), range({ minDays: 10 })])).toBe(true);
    expect(overlapping([range({ gender: 'male' }), range({ gender: 'female' })])).toBe(false);
  });

  it('refuses bounds the wrong way round or empty ones', () => {
    expect(badBounds(range())).toBe(false);
    expect(badBounds(range({ low: '17' }))).toBe(true);
    expect(badBounds(range({ criticalLow: '13' }))).toBe(true);
    expect(badBounds(range({ minDays: 5, maxDays: 5 }))).toBe(true);
    expect(badBounds(range({ low: null, high: null, criticalLow: null, criticalHigh: null }))).toBe(
      true,
    );
  });

  it('flags a value against the limits', () => {
    expect(flag('12')).toBe('normal');
    expect(flag('16')).toBe('normal');
    expect(flag('11.999999')).toBe('low');
    expect(flag('16.000001')).toBe('high');
    expect(flag('7')).toBe('critical_low');
    expect(flag('20')).toBe('critical_high');
  });

  it('reads a limit value only as far as it says', () => {
    expect(readValue('< 0.5')).toEqual({ prefix: '<', number: '0.5' });
    expect(readValue('1,5')).toBeNull();
    expect(flag('<5')).toBe('critical_low');
    expect(flag('<12')).toBe('low');
    expect(flag('<15')).toBeNull();
    expect(flag('>200')).toBe('critical_high');
    expect(flag('>17')).toBe('high');
    expect(flag('>13')).toBeNull();
    const ceiling = range({ low: null, criticalLow: null, high: '5', criticalHigh: null });
    expect(flag('<0.5', ceiling)).toBe('normal');
  });
});
