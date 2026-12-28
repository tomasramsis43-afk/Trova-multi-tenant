import { add } from '@trova/money';
import { describe, expect, it } from 'vitest';
import { lineTotal, maxPoints, priceSale, redeemPoints, type CartLine } from '../lib/pos/sale';

const line = (qty: string, unitPrice: string): CartLine => ({
  itemId: 'i',
  qty,
  unitPrice,
  taxCodeId: 't',
  taxRate: '15',
  priceIncludesTax: true,
});

describe('loyalty points', () => {
  it('leaves something to pay', () => {
    expect(maxPoints([line('1', '10')], 500, '0.1', 'SAR')).toBe(99);
    expect(maxPoints([line('1', '10')], 40, '0.1', 'SAR')).toBe(40);
    expect(maxPoints([line('1', '0.05')], 40, '0.1', 'SAR')).toBe(0);
  });

  it('spreads what points are worth over the lines exactly', () => {
    const lines = [line('1', '10'), line('1', '10'), line('1', '10')];
    const spent = redeemPoints(lines, 100, '0.1', 'SAR');
    expect(spent.map((l) => l.discount)).toEqual(['3.34', '3.33', '3.33']);
    expect(priceSale(spent, 'SAR').total).toBe('20');
  });

  it('never fails on any cart, and never pays more than the points are worth', () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let i = 0; i < 2000; i++) {
      const lines: CartLine[] = [1, 2, 3].slice(0, 1 + next(3)).map(() => ({
        ...line(String((1 + next(3000)) / 1000), String((1 + next(5000)) / 100)),
        ...(next(2) ? {} : { priceIncludesTax: undefined }),
      }));
      const pointValue = ['0.005', '0.01', '0.05', '1'][next(4)]!;
      const before = Number(add('0', ...lines.map((l) => lineTotal(l, 'SAR'))));
      const points = maxPoints(lines, 1_000_000, pointValue, 'SAR');
      if (!points) continue;
      const after = Number(priceSale(redeemPoints(lines, points, pointValue, 'SAR'), 'SAR').total);
      expect(after).toBeGreaterThan(0);
      expect(before - after).toBeLessThanOrEqual(points * Number(pointValue) + 0.03);
    }
  });
});
