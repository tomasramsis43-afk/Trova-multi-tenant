import { compare, div, mul, roundToCurrency, sub } from '@trova/money';

/** The value in the company's currency, rounded as the server rounds each line. */
export const toBase = (amount: string, rate: string, base: string) =>
  roundToCurrency(mul(amount, rate), base);

export const isRate = (v: string) => /^\d{1,10}(\.\d{1,10})?$/.test(v) && compare(v, '0') > 0;

const abs = (v: string) => v.replace(/^-/, '');

/**
 * How a typed rate compares with the last recorded one: more than a tenth away is worth a
 * word, and one that is close to its reciprocal was most likely typed the wrong way round.
 */
export function rateDoubt(typed: string, recorded: string): 'inverted' | 'far' | null {
  if (compare(abs(sub(typed, recorded)), mul(recorded, '0.1')) <= 0) return null;
  return compare(abs(sub(mul(typed, recorded), '1')), '0.2') <= 0 ? 'inverted' : 'far';
}

/**
 * The book value that paying `amount` of a foreign invoice settles, as the server works it
 * out: all that is left with the last part, else the same share of it.
 */
export function settledValue(open: string, fxOpen: string, amount: string, base: string): string {
  if (compare(amount, fxOpen) >= 0) return roundToCurrency(open, base);
  return roundToCurrency(div(mul(open, amount), fxOpen, 10), base);
}
