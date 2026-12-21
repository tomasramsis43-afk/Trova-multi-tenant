import { normalize } from '../nav';
import type { CartLine } from './sale';

/** One sellable item as `GET /v1/pos/catalog` returns it. Prices are before tax. */
export interface CatalogItem {
  id: string;
  sku: string;
  barcode: string | null;
  nameAr: string;
  nameEn: string | null;
  baseUnit: string;
  unitPrice: string;
  taxCodeId: string;
  taxRate: string;
}

export interface CartItem {
  item: CatalogItem;
  qty: number;
}

export const toCartLines = (cart: CartItem[]): CartLine[] =>
  cart.map(({ item, qty }) => ({
    itemId: item.id,
    qty: String(qty),
    unitPrice: item.unitPrice,
    taxCodeId: item.taxCodeId,
    taxRate: item.taxRate,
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

export function filterCatalog(items: CatalogItem[], query: string): CatalogItem[] {
  const q = normalize(query);
  if (!q) return items;
  return items.filter((i) =>
    normalize([i.nameAr, i.nameEn ?? '', i.sku, i.barcode ?? ''].join(' ')).includes(q),
  );
}
