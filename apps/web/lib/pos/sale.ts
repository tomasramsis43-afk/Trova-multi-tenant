import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';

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
}

export interface PricedLine {
  itemId: string;
  qty: string;
  unitPrice: string;
  discount?: string;
  taxCodeId: string;
  lotCode?: string;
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

/**
 * The same arithmetic as the server's invoice builder (sales-invoice.service.ts): each line's
 * net is rounded to the currency, tax is rounded per line, and the total is their sum. The
 * server refuses a sale whose total differs, so keep this in step with it.
 */
export function priceSale(lines: CartLine[], currency: string): PricedSale {
  if (lines.length === 0) throw new SaleError('EMPTY');
  const priced = lines.map((l): PricedLine => {
    if (compare(l.qty, '0') <= 0) throw new SaleError('QTY_INVALID');
    const discount = l.discount ?? '0';
    const gross = sub(mul(l.qty, l.unitPrice), discount);
    if (compare(gross, '0') < 0) throw new SaleError('DISCOUNT_TOO_LARGE');
    const net = roundToCurrency(gross, currency);
    const tax = roundToCurrency(mul(net, div(l.taxRate, '100', 5)), currency);
    return {
      itemId: l.itemId,
      qty: l.qty,
      unitPrice: l.unitPrice,
      ...(compare(discount, '0') > 0 ? { discount } : {}),
      taxCodeId: l.taxCodeId,
      ...(l.lotCode !== undefined ? { lotCode: l.lotCode } : {}),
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

/** A percentage off the whole sale, spread over the lines so each line's discount is exact. */
export function discountLines(lines: CartLine[], percent: string, currency: string): CartLine[] {
  if (compare(percent, '0') <= 0) return lines;
  return lines.map((l) => {
    const gross = mul(l.qty, l.unitPrice);
    const discount = roundToCurrency(mul(gross, div(percent, '100', 6)), currency);
    return { ...l, discount };
  });
}
