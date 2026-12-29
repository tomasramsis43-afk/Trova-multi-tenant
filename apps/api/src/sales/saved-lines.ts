import { packOf, type PackRow } from '../inventory/pack.js';
import type { InvoiceLineInput } from './sales-invoice.service.js';

type Dec = { toFixed(): string };

export type SavedLine = PackRow & {
  itemId: string;
  description: string | null;
  qty: Dec;
  unitPrice: Dec;
  discount: Dec;
  grossUnitPrice: Dec | null;
  grossDiscount: Dec | null;
  taxCodeId: string;
  lotCode: string | null;
};

/** A stored line as it was typed, to build a new document from. Pair it with `fromDocument`. */
export function savedLine(l: SavedLine): InvoiceLineInput {
  const pack = packOf(l);
  const gross = l.grossUnitPrice?.toFixed();
  return {
    itemId: l.itemId,
    description: l.description ?? undefined,
    ...(pack
      ? { pack: gross ? { ...pack, unitPrice: gross } : pack }
      : { qty: l.qty.toFixed(), unitPrice: gross ?? l.unitPrice.toFixed() }),
    ...(gross ? { priceIncludesTax: true as const } : {}),
    discount: (l.grossDiscount ?? l.discount).toFixed(),
    taxCodeId: l.taxCodeId,
    lotCode: l.lotCode ?? undefined,
  };
}
