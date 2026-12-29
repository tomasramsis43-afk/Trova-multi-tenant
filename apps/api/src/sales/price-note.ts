import { BadRequestException, ConflictException } from '@nestjs/common';
import { add, compare, div, isZero, mul, round, sub } from '@trova/money';

/**
 * Credit notes and purchase returns come in two kinds: goods going back (a quantity), or a lower
 * price with the goods staying (an amount). A stored line of the second kind has no quantity.
 */
export interface NoteLineInput {
  invoiceLineNo: number;
  qty?: string;
  amount?: string;
}

/** Whether the whole document only lowers prices. One document is never both. */
export function isPriceOnly(lines: NoteLineInput[]): boolean {
  const priced = lines.filter((l) => l.amount !== undefined).length;
  if (priced && priced !== lines.length) {
    throw new BadRequestException({ code: 'MIXED_NOTE_LINES' });
  }
  return priced > 0;
}

/**
 * How a stored note line reads on a tax document. A price reduction is one of itself at the
 * amount taken off: an invoiced quantity cannot be zero.
 */
export function documentQuantity(
  qty: string,
  net: string,
  unitPrice: string,
): { qty: string; unitPrice: string } {
  return isZero(qty) ? { qty: '1', unitPrice: net } : { qty, unitPrice };
}

/** What posted notes already took off one invoice line. */
export interface Noted {
  qty: string;
  net: string;
  tax: string;
  /** Whether one of them lowered the price. */
  priced: boolean;
}

export const NOTHING_NOTED: Noted = { qty: '0', net: '0', tax: '0', priced: false };

type Amount = { toFixed(): string };

export function notedByLine(
  rows: { invoiceLineNo: number; qty: Amount; net: Amount; tax: Amount }[],
): Map<number, Noted> {
  const map = new Map<number, Noted>();
  for (const r of rows) {
    const was = map.get(r.invoiceLineNo) ?? NOTHING_NOTED;
    const qty = r.qty.toFixed();
    map.set(r.invoiceLineNo, {
      qty: add(was.qty, qty),
      net: add(was.net, r.net.toFixed()),
      tax: add(was.tax, r.tax.toFixed()),
      priced: was.priced || isZero(qty),
    });
  }
  return map;
}

/**
 * The net and tax of a price reduction of `amount`, which includes the tax when `inclusive`.
 * The tax follows the line's own, and taking all that is left takes it exactly.
 */
export function priceShare(input: {
  invoiceLineNo: number;
  amount: string;
  inclusive: boolean;
  line: { net: string; tax: string };
  left: { net: string; tax: string };
  scale: number;
}): { net: string; tax: string } {
  const { amount, inclusive, line, left, scale } = input;
  if (compare(amount, '0') <= 0 || compare(round(amount, scale), amount) !== 0) {
    throw new BadRequestException({ code: 'AMOUNT_INVALID' });
  }
  const remaining = inclusive ? add(left.net, left.tax) : left.net;
  if (compare(amount, remaining) > 0) {
    throw new ConflictException({
      code: 'PRICE_NOTE_EXCEEDS_LINE',
      invoiceLineNo: input.invoiceLineNo,
      remaining,
    });
  }
  if (compare(amount, remaining) === 0) return { net: left.net, tax: left.tax };
  const whole = inclusive ? add(line.net, line.tax) : line.net;
  let tax = isZero(whole) ? '0' : round(div(mul(amount, line.tax), whole, 10), scale);
  if (compare(tax, left.tax) > 0) tax = left.tax;
  if (!inclusive) return { net: amount, tax };
  const net = sub(amount, tax);
  return compare(net, left.net) > 0 ? { net: left.net, tax: sub(amount, left.net) } : { net, tax };
}
