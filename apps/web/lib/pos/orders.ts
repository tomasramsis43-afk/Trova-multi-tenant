import { tr } from '../i18n';
import type { CartItem, CatalogItem } from './cart';
import { isTracked } from './cart';
import { MAX_LINES } from './config';
import type { StoredSale } from './store';

/** An open restaurant order as `GET /v1/pos/devices/:id/orders` lists it. */
export interface TillOrder {
  id: string;
  number: number;
  kind: 'dine_in' | 'takeaway' | 'delivery';
  tableName: string | null;
  customerName: string | null;
  openedAt: string;
  unsent: number;
  /** `qty` is what is still to be paid. */
  lines: TillOrderLine[];
}

export interface TillOrderLine {
  id: string;
  itemId: string;
  name: string;
  options: { name: string; itemId: string | null }[];
  qty: number;
}

/** The order a cart pays, kept with the cart (and with a held one). */
export interface OrderLink {
  id: string;
  number: number;
  kind: TillOrder['kind'];
  tableName: string | null;
  /** `items`: what one unit of the line puts on the bill, the item first, then its priced options. */
  lines: { id: string; qty: number; items: string[] }[];
}

/** An option with an item of its own is billed as that item, once for each unit of the line. */
export const billItems = (l: { itemId: string; options: { itemId: string | null }[] }) => [
  l.itemId,
  ...l.options.flatMap((o) => (o.itemId ? [o.itemId] : [])),
];

/** Units per item, in the order the items first appear: one bill line each. */
export function itemUnits(lines: { qty: number; items: string[] }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of lines) {
    for (const id of l.items) out.set(id, (out.get(id) ?? 0) + l.qty);
  }
  return out;
}

/**
 * The order lines this till has taken money for but the server does not know about yet. A
 * `failed` sale is not one: the server stored it, and settles an order when it stores the sale.
 */
export function unsettledLinks(sales: StoredSale[]): { lines: { id: string; qty: number }[] }[] {
  return sales
    .filter((s) => s.status === 'pending' || s.status === 'rejected')
    .flatMap((s) => {
      const { order } = JSON.parse(s.payload) as {
        order?: { lines: { id: string; qty: number }[] };
      };
      return order ? [order] : [];
    });
}

/** The orders less the units already spoken for. Orders with nothing left drop out. */
export function lessTaken(
  orders: TillOrder[],
  taken: { lines: { id: string; qty: number }[] }[],
): TillOrder[] {
  const gone = new Map<string, number>();
  for (const t of taken) {
    for (const l of t.lines) gone.set(l.id, (gone.get(l.id) ?? 0) + l.qty);
  }
  return orders.flatMap((o) => {
    const lines = o.lines
      .map((l) => ({ ...l, qty: l.qty - (gone.get(l.id) ?? 0) }))
      .filter((l) => l.qty > 0);
    return lines.length ? [{ ...o, lines }] : [];
  });
}

export type OrderCart =
  | { ok: true; cart: CartItem[]; link: OrderLink }
  /** Items the till cannot sell: not in its catalogue, or tracked by batch or serial. */
  | { ok: false; reason: 'missing'; names: string[] }
  | { ok: false; reason: 'empty' | 'too-many' };

/**
 * The cart for the chosen units of an order, and the link that records which lines it pays. Both
 * come from the same list, so the money taken and the lines marked paid cannot differ.
 */
export function orderCart(
  order: TillOrder,
  pick: Record<string, number>,
  catalog: CatalogItem[],
): OrderCart {
  const chosen = order.lines.flatMap((l) => {
    const qty = Math.min(l.qty, Math.max(0, Math.floor(pick[l.id] ?? 0)));
    return qty > 0 ? [{ source: l, id: l.id, qty, items: billItems(l) }] : [];
  });
  if (!chosen.length) return { ok: false, reason: 'empty' };
  const units = itemUnits(chosen);
  // The server takes this many order lines, and this many bill lines, in one sale.
  if (chosen.length > MAX_LINES || units.size > MAX_LINES) return { ok: false, reason: 'too-many' };
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const missing = new Set<string>();
  for (const { source } of chosen) {
    const parts = [
      { itemId: source.itemId, name: source.name },
      ...source.options.flatMap((o) => (o.itemId ? [{ itemId: o.itemId, name: o.name }] : [])),
    ];
    for (const p of parts) {
      const item = byId.get(p.itemId);
      if (!item || isTracked(item)) missing.add(p.name);
    }
  }
  if (missing.size) return { ok: false, reason: 'missing', names: [...missing] };
  return {
    ok: true,
    cart: [...units].map(([id, qty]) => ({ item: byId.get(id)!, qty })),
    link: {
      id: order.id,
      number: order.number,
      kind: order.kind,
      tableName: order.tableName,
      lines: chosen.map(({ id, qty, items }) => ({ id, qty, items })),
    },
  };
}

/** Whether the cart still holds exactly what the linked lines bill. Nothing else may be signed. */
export function agrees(cart: CartItem[], link: OrderLink): boolean {
  const units = itemUnits(link.lines);
  return (
    cart.length === units.size &&
    cart.every((l) => l.lotCode === undefined && units.get(l.item.id) === l.qty)
  );
}

export const tableLabel = (name: string) => (name.startsWith('طاولة') ? name : `طاولة ${name}`); // i18n-ignore

export function orderPlace(o: { kind: TillOrder['kind']; tableName: string | null }): string {
  if (o.kind === 'takeaway') return 'سفري'; // i18n-ignore
  if (o.kind === 'delivery') return 'توصيل'; // i18n-ignore
  return o.tableName ? tableLabel(o.tableName) : 'داخل المطعم'; // i18n-ignore
}

export const orderTitle = (o: {
  number: number;
  kind: TillOrder['kind'];
  tableName: string | null;
}) => `طلب ${o.number}، ${orderPlace(o)}`; // i18n-ignore

// The functions above feed what is stored and printed, which stays Arabic. These are for the screen.
export const tableLabelText = (name: string) =>
  name.startsWith('طاولة') ? name : tr('طاولة {name}', { name }); // i18n-ignore

export function orderPlaceText(o: Parameters<typeof orderPlace>[0]): string {
  if (o.kind === 'takeaway') return tr('سفري');
  if (o.kind === 'delivery') return tr('توصيل');
  return o.tableName ? tableLabelText(o.tableName) : tr('داخل المطعم');
}

export const orderTitleText = (o: Parameters<typeof orderTitle>[0]) =>
  tr('طلب {number}، {place}', { number: o.number, place: orderPlaceText(o) });
