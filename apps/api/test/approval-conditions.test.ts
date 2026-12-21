import { describe, expect, it } from 'vitest';
import { matches } from '../src/approvals/conditions.js';

const BR = '0190f3c4-1111-7000-8000-000000000001';

describe('approval conditions', () => {
  it('compares amounts as exact decimals', () => {
    const over10k = [{ field: 'amount', op: 'gte', value: '10000' }] as const;
    expect(matches([...over10k], { amount: '10000.00' })).toBe(true);
    expect(matches([...over10k], { amount: '9999.999' })).toBe(false);
    expect(matches([...over10k], {})).toBe(false);
  });

  it('needs every condition to hold, and no conditions means always', () => {
    const c = [
      { field: 'amount' as const, op: 'lt' as const, value: '500' },
      { field: 'branchId' as const, op: 'in' as const, value: [BR] },
    ];
    expect(matches(c, { amount: '100', branchId: BR })).toBe(true);
    expect(matches(c, { amount: '100' })).toBe(false);
    expect(matches([], {})).toBe(true);
  });
});
