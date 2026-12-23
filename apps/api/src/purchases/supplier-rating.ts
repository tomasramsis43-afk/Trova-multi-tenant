import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round } from '@trova/money';
import type { QuoteInput } from './purchase-request.service.js';

export interface SupplierRating {
  since: string;
  /** Orders whose delivery date came: how many had all their goods in by then. */
  delivery: { judged: number; onTime: number };
  /** Posted returns as a share of posted invoices, before tax; null with nothing bought. */
  returns: { invoices: number; percent: string | null };
  /** Requests this supplier and at least one other priced: how often it was not beaten. */
  price: { compared: number; cheapest: number };
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** FR-PUR-02, worked out from the documents of the last twelve months. Nothing is typed in. */
export async function supplierRating(
  tx: TenantTx,
  supplierId: string,
  now = new Date(),
): Promise<SupplierRating> {
  const today = new Date(day(now));
  const since = new Date(today);
  since.setUTCFullYear(since.getUTCFullYear() - 1);
  return {
    since: day(since),
    delivery: await delivery(tx, supplierId, since, today),
    returns: await returns(tx, supplierId, since),
    price: await price(tx, supplierId, since),
  };
}

async function delivery(tx: TenantTx, supplierId: string, since: Date, today: Date) {
  const orders = await tx.purchaseOrder.findMany({
    where: { supplierId, status: { in: ['confirmed', 'closed'] }, expectedDate: { gte: since } },
    select: {
      id: true,
      expectedDate: true,
      lines: { where: { isStocked: true }, select: { id: true, qty: true } },
    },
  });
  const receipts = await tx.goodsReceipt.findMany({
    where: { orderId: { in: orders.map((o) => o.id) }, status: 'posted' },
    select: { orderId: true, date: true, lines: { select: { orderLineId: true, qty: true } } },
  });
  const due = new Map(orders.map((o) => [o.id, o.expectedDate!]));
  const inTime = new Map<string, string>();
  for (const r of receipts) {
    if (r.date > due.get(r.orderId)!) continue;
    for (const l of r.lines) {
      inTime.set(l.orderLineId, add(inTime.get(l.orderLineId) ?? '0', l.qty.toFixed()));
    }
  }
  let judged = 0;
  let onTime = 0;
  for (const o of orders) {
    // Services are billed, not received: there is no date to hold them to.
    if (o.lines.length === 0) continue;
    const complete = o.lines.every((l) => compare(inTime.get(l.id) ?? '0', l.qty.toFixed()) >= 0);
    // An order still inside its time counts only once everything has arrived.
    if (!complete && o.expectedDate! >= today) continue;
    judged += 1;
    if (complete) onTime += 1;
  }
  return { judged, onTime };
}

async function returns(tx: TenantTx, supplierId: string, since: Date) {
  const where = { supplierId, status: 'posted' as const, date: { gte: since } };
  const bought = await tx.purchaseInvoice.aggregate({
    where,
    _sum: { netTotal: true },
    _count: true,
  });
  const back = await tx.purchaseReturn.aggregate({ where, _sum: { netTotal: true } });
  const total = bought._sum.netTotal?.toFixed() ?? '0';
  const returned = back._sum.netTotal?.toFixed() ?? '0';
  return {
    invoices: bought._count,
    percent: compare(total, '0') > 0 ? round(div(mul(returned, '100'), total, 4), 1) : null,
  };
}

async function price(tx: TenantTx, supplierId: string, since: Date) {
  const requests = await tx.purchaseRequest.findMany({
    where: { quotes: { some: { supplierId, date: { gte: since } } } },
    select: {
      lines: { select: { id: true, qty: true } },
      quotes: { select: { supplierId: true, prices: true } },
    },
  });
  let compared = 0;
  let cheapest = 0;
  for (const r of requests) {
    if (r.quotes.length < 2) continue;
    const qty = new Map(r.lines.map((l) => [l.id, l.qty.toFixed()]));
    const total = (prices: unknown) =>
      (prices as QuoteInput['prices']).reduce(
        (sum, p) => add(sum, mul(qty.get(p.requestLineId)!, p.unitPrice)),
        '0',
      );
    const mine = total(r.quotes.find((q) => q.supplierId === supplierId)!.prices);
    compared += 1;
    if (r.quotes.every((q) => compare(mine, total(q.prices)) <= 0)) cheapest += 1;
  }
  return { compared, cheapest };
}
