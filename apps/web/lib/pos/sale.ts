import {
  add,
  compare,
  div,
  isZero,
  mul,
  offerDiscounts,
  offersRunning,
  roundToCurrency,
  splitGrossLine,
  sub,
  type Offer,
} from '@trova/money';

/** One line as the cashier rings it up. Tax is added on top of the net, as the server does. */
export interface CartLine {
  itemId: string;
  qty: string;
  unitPrice: string;
  discount?: string;
  taxCodeId: string;
  /** Percent, for example "15". */
  taxRate: string;
  lotCode?: string;
  /** `unitPrice` and `discount` are what the customer pays; the tax is taken out of them. */
  priceIncludesTax?: true;
}

export interface PricedLine {
  itemId: string;
  qty: string;
  unitPrice: string;
  discount?: string;
  taxCodeId: string;
  lotCode?: string;
  priceIncludesTax?: true;
  net: string;
  tax: string;
}

export interface PricedSale {
  lines: PricedLine[];
  net: string;
  tax: string;
  total: string;
}

export class SaleError extends Error {
  constructor(readonly code: 'EMPTY' | 'QTY_INVALID' | 'DISCOUNT_TOO_LARGE' | 'ZERO_VALUE') {
    super(code);
  }
}

type Amounts = Pick<CartLine, 'qty' | 'unitPrice' | 'discount' | 'taxRate' | 'priceIncludesTax'>;

function lineAmounts(l: Amounts, currency: string): { net: string; tax: string } {
  const discount = l.discount ?? '0';
  if (l.priceIncludesTax) {
    const { net, tax } = splitGrossLine(l.qty, l.unitPrice, discount, l.taxRate, currency);
    return { net, tax };
  }
  const net = roundToCurrency(sub(mul(l.qty, l.unitPrice), discount), currency);
  return { net, tax: roundToCurrency(mul(net, div(l.taxRate, '100', 5)), currency) };
}

/** What the customer pays for a line. */
export function lineTotal(l: Amounts, currency: string): string {
  const { net, tax } = lineAmounts(l, currency);
  return add(net, tax);
}

/**
 * The price of one unit as the customer pays it, which is the price every screen at the counter
 * shows. An item priced before tax gets its tax added here; only what is shown changes.
 */
export function shelfPrice(
  item: { priceWithTax?: string | null; unitPrice: string; taxRate?: string | null },
  currency: string,
): string {
  if (item.priceWithTax != null) return item.priceWithTax;
  if (item.taxRate == null) return item.unitPrice;
  return lineTotal({ qty: '1', unitPrice: item.unitPrice, taxRate: item.taxRate }, currency);
}

/**
 * The same arithmetic as the server's invoice builder (sales-invoice.service.ts): each line's
 * net is rounded to the currency, tax is rounded per line, and the total is their sum. A line
 * priced with the tax inside has it taken out instead, so its total is exactly what was asked. The
 * server refuses a sale whose total differs, so keep this in step with it.
 */
export function priceSale(lines: CartLine[], currency: string): PricedSale {
  if (lines.length === 0) throw new SaleError('EMPTY');
  const priced = lines.map((l): PricedLine => {
    if (compare(l.qty, '0') <= 0) throw new SaleError('QTY_INVALID');
    const discount = l.discount ?? '0';
    if (compare(sub(mul(l.qty, l.unitPrice), discount), '0') < 0) {
      throw new SaleError('DISCOUNT_TOO_LARGE');
    }
    const { net, tax } = lineAmounts(l, currency);
    return {
      itemId: l.itemId,
      qty: l.qty,
      unitPrice: l.unitPrice,
      ...(compare(discount, '0') > 0 ? { discount } : {}),
      taxCodeId: l.taxCodeId,
      ...(l.lotCode !== undefined ? { lotCode: l.lotCode } : {}),
      ...(l.priceIncludesTax ? { priceIncludesTax: true as const } : {}),
      net,
      tax,
    };
  });
  const net = add('0', ...priced.map((l) => l.net));
  const tax = add('0', ...priced.map((l) => l.tax));
  const total = add(net, tax);
  if (isZero(total)) throw new SaleError('ZERO_VALUE');
  return { lines: priced, net, tax, total };
}

/** Each line with what the best offer on its item takes off, as of this device's day. */
export function withOffers(
  lines: CartLine[],
  offers: (itemId: string) => readonly Offer[] | undefined,
  currency: string,
): CartLine[] {
  const day = new Date().toLocaleDateString('en-CA');
  const off = offerDiscounts(lines, (id) => offersRunning(offers(id) ?? [], day), currency);
  return lines.map((l, i) => (isZero(off[i]!) ? l : { ...l, discount: off[i] }));
}

/** A percentage off the whole sale, spread over the lines so each line's discount is exact. */
export function discountLines(lines: CartLine[], percent: string, currency: string): CartLine[] {
  if (compare(percent, '0') <= 0) return lines;
  return lines.map((l) => {
    // On what is left after an offer.
    const already = l.discount ?? '0';
    const gross = sub(mul(l.qty, l.unitPrice), already);
    const own = roundToCurrency(mul(gross, div(percent, '100', 6)), currency);
    const discount = isZero(already) ? own : add(already, own);
    return { ...l, discount };
  });
}

export interface Loyalty {
  earnRate: string;
  pointValue: string;
}

/** What a line is worth before points, in its own price basis. */
const lineBase = (l: CartLine) => sub(mul(l.qty, l.unitPrice), l.discount ?? '0');

/** The most points this sale can take, leaving something to pay. */
export function maxPoints(lines: CartLine[], balance: number, pointValue: string): number {
  const worth = Number(add('0', ...lines.map(lineBase)));
  const room = Math.ceil(Number((worth / Number(pointValue)).toFixed(6))) - 1;
  return Math.max(0, Math.min(balance, room));
}

/** Points as money off, spread over the lines by their worth; the parts add up exactly. */
export function redeemPoints(
  lines: CartLine[],
  points: number,
  pointValue: string,
  currency: string,
): CartLine[] {
  if (points <= 0) return lines;
  let left = roundToCurrency(mul(String(points), pointValue), currency);
  let worth = add('0', ...lines.map(lineBase));
  return lines.map((l) => {
    const base = lineBase(l);
    if (isZero(left) || isZero(base)) return l;
    let part =
      compare(base, worth) >= 0 ? left : roundToCurrency(div(mul(left, base), worth, 6), currency);
    if (compare(part, base) > 0) part = roundToCurrency(base, currency);
    left = sub(left, part);
    worth = sub(worth, base);
    return { ...l, discount: add(l.discount ?? '0', part) };
  });
}
