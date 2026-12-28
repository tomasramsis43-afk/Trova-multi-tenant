import { normalize } from '../nav';
import type { CartLine } from './sale';

/** One sellable item as `GET /v1/pos/catalog` returns it. `unitPrice` is before tax. */
export interface CatalogItem {
  id: string;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string | null;
  baseUnit: string;
  unitPrice: string;
  /** Set on an item priced with the tax inside: what the customer pays for one. */
  priceWithTax?: string;
  taxCodeId: string;
  taxRate: string;
  /** Absent in a catalogue saved before tracked items could be sold here. */
  tracking?: 'none' | 'batch' | 'serial';
  /** On a tracked item: what this till's warehouse held when the catalogue was fetched. */
  lots?: Lot[];
  category?: { id: string; nameAr: string; nameEn: string | null } | null;
  /** The company offers running when the catalogue was fetched. */
  offers?: import('@trova/money').Offer[];
}

export interface Lot {
  code: string;
  qty: string;
  /** YYYY-MM-DD */
  expiryDate: string | null;
}

export interface CartItem {
  item: CatalogItem;
  qty: number;
  /** The batch or serial number, on a tracked item. */
  lotCode?: string;
}

export const isTracked = (item: CatalogItem) => (item.tracking ?? 'none') !== 'none';

/** One line per item, and per batch or serial of it. */
export const lineKey = (l: CartItem) => `${l.item.id} ${l.lotCode ?? ''}`;

export const toCartLines = (cart: CartItem[]): CartLine[] =>
  cart.map(({ item, qty, lotCode }) => ({
    itemId: item.id,
    qty: String(qty),
    // The flag goes with such an item only: the server refuses a field it does not expect.
    ...(item.priceWithTax != null
      ? { unitPrice: item.priceWithTax, priceIncludesTax: true as const }
      : { unitPrice: item.unitPrice }),
    taxCodeId: item.taxCodeId,
    taxRate: item.taxRate,
    ...(lotCode !== undefined ? { lotCode } : {}),
  }));

/** An exact barcode or SKU, as a scanner types it. */
export function findByCode(items: CatalogItem[], code: string): CatalogItem | null {
  const c = code.trim().toLowerCase();
  if (!c) return null;
  return (
    items.find((i) => i.barcode?.toLowerCase() === c) ??
    items.find((i) => i.sku.toLowerCase() === c) ??
    null
  );
}

/** A serial number scanned on its own names both the item and the unit. */
export function findBySerial(
  items: CatalogItem[],
  code: string,
): { item: CatalogItem; lotCode: string } | null {
  const c = code.trim().toLowerCase();
  if (!c) return null;
  const found = items
    .filter((i) => i.tracking === 'serial')
    .flatMap((item) =>
      (item.lots ?? [])
        .filter((l) => l.code.toLowerCase() === c)
        .map((l) => ({ item, lotCode: l.code })),
    );
  return found.length === 1 ? found[0]! : null;
}

export function filterCatalog(items: CatalogItem[], query: string): CatalogItem[] {
  const q = normalize(query);
  if (!q) return items;
  return items.filter((i) =>
    normalize([i.nameAr, i.nameEn ?? '', i.sku, i.barcode ?? ''].join(' ')).includes(q),
  );
}
