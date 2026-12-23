import { Prisma, type TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import { branchWhere, scopeFor, type BranchScope } from '../authz/branch-scope.js';
import { AuthzService, type Grants } from '../authz/authz.service.js';

export type InvoiceView = 'unpaid' | 'overdue' | 'paid';

/**
 * What is left to pay on the sales invoice aliased `i`, in the company's currency: the rule of
 * the receipts screen. Total, less posted credit notes, less what unreversed receipts put on it.
 * May be below zero.
 */
export const INVOICE_OPEN = Prisma.sql`(i.total
  - coalesce((SELECT sum(coalesce(c.settled_base, c.total)) FROM sales_credit_notes c
               WHERE c.invoice_id = i.id AND c.status = 'posted'), 0)
  - coalesce((SELECT sum(a.amount) FROM sales_receipt_allocations a
               WHERE a.invoice_id = i.id
                 AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                                  WHERE v.receipt_id = a.receipt_id)), 0))`;

/** The same in the currency of a foreign invoice. Null on any other. */
const INVOICE_FX_OPEN = Prisma.sql`(i.fx_total
  - coalesce((SELECT sum(c.fx_total) FROM sales_credit_notes c
               WHERE c.invoice_id = i.id AND c.status = 'posted'), 0)
  - coalesce((SELECT sum(a.fx_amount) FROM sales_receipt_allocations a
               WHERE a.invoice_id = i.id
                 AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                                  WHERE v.receipt_id = a.receipt_id)), 0))`;

/**
 * Whether anything is left to pay. A foreign invoice is open while any of its currency is,
 * whatever base value is left on it.
 */
export const INVOICE_IS_OPEN = Prisma.sql`(CASE WHEN i.currency IS NULL
  THEN ${INVOICE_OPEN} ELSE ${INVOICE_FX_OPEN} END > 0)`;

function inBranches(scope: BranchScope) {
  return scope.kind === 'company'
    ? Prisma.empty
    : Prisma.sql`AND i.branch_id = ANY (${[...scope.ids]}::uuid[])`;
}

export interface ViewQuery {
  view: InvoiceView;
  date: string;
  customerId?: string;
  number?: string;
  from?: string;
  to?: string;
  limit: number;
  offset: number;
}

/** One page of a view, in its order. The filters mean what they mean on the plain list. */
export async function invoiceIdsInView(
  tx: TenantTx,
  scope: BranchScope,
  q: ViewQuery,
): Promise<string[]> {
  // As Prisma's `contains` on the plain list, which leaves % and _ meaning what they mean.
  const number = q.number && `%${q.number}%`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT i.id
      FROM sales_invoices i
     WHERE i.status = 'posted'
       ${inBranches(scope)}
       ${q.customerId ? Prisma.sql`AND i.customer_id = ${q.customerId}::uuid` : Prisma.empty}
       ${number ? Prisma.sql`AND i.number ILIKE ${number}` : Prisma.empty}
       ${q.from ? Prisma.sql`AND i.date >= ${q.from}::date` : Prisma.empty}
       ${q.to ? Prisma.sql`AND i.date <= ${q.to}::date` : Prisma.empty}
       AND ${q.view === 'paid' ? Prisma.sql`NOT ${INVOICE_IS_OPEN}` : INVOICE_IS_OPEN}
       ${q.view === 'overdue' ? Prisma.sql`AND i.due_date < ${q.date}::date` : Prisma.empty}
     ORDER BY ${
       q.view === 'paid'
         ? Prisma.sql`i.date DESC, i.created_at DESC, i.id DESC`
         : Prisma.sql`i.due_date, i.date, i.created_at, i.id`
     }
     LIMIT ${q.limit} OFFSET ${q.offset}`;
  return rows.map((r) => r.id);
}

export interface OpenAmount {
  /** In the company's currency. Can be zero while some of a foreign invoice is still owed. */
  open: string;
  /** In the invoice's currency; null unless it is a foreign one. */
  fxOpen: string | null;
}

/** What is open on each of these that is posted, never below zero. Others are left out. */
export async function openAmounts(tx: TenantTx, ids: string[]): Promise<Map<string, OpenAmount>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.$queryRaw<({ id: string } & OpenAmount)[]>`
    SELECT i.id,
           trim_scale(CASE WHEN ${INVOICE_IS_OPEN}
                           THEN greatest(${INVOICE_OPEN}, 0) ELSE 0 END)::text AS open,
           CASE WHEN i.currency IS NOT NULL
                THEN trim_scale(greatest(${INVOICE_FX_OPEN}, 0))::text END AS "fxOpen"
      FROM sales_invoices i
     WHERE i.status = 'posted' AND i.id = ANY (${ids}::uuid[])`;
  return new Map(rows.map(({ id, ...r }) => [id, r]));
}

export async function customerNames(tx: TenantTx, ids: string[]): Promise<Map<string, string>> {
  const rows = await tx.customer.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, nameAr: true },
  });
  return new Map(rows.map((r) => [r.id, r.nameAr]));
}

export async function invoiceSummary(tx: TenantTx, scope: BranchScope, date: string) {
  const [r] = await tx.$queryRaw<
    {
      open: string;
      overdue: string;
      unpaid_n: number;
      overdue_n: number;
      paid_n: number;
      draft_n: number;
      pending_n: number;
      rejected_n: number;
    }[]
  >`
    WITH docs AS (
      SELECT i.status, i.due_date < ${date}::date AS late,
             CASE WHEN i.status = 'posted' THEN greatest(${INVOICE_OPEN}, 0) END AS v,
             CASE WHEN i.status = 'posted' THEN ${INVOICE_IS_OPEN} END AS owing
        FROM sales_invoices i
       WHERE true ${inBranches(scope)}
    )
    SELECT trim_scale(coalesce(sum(v) FILTER (WHERE owing), 0))::text AS open,
           trim_scale(coalesce(sum(v) FILTER (WHERE owing AND late), 0))::text AS overdue,
           (count(*) FILTER (WHERE owing))::int AS unpaid_n,
           (count(*) FILTER (WHERE owing AND late))::int AS overdue_n,
           (count(*) FILTER (WHERE NOT owing))::int AS paid_n,
           (count(*) FILTER (WHERE status = 'draft'))::int AS draft_n,
           (count(*) FILTER (WHERE status = 'pending_approval'))::int AS pending_n,
           (count(*) FILTER (WHERE status = 'rejected'))::int AS rejected_n
      FROM docs`;
  return {
    open: r!.open,
    overdue: r!.overdue,
    counts: {
      unpaid: r!.unpaid_n,
      overdue: r!.overdue_n,
      paid: r!.paid_n,
      draft: r!.draft_n,
      pending_approval: r!.pending_n,
      rejected: r!.rejected_n,
    },
  };
}

const ref = (d: { id: string; number: string | null; date: Date } | null) =>
  d && { id: d.id, number: d.number, date: fmt(d.date) };

/** The order the invoice was made from, and the quote behind it. */
async function sourcesOf(tx: TenantTx, scope: BranchScope, invoiceId: string) {
  const own = branchWhere(scope);
  const select = { id: true, number: true, date: true, kind: true, sourceId: true } as const;
  const doc =
    (await tx.salesOrder.findFirst({
      where: { invoices: { some: { invoiceId } }, ...own },
      select,
    })) ??
    // Orders invoiced before sales_order_invoices existed name their invoice themselves.
    (await tx.salesOrder.findFirst({ where: { invoiceId, ...own }, select }));
  if (!doc) return { quote: null, order: null };
  if (doc.kind === 'quote') return { quote: ref(doc), order: null };
  const quote = doc.sourceId
    ? await tx.salesOrder.findFirst({ where: { id: doc.sourceId, kind: 'quote', ...own }, select })
    : null;
  return { quote: ref(quote), order: ref(doc) };
}

/** Where the stock of the invoice's own lines left from; recipe ingredients do not count. */
async function deliveryOf(tx: TenantTx, invoiceId: string, itemIds: string[]) {
  const move = await tx.stockMove.findFirst({
    where: { sourceType: 'sales_invoice', sourceId: invoiceId, itemId: { in: itemIds } },
    select: { date: true, warehouse: { select: { nameAr: true } } },
  });
  return move && { date: fmt(move.date), warehouse: move.warehouse.nameAr };
}

async function receiptsOf(tx: TenantTx, scope: BranchScope, invoiceId: string) {
  const rows = await tx.$queryRaw<{ id: string; number: string; date: Date; amount: string }[]>`
    SELECT r.id, r.number, r.date, trim_scale(a.amount)::text AS amount
      FROM sales_receipt_allocations a
      JOIN sales_receipts r ON r.id = a.receipt_id
     WHERE a.invoice_id = ${invoiceId}::uuid
       ${
         scope.kind === 'company'
           ? Prisma.empty
           : Prisma.sql`AND r.branch_id = ANY (${[...scope.ids]}::uuid[])`
       }
       AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v WHERE v.receipt_id = r.id)
     ORDER BY r.date, r.number, r.id`;
  return rows.map((r) => ({ ...r, date: fmt(r.date) }));
}

/** Null when there is no such invoice in the caller's branches. */
export async function invoiceJourney(tx: TenantTx, scope: BranchScope, grants: Grants, id: string) {
  const inv = await tx.salesInvoice.findFirst({
    where: {
      id,
      ...(scope.kind === 'company' ? {} : { branchId: { in: [...scope.ids] } }),
    },
    select: { customerId: true, correctsInvoiceId: true, lines: { select: { itemId: true } } },
  });
  if (!inv) return null;
  // Quotes, orders and receipts each show in the branches where they may be read.
  const orders = scopeFor(grants, 'sales.invoices.view');
  const money = scopeFor(grants, 'sales.receipts.view');
  const customer = await tx.customer.findUniqueOrThrow({
    where: { id: inv.customerId },
    select: { id: true, nameAr: true, phone: true },
  });
  // Quotes and orders are read with the invoice permission (sales-orders.controller.ts).
  // A debit note has neither.
  const sources = !inv.correctsInvoiceId
    ? await sourcesOf(tx, orders, id)
    : { quote: null, order: null };
  return {
    customer: {
      id: customer.id,
      name: customer.nameAr,
      // Customers have no branch: reading them in any branch is enough.
      phone:
        AuthzService.allows(grants, 'sales.customers.view') ||
        grants.byBranch.has('sales.customers.view')
          ? customer.phone
          : null,
    },
    ...sources,
    delivery: await deliveryOf(
      tx,
      id,
      inv.lines.map((l) => l.itemId),
    ),
    receipts: await receiptsOf(tx, money, id),
    ...((await openAmounts(tx, [id])).get(id) ?? { open: null, fxOpen: null }),
  };
}
