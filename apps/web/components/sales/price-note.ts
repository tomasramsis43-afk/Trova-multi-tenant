/**
 * The preview of a credit note or purchase return: what the server will work out
 * (apps/api/src/sales/price-note.ts). A note takes goods back (quantities) or only lowers the
 * price (amounts).
 */
import {
  add,
  compare,
  currencyDecimals,
  div,
  isZero,
  mul,
  round,
  shareOf,
  shareOfGross,
  sub,
} from '@trova/money';
import { isExactAmount } from './amounts';

/** What posted notes already took off one invoice line. */
export interface Noted {
  qty: string;
  net: string;
  tax: string;
  /** Whether one of them lowered the price. */
  priced: boolean;
}

export const NOTHING_NOTED: Noted = { qty: '0', net: '0', tax: '0', priced: false };

export function notedByLine(
  lines: { invoiceLineNo: number; qty: string; net: string; tax: string }[],
): Map<number, Noted> {
  const map = new Map<number, Noted>();
  for (const l of lines) {
    const was = map.get(l.invoiceLineNo) ?? NOTHING_NOTED;
    map.set(l.invoiceLineNo, {
      qty: add(was.qty, l.qty),
      net: add(was.net, l.net),
      tax: add(was.tax, l.tax),
      priced: was.priced || isZero(l.qty),
    });
  }
  return map;
}

interface Sold {
  qty: string;
  net: string;
  tax: string;
}

/**
 * The net and tax of `qty` units going back. After a price reduction they are a share of what is
 * left of the line, not of what it was sold for.
 */
export function returnedValue(
  line: Sold,
  noted: Noted,
  qty: string,
  currency: string,
  inclusive: boolean,
): { net: string; tax: string } {
  const scale = currencyDecimals(currency);
  const [whole, done, value] = noted.priced
    ? [
        sub(line.qty, noted.qty),
        '0',
        { net: sub(line.net, noted.net), tax: sub(line.tax, noted.tax) },
      ]
    : [line.qty, noted.qty, line];
  return inclusive
    ? shareOfGross(value, whole, done, qty, scale)
    : {
        net: shareOf(value.net, whole, done, qty, scale),
        tax: shareOf(value.tax, whole, done, qty, scale),
      };
}

/** What is left of a line's value: with the tax when its price was. */
export function valueLeft(line: Sold, noted: Noted, inclusive: boolean): string {
  const net = sub(line.net, noted.net);
  return inclusive ? add(net, sub(line.tax, noted.tax)) : net;
}

/** The net and tax of a price reduction of `amount`; null when it cannot be taken. */
export function reducedValue(
  line: Sold,
  noted: Noted,
  amount: string,
  currency: string,
  inclusive: boolean,
): { net: string; tax: string } | null {
  const left = valueLeft(line, noted, inclusive);
  if (!isExactAmount(amount, currency) || compare(amount, left) > 0) return null;
  const net = sub(line.net, noted.net);
  const tax = sub(line.tax, noted.tax);
  if (compare(amount, left) === 0) return { net, tax };
  const scale = currencyDecimals(currency);
  const whole = inclusive ? add(line.net, line.tax) : line.net;
  let part = isZero(whole) ? '0' : round(div(mul(amount, line.tax), whole, 10), scale);
  if (compare(part, tax) > 0) part = tax;
  if (!inclusive) return { net: amount, tax: part };
  const before = sub(amount, part);
  return compare(before, net) > 0 ? { net, tax: sub(amount, net) } : { net: before, tax: part };
}
