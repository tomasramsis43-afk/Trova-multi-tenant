import { add } from '@trova/money';
import { priceSale, SaleError } from '../../lib/pos/sale';
import type { OrderLine } from './data';

export interface BillLine {
  name: string;
  qty: number;
  net: string;
  tax: string;
  total: string;
}
export interface Bill {
  lines: BillLine[];
  net: string;
  tax: string;
  total: string;
}

const NOTHING: Bill = { lines: [], net: '0', tax: '0', total: '0' };

/** The units still to pay that the till offers: sent to the kitchen and not cancelled. */
export const payableQty = (l: OrderLine) =>
  l.status === 'new' || l.status === 'cancelled' ? 0 : l.qty - l.paidQty;
export const orderedQty = (l: OrderLine) => (l.status === 'cancelled' ? 0 : l.qty);

/**
 * The bill as the till will make it: one line per item (a priced option is its item), priced by
 * the same function. Null when something on it has lost its price.
 */
export function billOf(
  lines: OrderLine[],
  qtyOf: (l: OrderLine) => number,
  currency: string,
): Bill | null {
  const items = new Map<
    string,
    { name: string; qty: number; unitPrice: string; taxRate: string; priceIncludesTax?: true }
  >();
  for (const l of lines) {
    const qty = qtyOf(l);
    if (qty <= 0) continue;
    const parts = [
      {
        itemId: l.itemId,
        name: l.name,
        unitPrice: l.unitPrice,
        priceWithTax: l.priceWithTax,
        taxRate: l.taxRate,
      },
      ...l.options.flatMap((o) =>
        o.itemId
          ? [
              {
                itemId: o.itemId,
                name: o.name,
                unitPrice: o.unitPrice,
                priceWithTax: o.priceWithTax,
                taxRate: o.taxRate,
              },
            ]
          : [],
      ),
    ];
    for (const p of parts) {
      if (p.unitPrice == null || p.taxRate == null) return null;
      const same = items.get(p.itemId);
      if (same) same.qty += qty;
      else {
        items.set(p.itemId, {
          name: p.name,
          qty,
          taxRate: p.taxRate,
          // As the till takes it from its catalogue (lib/pos/cart.ts).
          ...(p.priceWithTax != null
            ? { unitPrice: p.priceWithTax, priceIncludesTax: true as const }
            : { unitPrice: p.unitPrice }),
        });
      }
    }
  }
  if (!items.size) return NOTHING;
  const list = [...items];
  try {
    const priced = priceSale(
      list.map(([itemId, i]) => ({
        itemId,
        qty: String(i.qty),
        unitPrice: i.unitPrice,
        taxCodeId: '',
        taxRate: i.taxRate,
        ...(i.priceIncludesTax ? { priceIncludesTax: true as const } : {}),
      })),
      currency,
    );
    return {
      lines: priced.lines.map((p, i) => ({
        name: list[i]![1].name,
        qty: list[i]![1].qty,
        net: p.net,
        tax: p.tax,
        total: add(p.net, p.tax),
      })),
      net: priced.net,
      tax: priced.tax,
      total: priced.total,
    };
  } catch (err) {
    if (err instanceof SaleError && err.code === 'ZERO_VALUE') return NOTHING;
    throw err;
  }
}
