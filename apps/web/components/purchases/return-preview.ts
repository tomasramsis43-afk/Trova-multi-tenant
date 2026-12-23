import { add, div, mul, roundToCurrency, sub } from '@trova/money';

/**
 * The part of a line's amount that belongs to `qty`, after `before` was already returned.
 * The same steps as the server: rounding the running total.
 */
export function share(
  amount: string,
  bought: string,
  before: string,
  qty: string,
  currency: string,
): string {
  const upTo = (q: string) => roundToCurrency(div(mul(amount, q), bought, 10), currency);
  return sub(upTo(add(before, qty)), upTo(before));
}
