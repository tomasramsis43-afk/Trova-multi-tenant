import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round } from '@trova/money';
import { today } from '../projects/projects.service.js';
import type { QuoteInput } from './purchase-request.service.js';

export interface SupplierRating {
  since: string;
  /** Orders whose delivery date came: how many had all their goods in by then. */
  delivery: { judged: number; onTime: number };
  /**
   * What came back of the period's invoices, before tax; percent is null with nothing bought.
   * Null altogether for whoever may not see invoices.
   */
  returns: { invoices: number; percent: string | null } | null;
  /** Requests this supplier and at least one other priced: how often it was not beaten. */
  price: { compared: number; cheapest: number };
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/** FR-PUR-02, worked out from the documents of the last twelve months. Nothing is typed in. */
export async function supplierRating(
  tx: TenantTx,
  tenantId: string,
  supplierId: string,
  seesInvoices: boolean,
  now?: Date,
): Promise<SupplierRating> {
  const zone = await zoneOf(tx, tenantId);
  const asOf = new Date(now ? day(now) : await today(tx, tenantId));
  const since = new Date(asOf);
  since.setUTCFullYear(since.getUTCFullYear() - 1);
  return {
    since: day(since),
    delivery: await delivery(tx, supplierId, since, asOf, zone),
    returns: seesInvoices ? await returns(tx, supplierId, since) : null,
    price: await price(tx, supplierId, since),
  };
}

async function zoneOf(tx: TenantTx, tenantId: string): Promise<string> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return tenant.timezone;
}

async function delivery(tx: TenantTx, supplierId: string, since: Date, asOf: Date, zone: string) {
  const orders = await tx.purchaseOrder.findMany({
    where: { supplierId, status: { in: ['confirmed', 'closed'] }, expectedDate: { gte: since } },
    select: {
      id: true,
      status: true,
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
  // An order the company closed by its date was never the supplier's to finish.
  const closes = await tx.auditLog.findMany({
    where: {
      action: 'purchases.order.close',
      entityId: { in: orders.filter((o) => o.status === 'closed').map((o) => o.id) },
    },
    select: { entityId: true, at: true },
  });
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: zone });
  const calledOff = new Set(
    closes.filter((c) => local.format(c.at) <= day(due.get(c.entityId!)!)).map((c) => c.entityId),
  );
  let judged = 0;
  let onTime = 0;
  for (const o of orders) {
    // Services are billed, not received: there is no date to hold them to.
    if (o.lines.length === 0) continue;
    const complete = o.lines.every((l) => compare(inTime.get(l.id) ?? '0', l.qty.toFixed()) >= 0);
    // An order still inside its time counts only once everything has arrived.
    if (!complete && (o.expectedDate! >= asOf || calledOff.has(o.id))) continue;
    judged += 1;
    if (complete) onTime += 1;
  }
  return { judged, onTime };
}

async function returns(tx: TenantTx, supplierId: string, since: Date) {
  const invoices = await tx.purchaseInvoice.findMany({
    where: { supplierId, status: 'posted', date: { gte: since } },
    select: { id: true, netTotal: true },
  });
  // The returns of these invoices only, so the share cannot pass the whole.
  const back = await tx.purchaseReturn.aggregate({
    where: {
      invoiceId: { in: invoices.map((i) => i.id) },
      status: 'posted',
      // A price reduction sends nothing back.
      lines: { some: { qty: { gt: 0 } } },
    },
    _sum: { netTotal: true },
  });
  const total = invoices.reduce((sum, i) => add(sum, i.netTotal.toFixed()), '0');
  const returned = back._sum.netTotal?.toFixed() ?? '0';
  return {
    invoices: invoices.length,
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
