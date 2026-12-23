import { describe, expect, it } from 'vitest';
import { isSupportedCurrency, realizedFxLine, settledBase } from '../src/accounting/fx.js';

describe('settledBase', () => {
  it('splits a base balance so that the parts add up to it exactly', () => {
    // 100 foreign booked at 375.13, settled in three parts.
    let base = '375.13';
    let fx = '100';
    const parts = ['33.33', '33.33', '33.34'].map((amount) => {
      const part = settledBase(base, amount, fx, 'SAR');
      base = (Number(base) - Number(part)).toFixed(2);
      fx = (Number(fx) - Number(amount)).toFixed(2);
      return part;
    });
    expect(parts).toEqual(['125.03', '125.03', '125.07']);
  });

  it('takes everything left when everything is settled', () => {
    expect(settledBase('0.01', '5.00', '5', 'SAR')).toBe('0.01');
  });

  it('rounds to the base currency', () => {
    expect(settledBase('10', '1', '3', 'KWD')).toBe('3.333');
  });

  it('refuses more than is open, or nothing', () => {
    expect(() => settledBase('375.13', '100.01', '100', 'SAR')).toThrow(RangeError);
    expect(() => settledBase('375.13', '0', '100', 'SAR')).toThrow(RangeError);
  });
});

describe('realizedFxLine', () => {
  it('is a gain or a loss by which side of the books the money is on', () => {
    expect(realizedFxLine('a', 'receivable', '380', '375')).toMatchObject({ credit: '5' });
    expect(realizedFxLine('a', 'receivable', '370', '375')).toMatchObject({ debit: '5' });
    expect(realizedFxLine('a', 'payable', '380', '375')).toMatchObject({ debit: '5' });
    expect(realizedFxLine('a', 'payable', '370', '375')).toMatchObject({ credit: '5' });
    expect(realizedFxLine('a', 'payable', '375.00', '375')).toBeNull();
  });
});

describe('isSupportedCurrency', () => {
  it('knows only currencies with known minor units', () => {
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('JPY')).toBe(false);
    expect(isSupportedCurrency('constructor')).toBe(false);
  });
});
