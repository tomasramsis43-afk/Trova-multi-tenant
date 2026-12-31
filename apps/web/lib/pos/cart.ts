import { normalize } from '../nav';
import type { CartLine } from './sale';

/** One sellable item as `GET /v1/pos/catalog` returns it. `unitPrice` is before tax. */
export interface CatalogItem {
  id: string;
  sku: string;
  barcode: string | null;
  /** Further barcodes of the same item. */
  barcodes?: string[];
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
  /** On one size and colour of a model: the model, so the till shows it as one tile. */
  style?: ModelStyle;
  size?: string | null;
  color?: string | null;
  /** The company offers running when the catalogue was fetched. */
  offers?: import('@trova/money').Offer[];
  /** A medicine's details (pharmacy). `key` is the ingredient as compared. */
  drug?: {
    ingredient: string;
    key: string;
    strength: string | null;
    form: string | null;
    prescription: boolean;
    /** Missing in a catalogue saved before the register. */
    controlled?: boolean;
    /** The single ingredients, as interactions are matched. */
    parts?: string[];
    /** Whole packs of the base unit, such as a box of strips. */
    packs?: { unit: string; factor: number }[];
    /** How many base units one scan or tap adds; absent is one. */
    scanQty?: number;
  };
}

export interface ModelStyle {
  id: string;
  nameAr: string;
  nameEn: string | null;
  /** In the order they are offered. */
  sizes: string[];
  colors: string[];
}

/** One tile per model (with all its items) and one per item that is not part of a model. */
export function tiles(
  items: CatalogItem[],
): ({ kind: 'item'; item: CatalogItem } | { kind: 'style'; items: CatalogItem[] })[] {
  const out: ReturnType<typeof tiles> = [];
  const styles = new Map<string, CatalogItem[]>();
  for (const item of items) {
    if (!item.style) {
      out.push({ kind: 'item', item });
      continue;
    }
    const held = styles.get(item.style.id);
    if (held) held.push(item);
    else {
      const list = [item];
      styles.set(item.style.id, list);
      out.push({ kind: 'style', items: list });
    }
  }
  // A search that leaves one size and colour of a model shows that item itself.
  return out.map((t) =>
    t.kind === 'style' && t.items.length === 1 ? { kind: 'item', item: t.items[0]! } : t,
  );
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
  /** Set on a line read from a scale label: its own key, and its weight is not edited. */
  weighed?: string;
}

export const isTracked = (item: CatalogItem) => (item.tracking ?? 'none') !== 'none';

/** One line per item, per batch or serial of it, and per weighing. */
export const lineKey = (l: CartItem) => `${l.item.id} ${l.lotCode ?? ''} ${l.weighed ?? ''}`;

/** What the customer is handed: a weighed pack is one, whatever it weighs. */
export const piecesOf = (cart: CartItem[]) => cart.reduce((a, l) => a + (l.weighed ? 1 : l.qty), 0);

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
    items.find((i) => i.barcodes?.some((b) => b.toLowerCase() === c)) ??
    items.find((i) => i.sku.toLowerCase() === c) ??
    null
  );
}

/**
 * A label printed by a scale: EAN-13 made of the company's two-digit prefix, five digits of item
 * code, five of weight in grams and the check digit. The quantity is in kilograms.
 */
export function parseScale(code: string, prefix: string): { plu: string; qty: number } | null {
  const c = code.trim();
  if (!/^\d{13}$/.test(c) || !c.startsWith(prefix)) return null;
  const sum = [...c.slice(0, 12)].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  if ((10 - (sum % 10)) % 10 !== Number(c[12])) return null;
  const grams = Number(c.slice(7, 12));
  return grams > 0 ? { plu: c.slice(2, 7), qty: grams / 1000 } : null;
}

/** The item a scale label names: its code as printed, or without the leading zeros. */
export const findByPlu = (items: CatalogItem[], plu: string) =>
  findByCode(items, plu) ?? findByCode(items, plu.replace(/^0+/, ''));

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
    normalize(
      [
        i.nameAr,
        i.nameEn ?? '',
        i.sku,
        i.barcode ?? '',
        ...(i.barcodes ?? []),
        i.drug?.ingredient ?? '',
      ].join(' '),
    ).includes(q),
  );
}

/** Other items with the same active ingredient, the same strength and form first. */
export function sameDrugs(items: CatalogItem[], item: CatalogItem): CatalogItem[] {
  if (!item.drug) return [];
  const exact = (i: CatalogItem) => sameStrengthAndForm(i, item);
  return items
    .filter((i) => i.id !== item.id && i.drug?.key === item.drug!.key)
    .sort((a, b) => Number(exact(b)) - Number(exact(a)));
}

const plain = (v: string | null | undefined) =>
  (v ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

export const sameStrengthAndForm = (a: CatalogItem, b: CatalogItem) =>
  plain(a.drug?.strength) === plain(b.drug?.strength) &&
  plain(a.drug?.form) === plain(b.drug?.form);

export const stockOf = (units: number[]) => units.reduce((a, b) => a + b, 0);
