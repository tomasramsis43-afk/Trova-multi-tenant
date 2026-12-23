import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';

export const QTY = /^\d{1,12}(\.\d{1,4})?$/;
export const PRICE = /^\d{1,12}(\.\d{1,6})?$/;
export const MONEY = /^\d{1,14}(\.\d{1,6})?$/;

/** Above zero and with no more decimals than the currency has (receipt.service.ts). */
export function isExactAmount(v: string, currency: string): boolean {
  return MONEY.test(v) && compare(v, '0') > 0 && compare(v, roundToCurrency(v, currency)) === 0;
}

/**
 * The part of a sold line's amount that a return of `qty` takes back, after `before` was
 * already returned: the same rounding as credit-note.service.ts.
 */
export function returnShare(
  amount: string,
  soldQty: string,
  before: string,
  qty: string,
  currency: string,
): string {
  const upTo = (q: string) => roundToCurrency(div(mul(amount, q), soldQty, 10), currency);
  return sub(upTo(add(before, qty)), upTo(before));
}
