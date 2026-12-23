import { add } from '@trova/money';
import { describe, expect, it } from 'vitest';
import { spreadDiscount } from '../lib/spread-discount';

const line = (qty: string, unitPrice: string, discount = '') => ({ qty, unitPrice, discount });

describe('spreadDiscount', () => {
  it('shares a discount by line value and adds up exactly', () => {
    const out = spreadDiscount([line('1', '10'), line('1', '10'), line('1', '10')], '10', 'SAR')!;
    expect(Number(add('0', ...out))).toBe(10);
    expect(out.every((d) => Number(d) > 3 && Number(d) < 3.4)).toBe(true);
  });

  it('takes a percentage of what is left after line discounts', () => {
    expect(spreadDiscount([line('2', '50', '20'), line('1', '20')], '10%', 'SAR')!.map(Number))
      // 80 and 20 are left: 8 and 2 more.
      .toEqual([28, 2]);
  });

  it('refuses more than the document is worth, and nonsense', () => {
    expect(spreadDiscount([line('1', '10')], '11', 'SAR')).toBeNull();
    expect(spreadDiscount([line('1', '10')], 'abc', 'SAR')).toBeNull();
    expect(spreadDiscount([line('1', '')], '1', 'SAR')).toBeNull();
    expect(spreadDiscount([line('1', '10', '5.')], '1', 'SAR')).toBeNull();
    expect(spreadDiscount([line('1', '10')], '100%', 'SAR')).toBeNull();
    expect(spreadDiscount([line('1', '10')], '١٠%', 'SAR')).toBeNull(); // digits are converted by the field
    expect(spreadDiscount([line('1', '10')], '10٪', 'SAR')!.map(Number)).toEqual([1]);
  });
});
