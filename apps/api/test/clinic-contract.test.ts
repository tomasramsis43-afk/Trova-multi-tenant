import { describe, expect, it } from 'vitest';
import { billOf, priceLine, type KindRate } from '../src/clinic/contract.js';

const rate = (r: Partial<KindRate> = {}): KindRate => ({
  discountPercent: '0',
  covered: true,
  copayPercent: null,
  needsApproval: false,
  ...r,
});

describe('contract prices', () => {
  it('leaves a line at list price and covered when the contract says nothing', () => {
    expect(priceLine('100', undefined, undefined, 'SAR')).toEqual({
      list: '100.00',
      price: '100.00',
      covered: true,
      copayPercent: null,
      needsApproval: false,
    });
  });

  it('takes the discount of the kind, rounded to the currency', () => {
    const twelve = rate({ discountPercent: '12.5' });
    expect(priceLine('99.99', twelve, undefined, 'SAR').price).toBe('87.49');
    expect(priceLine('99.999', twelve, undefined, 'KWD').price).toBe('87.499');
  });

  it('lets a named row win, and either row ask for an approval', () => {
    const kind = rate({ discountPercent: '50', needsApproval: true, copayPercent: 10 });
    const fixed = priceLine(
      '100',
      kind,
      { price: '80', covered: true, needsApproval: false },
      'SAR',
    );
    expect(fixed).toMatchObject({ price: '80.00', needsApproval: true, copayPercent: 10 });
    // No fixed price: the kind's discount.
    expect(
      priceLine('100', kind, { price: null, covered: true, needsApproval: false }, 'SAR').price,
    ).toBe('50.00');
    // Named as covered although its kind is not.
    expect(
      priceLine(
        '100',
        rate({ covered: false }),
        { price: null, covered: true, needsApproval: true },
        'SAR',
      ),
    ).toMatchObject({ covered: true, price: '100.00', needsApproval: true });
  });

  it('keeps an excluded service at list price, with nothing to approve', () => {
    const out = priceLine(
      '100',
      rate({ discountPercent: '20', needsApproval: true }),
      { price: '10', covered: false, needsApproval: true },
      'SAR',
    );
    expect(out).toMatchObject({ covered: false, price: '100.00', needsApproval: false });
  });
});

describe('insured bill', () => {
  const line = (price: string, over: object = {}) => ({
    list: price,
    price,
    covered: true,
    copayPercent: null,
    needsApproval: false,
    ...over,
  });

  it('adds up to the last halala', () => {
    const b = billOf(
      [line('33.33'), line('33.33'), line('33.34'), line('12.05', { covered: false })],
      15,
      null,
      'SAR',
    );
    expect(b).toEqual({
      covered: '100.00',
      uncovered: '12.05',
      share: '15.00',
      billed: '85.00',
      patient: '27.05',
      uncoveredCount: 1,
    });
  });

  it("uses a kind's percent over the patient's, and caps the whole bill", () => {
    const lines = [line('100', { copayPercent: 50 }), line('200')];
    expect(billOf(lines, 10, null, 'SAR')).toMatchObject({ share: '70.00', billed: '230.00' });
    expect(billOf(lines, 10, '40', 'SAR')).toMatchObject({ share: '40.00', billed: '260.00' });
  });

  it('bills nothing to the insurer when nothing is covered', () => {
    expect(billOf([line('100', { covered: false })], 20, null, 'SAR')).toMatchObject({
      billed: '0.00',
      patient: '100.00',
    });
  });
});
