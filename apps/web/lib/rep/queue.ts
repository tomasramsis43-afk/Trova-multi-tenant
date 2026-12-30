import { add, compare, sub } from '@trova/money';
import { ApiError } from '../api';

export type Outcome = 'sold' | 'visited' | 'no_sale' | 'closed';

export interface Lot {
  lotCode: string;
  qty: string;
  expiryDate: string | null;
}

export interface VanItem {
  itemId: string;
  sku: string;
  name: string;
  unit: string;
  tracking: 'none' | 'batch' | 'serial';
  qty: string;
  unitPrice: string;
  priceWithTax: string | null;
  taxCodeId: string;
  taxRate: string;
  /** Absent in a snapshot saved before offers. */
  offers?: (import('@trova/money').Offer & { name: string })[];
  lots?: Lot[];
}

export interface Invoice {
  id: string;
  number: string;
  date: string;
  lines: {
    lineNo: number;
    name: string;
    itemId: string;
    lotCode: string | null;
    left: string;
  }[];
}

export interface Shop {
  id: string;
  nameAr: string;
  phone: string | null;
  city: string | null;
  district: string | null;
  visit: Outcome | null;
  balance: string;
  prices: Record<string, { unitPrice: string; gross: string | null }>;
  invoices: Invoice[];
  /** The company's fridges and stands standing here. Absent in an older snapshot. */
  assets?: { code: string; kind: string; description: string | null }[];
}

export interface Snapshot {
  date: string;
  currency: string;
  rep: { id: string; name: string };
  company?: { name: string; vatNumber: string | null };
  items: VanItem[];
  customers: Shop[];
}

export type Op = { id: string; at: string; customerId: string } & (
  | {
      kind: 'sale';
      lines: {
        itemId: string;
        qty: string;
        unitPrice: string;
        priceIncludesTax?: true;
        taxCodeId: string;
        lotCode?: string;
      }[];
      total: string;
      paid: string;
    }
  | { kind: 'collect'; amount: string }
  | {
      kind: 'return';
      invoiceId: string;
      lines: { invoiceLineNo: number; qty: string }[];
      reason: string;
      /** Damaged and expired goods do not go back on sale. */
      condition?: 'damaged' | 'expired';
    }
  | {
      kind: 'visit';
      outcome: Exclude<Outcome, 'sold'>;
      reason?: string;
      note?: string;
      latitude?: number;
      longitude?: number;
    }
);

export interface Queued {
  op: Op;
  /** `sent`: the server has it, the saved picture does not show it yet. */
  status: 'pending' | 'sent' | 'refused';
  errorCode?: string;
}

export interface Result {
  id: string;
  status: string;
  errorCode: string | null;
}

/**
 * A typed quantity or amount as a plain decimal, or null. Phone keyboards in Arabic type their
 * own digits and decimal mark.
 */
export function typedNumber(text: string, places: number): string | null {
  const clean = text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, '.')
    .replace(/[٬\s]/g, '');
  // A comma only between thousands: "12,5" is a slip of the decimal mark, not 125.
  if (clean.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(clean)) return null;
  const plain = clean.replace(/,/g, '');
  return new RegExp(`^\\d{1,12}(\\.\\d{1,${places}})?$`).test(plain) ? plain : null;
}

/** The call the screen makes, so a test can stand in for the server. */
export type Call = <T>(path: string, init?: { method?: 'POST'; body?: unknown }) => Promise<T>;

const SNAPSHOT = 'trova-rep:snapshot';
const queueKey = (repId: string) => `trova-rep:queue:${repId}`;
const PHONE = '/v1/distribution/phone';

