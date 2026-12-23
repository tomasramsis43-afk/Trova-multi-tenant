import { add, compare, sub } from '@trova/money';
import type { CartItem, CatalogItem, Lot } from './cart';
import type { Call } from './shift';
import type { PosStore, StoredSale } from './store';

export interface Catalog {
  items: CatalogItem[];
  /** Milliseconds; when the items were fetched. */
  at: number;
  /** The first sale number the server may not have known of when it answered. */
  since: number;
}

export async function loadCatalog(store: PosStore): Promise<Catalog> {
  return {
    items: (await store.getMeta<CatalogItem[]>('catalog')) ?? [],
    at: (await store.getMeta<number>('catalogAt')) ?? Date.now(),
    since: (await store.getMeta<number>('catalogSince')) ?? 1,
  };
}

/**
 * Fetches the catalogue and keeps it for offline use. Naming the device tells the server that
 * this till asks for a batch or serial, so it includes the tracked items with what is on hand.
 */
export async function fetchCatalog(store: PosStore, call: Call): Promise<Catalog> {
  // The device first: a sale made while this runs is then counted as unknown to the server,
  // which at worst hides a unit until the next fetch, and never offers one that is gone.
  const device = await store.loadDevice();
  if (!device) throw new Error('DEVICE_NOT_REGISTERED');
  const unsent = [...(await store.listSales('pending')), ...(await store.listSales('rejected'))];
  const since = Math.min(device.chain.seq + 1, ...unsent.map((s) => s.seq));
  const items = await call<CatalogItem[]>(`/v1/pos/catalog?deviceId=${device.deviceId}`);
  const at = Date.now();
  await store.setMeta('catalog', items);
  await store.setMeta('catalogAt', at);
  await store.setMeta('catalogSince', since);
  return { items, at, since };
}

/** What is left of each batch or serial, after this till's own sales since the fetch. */
export function lotsLeft(
  item: CatalogItem,
  sales: StoredSale[],
  since: number,
  cart: CartItem[] = [],
): Lot[] {
  const gone = new Map<string, string>();
  const take = (code: string, qty: string) => gone.set(code, add(gone.get(code) ?? '0', qty));
  for (const s of sales) {
    if (s.seq < since || s.kind === 'return') continue;
    const { lines } = JSON.parse(s.payload) as {
      lines: { itemId: string; qty: string; lotCode?: string }[];
    };
    for (const l of lines) if (l.itemId === item.id && l.lotCode) take(l.lotCode, l.qty);
  }
  for (const l of cart) if (l.item.id === item.id && l.lotCode) take(l.lotCode, String(l.qty));
  return (item.lots ?? [])
    .map((l) => ({ ...l, qty: sub(l.qty, gone.get(l.code) ?? '0') }))
    .filter((l) => compare(l.qty, '0') > 0);
}

/** Whole units: the till sells nothing smaller. */
export const unitsOf = (lot: Lot | undefined) => (lot ? Math.floor(Number(lot.qty)) : 0);

/** Past its last day, by the clock of this device. */
export function isExpired(lot: Lot, now = new Date()): boolean {
  return lot.expiryDate !== null && lot.expiryDate < new Intl.DateTimeFormat('en-CA').format(now);
}
