import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  add,
  allocate,
  compare,
  convert,
  div,
  MoneyError,
  round,
  roundToCurrency,
  sub,
  taxFromGross,
  taxFromNet,
  shareOf,
} from '../src/index.js';

describe('money basics', () => {
  it('adds without float error', () => {
    expect(add('0.1', '0.2')).toBe('0.3');
    expect(add('1250.5000', '-250.5000')).toBe('1000');
  });

  it('rejects non-decimal input, including JS-number-looking junk', () => {
    expect(() => add('1e3')).toThrow(MoneyError);
    expect(() => add('abc')).toThrow(MoneyError);
    expect(() => add('')).toThrow(MoneyError);
  });

  it('rounds half-up by default and half-even on request', () => {
    expect(round('2.345', 2)).toBe('2.35');
    expect(round('2.345', 2, 'half-even')).toBe('2.34');
    expect(round('-2.345', 2)).toBe('-2.35');
  });

  it('knows currency minor units', () => {
    expect(roundToCurrency('10.005', 'SAR')).toBe('10.01');
    expect(roundToCurrency('10.0005', 'KWD')).toBe('10.001');
    expect(() => roundToCurrency('1', 'XXX')).toThrow(MoneyError);
  });

  it('refuses division by zero and always takes a scale', () => {
    expect(div('10', '3', 4)).toBe('3.3333');
    expect(() => div('1', '0', 2)).toThrow(MoneyError);
  });

  it('converts with a rate', () => {
    expect(convert('100.00', '3.75', 'SAR')).toBe('375.00');
    expect(compare(sub('375.00', convert('100', '3.75', 'SAR')), '0')).toBe(0);
  });
});

describe('VAT', () => {
  it('Saudi 15% on net', () => {
    expect(taxFromNet('100.00', '0.15', 'SAR')).toEqual({
      net: '100.00',
      tax: '15.00',
      gross: '115.00',
    });
  });

  it('Egypt 14% from a tax-inclusive price keeps net + tax = gross', () => {
    const r = taxFromGross('114.00', '0.14', 'EGP');
    expect(r).toEqual({ net: '100.00', tax: '14.00', gross: '114.00' });
  });

  it('net + tax always equals gross for inclusive prices (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000_000 }),
        fc.constantFrom('0.15', '0.14', '0.05'),
        (cents, rate) => {
          const gross = (cents / 100).toFixed(2);
          const r = taxFromGross(gross, rate, 'SAR');
          return add(r.net, r.tax) === add(gross);
        },
      ),
    );
  });
});

describe('allocate', () => {
  it('splits 100 three ways without losing a cent', () => {
    expect(allocate('100.00', ['1', '1', '1'], 2)).toEqual(['33.34', '33.33', '33.33']);
  });

  it('handles negative totals', () => {
    const parts = allocate('-10.00', ['1', '2'], 2);
    expect(add(...parts)).toBe('-10');
  });

  it('parts always sum to the total (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        fc
          .array(fc.integer({ min: 0, max: 1000 }), { minLength: 1, maxLength: 12 })
          .filter((w) => w.some((x) => x > 0)),
        (cents, weights) => {
          const total = (cents / 100).toFixed(2);
          const parts = allocate(total, weights.map(String), 2);
          return add(...parts) === add(total) && parts.length === weights.length;
        },
      ),
    );
  });

  it('compares exact decimals', () => {
    expect(compare('10000.00', '10000')).toBe(0);
    expect(compare('0.1', '0.10000000000000001')).toBe(-1);
    expect(compare('-5', '-6')).toBe(1);
  });

  it('shares an amount over units taken bit by bit, down to the last cent', () => {
    const parts = ['0', '1', '2'].map((before) => shareOf('10', '3', before, '1', 2));
    expect(parts).toEqual(['3.33', '3.34', '3.33']);
    expect(shareOf('10', '3', '0', '3', 2)).toBe('10');
  });
});