function read<T>(key: string): T | null {
  try {
    const text = localStorage.getItem(key);
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}

export const savedSnapshot = () => read<Snapshot>(SNAPSHOT);
export const savedQueue = (repId: string) => read<Queued[]>(queueKey(repId)) ?? [];

/** Throws when the phone cannot keep it: nothing is shown as done that would be forgotten. */
export function enqueue(repId: string, op: Op): void {
  const queue = savedQueue(repId);
  queue.push({ op, status: 'pending' });
  localStorage.setItem(queueKey(repId), JSON.stringify(queue));
}

export function dismiss(repId: string, id: string): void {
  localStorage.setItem(
    queueKey(repId),
    JSON.stringify(savedQueue(repId).filter((q) => q.op.id !== id)),
  );
}

/** Few at a time: one slow or lost answer then costs little. */
const BATCH = 10;

async function send(call: Call, repId: string): Promise<void> {
  // One pass over what waits now: what the server could not take is tried again next time.
  const waiting = savedQueue(repId).filter((q) => q.status === 'pending');
  for (let at = 0; at < waiting.length; at += BATCH) {
    const { results } = await call<{ results: Result[] }>(`${PHONE}/ops`, {
      method: 'POST',
      body: { ops: waiting.slice(at, at + BATCH).map((q) => q.op) },
    });
    const answered = new Map(results.map((r) => [r.id, r]));
    // Read again: the rep may have worked on while this was on its way.
    const next = savedQueue(repId).map((q): Queued => {
      const r = answered.get(q.op.id);
      if (r?.status === 'refused') {
        return { ...q, status: 'refused', errorCode: r.errorCode ?? undefined };
      }
      return r?.status === 'posted' || r?.status === 'voided' ? { ...q, status: 'sent' } : q;
    });
    localStorage.setItem(queueKey(repId), JSON.stringify(next));
  }
}

/** Saves the picture, then forgets what it already shows. */
function keep(snapshot: Snapshot, shown: Set<string>): void {
  localStorage.setItem(SNAPSHOT, JSON.stringify(snapshot));
  const left = savedQueue(snapshot.rep.id).filter((q) => !shown.has(q.op.id));
  localStorage.setItem(queueKey(snapshot.rep.id), JSON.stringify(left));
}

const sentIds = (repId: string) =>
  new Set(
    savedQueue(repId)
      .filter((q) => q.status === 'sent')
      .map((q) => q.op.id),
  );

let running: Promise<Snapshot> | null = null;

/**
 * Ask who is signed in first, so that one rep's queue is never sent as another's; then send what
 * waits and take a fresh picture. One at a time, however many things ask for it.
 */
export function sync(call: Call): Promise<Snapshot> {
  running ??= (async () => {
    let snapshot = await call<Snapshot>(PHONE);
    const repId = snapshot.rep.id;
    // Sent before this picture was asked for, so it is in it.
    keep(snapshot, sentIds(repId));
    if (savedQueue(repId).some((q) => q.status === 'pending')) {
      await send(call, repId);
      const sent = sentIds(repId);
      snapshot = await call<Snapshot>(PHONE);
      keep(snapshot, sent);
    }
    return snapshot;
  })().finally(() => {
    running = null;
  });
  return running;
}

export const offline = (err: unknown) => err instanceof ApiError && err.status === 0;

/** The server's picture with what still waits on the phone applied to it. */
export function withPending(snapshot: Snapshot, queue: Queued[]): Snapshot {
  const items = snapshot.items.map((i) => ({ ...i, lots: i.lots?.map((l) => ({ ...l })) }));
  const customers = snapshot.customers.map((c) => ({ ...c }));
  const move = (itemId: string, lotCode: string | null | undefined, delta: string) => {
    const item = items.find((i) => i.itemId === itemId);
    if (!item) return;
    item.qty = add(item.qty, delta);
    const lot = item.lots?.find((l) => l.lotCode === lotCode);
    if (lot) lot.qty = add(lot.qty, delta);
  };
  for (const { op, status } of queue) {
    if (status === 'refused') continue;
    const shop = customers.find((c) => c.id === op.customerId);
    if (op.kind === 'sale') {
      for (const l of op.lines) move(l.itemId, l.lotCode, sub('0', l.qty));
      if (shop) {
        shop.balance = add(shop.balance, sub(op.total, op.paid));
        shop.visit = 'sold';
      }
    } else if (op.kind === 'collect' && shop) {
      const left = sub(shop.balance, op.amount);
      shop.balance = compare(left, '0') > 0 ? left : '0';
    } else if (op.kind === 'visit' && shop && shop.visit !== 'sold') {
      shop.visit = op.outcome;
    } else if (op.kind === 'return' && shop) {
      const invoice = shop.invoices.find((i) => i.id === op.invoiceId);
      if (!invoice) continue;
      for (const r of op.lines) {
        const line = invoice.lines.find((l) => l.lineNo === r.invoiceLineNo);
        if (line && !op.condition) move(line.itemId, line.lotCode, r.qty);
      }
      shop.invoices = shop.invoices.map((i) =>
        i.id !== invoice.id
          ? i
          : {
              ...i,
              lines: i.lines.map((l) => {
                const back = op.lines.find((r) => r.invoiceLineNo === l.lineNo);
                return back ? { ...l, left: sub(l.left, back.qty) } : l;
              }),
            },
      );
    }
  }
  return { ...snapshot, items, customers };
}
