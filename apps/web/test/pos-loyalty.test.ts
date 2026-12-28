import { describe, expect, it } from 'vitest';
import { maxPoints, priceSale, redeemPoints, type CartLine } from '../lib/pos/sale';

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
    expect(maxPoints([line('1', '10')], 500, '0.1')).toBe(99);
    expect(maxPoints([line('1', '10')], 40, '0.1')).toBe(40);
    expect(maxPoints([line('1', '0.05')], 40, '0.1')).toBe(0);
  });

  it('spreads what points are worth over the lines exactly', () => {
    const lines = [line('1', '10'), line('1', '10'), line('1', '10')];
    const spent = redeemPoints(lines, 100, '0.1', 'SAR');
    expect(spent.map((l) => l.discount)).toEqual(['3.33', '3.34', '3.33']);
    expect(priceSale(spent, 'SAR').total).toBe('20');
  });
});
