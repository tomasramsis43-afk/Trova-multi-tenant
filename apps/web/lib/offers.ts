import type { Offer } from '@trova/money';

export interface OfferRow {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  name: string;
  kind: Offer['kind'];
  minQty: string;
  percent: string | null;
  freeQty: string | null;
  startsOn: string;
  endsOn: string | null;
  isActive: boolean;
}

/** The offers running on a day, as the price arithmetic takes them. */
export function activeOffers(rows: OfferRow[], date: string): (itemId: string) => Offer[] {
  const on = rows.filter(
    (o) => o.isActive && o.startsOn <= date && (!o.endsOn || o.endsOn >= date),
  );
  return (itemId) => on.filter((o) => o.itemId === itemId);
}
