import { mul, div, roundToCurrency, sub } from '@trova/money';

/**
 * One document line's net and tax, rounded the way invoices are. Anything that quotes a price
 * before the invoice exists (the online shop) uses this too, so the two never differ.
 * `rate` is a percentage. A negative net means the discount is larger than the line.
 */
export function lineAmounts(
  qty: string,
  unitPrice: string,
  discount: string,
  rate: string,
  currency: string,
): { gross: string; net: string; tax: string } {
  const gross = sub(mul(qty, unitPrice), discount);
  const net = roundToCurrency(gross, currency);
  return { gross, net, tax: roundToCurrency(mul(net, div(rate, '100', 5)), currency) };
}
