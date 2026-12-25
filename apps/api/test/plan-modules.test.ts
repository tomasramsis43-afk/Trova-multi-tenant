import { describe, expect, it } from 'vitest';
import { modulesFor } from '../src/billing/modules.js';

const PLAN = ['accounting', 'sales', 'pos', 'restaurant', 'projects'];

describe('modulesFor', () => {
  it("leaves out other lines of business's modules", () => {
    expect(modulesFor(PLAN, 'restaurant', [])).toEqual([
      'accounting',
      'sales',
      'pos',
      'restaurant',
    ]);
    expect(modulesFor(PLAN, 'clinic', [])).toEqual(['accounting', 'sales']);
  });

  it('keeps what the company already uses, but never more than the plan', () => {
    expect(modulesFor(PLAN, 'clinic', ['projects', 'shop'])).toEqual([
      'accounting',
      'sales',
      'projects',
    ]);
  });

  it('gives the whole plan without a known line of business', () => {
    for (const sector of [null, 'ورشة نجارة', 'constructor', 'other'])
      expect(modulesFor(PLAN, sector, [])).toEqual(PLAN);
  });
});
