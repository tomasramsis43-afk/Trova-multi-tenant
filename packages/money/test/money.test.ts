import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  add,
  allocate,
  compare,
  convert,
  div,
  MoneyError,
  mul,
  round,
  roundToCurrency,
  sub,
  taxFromGross,
  taxFromNet,
  shareOf,
  shareOfGross,
  splitGrossLine,
  offerDiscount,
  offerDiscounts,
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

describe('prices with the tax inside', () => {
  it('charges a price that no price before tax can reach', () => {
    const l = splitGrossLine('1', '10', '0', '15', 'SAR');
    expect(l).toEqual({
      net: '8.70',
      tax: '1.30',
      gross: '10.00',
      unitPrice: '8.695652',
      discount: '0',
    });
    expect(taxFromNet(l.unitPrice, '0.15', 'SAR').gross).toBe('10.01');
  });

  it('adds up for every price, quantity and discount, at both rates', () => {
    for (const rate of ['15', '14', '5', '0']) {
      for (let cents = 1; cents <= 2500; cents += 7) {
        const price = (cents / 100).toFixed(2);
        for (const qty of ['1', '2', '3', '7', '1.25']) {
          for (const pct of ['0', '0.1', '0.033']) {
            const off = roundToCurrency(mul(mul(qty, price), pct), 'SAR');
            const l = splitGrossLine(qty, price, off, rate, 'SAR');
            expect(l.gross).toBe(roundToCurrency(sub(mul(qty, price), off), 'SAR'));
            expect(compare(add(l.net, l.tax), l.gross)).toBe(0);
            // The tax authority allows one cent a line between the tax and net times rate.
            const byRate = roundToCurrency(mul(l.net, div(rate, '100', 5)), 'SAR');
            expect(Math.abs(Number(sub(l.tax, byRate)))).toBeLessThanOrEqual(0.01);
          }
        }
      }
    }
  });

  it('gives back what was paid, unit by unit, never a cent more', () => {
    const line = splitGrossLine('2', '10', '0', '15', 'SAR');
    // Net and tax on their own: 8.70 + 1.31.
    expect(add(shareOf(line.net, '2', '0', '1', 2), shareOf(line.tax, '2', '0', '1', 2))).toBe(
      '10.01',
    );
    for (let cents = 5; cents <= 3000; cents += 13) {
      for (const units of [2, 3, 6]) {
        const sold = splitGrossLine(String(units), (cents / 100).toFixed(2), '0', '15', 'SAR');
        let net = '0';
        let tax = '0';
        for (let i = 0; i < units; i++) {
          const part = shareOfGross(sold, String(units), String(i), '1', 2);
          expect(compare(add(part.net, part.tax), (cents / 100).toFixed(2))).toBe(0);
          net = add(net, part.net);
          tax = add(tax, part.tax);
        }
        expect(compare(net, sold.net)).toBe(0);
        expect(compare(tax, sold.tax)).toBe(0);
      }
    }
  });
});

describe('offerDiscount', () => {
  it('takes the best offer, gives a bonus as money off and never more than the line', () => {
    const percent = { kind: 'percent' as const, minQty: '10', percent: '5' };
    const bonus = { kind: 'bonus' as const, minQty: '10', freeQty: '1' };
    expect(Number(offerDiscount([percent], '9', '10', 'SAR'))).toBe(0);
    expect(Number(offerDiscount([percent], '10', '10', 'SAR'))).toBe(5);
    expect(Number(offerDiscount([percent, bonus], '22', '10', 'SAR'))).toBe(20);
    expect(Number(offerDiscount([bonus], '10', '10', 'SAR'))).toBe(0);
    expect(Number(offerDiscount([{ ...percent, percent: '200' }], '10', '10', 'SAR'))).toBe(100);
  });
});

describe('offerDiscounts', () => {
  it('counts an item split over lines and never goes past a line', () => {
    const bonus = () => [{ kind: 'bonus' as const, minQty: '2', freeQty: '1' }];
    const split = offerDiscounts(
      [
        { itemId: 'a', qty: '2', unitPrice: '10' },
        { itemId: 'a', qty: '1', unitPrice: '10' },
      ],
      bonus,
      'SAR',
    );
    expect(split.reduce((s, v) => s + Number(v), 0)).toBe(10);
    const all = () => [{ kind: 'percent' as const, minQty: '1', percent: '100' }];
    const [off] = offerDiscounts([{ itemId: 'a', qty: '1', unitPrice: '8.695652' }], all, 'SAR');
    expect(Number(off)).toBeLessThanOrEqual(8.695652);
  });
});
