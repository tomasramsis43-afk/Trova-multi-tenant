import type { Prisma, TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';

const LIMIT = 100;
const SELECT = { id: true, number: true, status: true, date: true, createdAt: true } as const;
const PRICED = { ...SELECT, total: true } as const;
const NEWEST = {
  orderBy: [{ date: 'desc' as const }, { createdAt: 'desc' as const }],
  take: LIMIT,
};

/** Which kinds of documents the caller may see. */
export interface DocumentRights {
  sales: boolean;
  orders: boolean;
  bills: boolean;
  stock: boolean;
}

interface Doc {
  date: Date;
  createdAt: Date;
}

const newestFirst = (a: Doc, b: Doc) => +b.date - +a.date || +b.createdAt - +a.createdAt;

function listed<K extends string>(parts: [K, (Doc & { id: string; total: Prisma.Decimal })[]][]) {
  return parts
    .flatMap(([kind, rows]) => rows.map((r) => ({ ...r, kind })))
    .sort(newestFirst)
    .slice(0, LIMIT)
    .map(({ createdAt: _at, date, total, ...r }) => ({
      ...r,
      date: fmt(date),
      total: total.toFixed(),
    }));
}

/** The documents that name a project. Credit notes and returns belong to their invoice's. */
export async function projectDocuments(tx: TenantTx, projectId: string, may: DocumentRights) {
  const own = { where: { projectId }, ...NEWEST };
  const ids = { where: { projectId }, select: { id: true } };
  const ofInvoices = (rows: { id: string }[]) => ({
    where: { invoiceId: { in: rows.map((r) => r.id) } },
    ...NEWEST,
  });

  let sales = null;
  if (may.sales) {
    const orders = await tx.salesOrder.findMany({ ...own, select: { ...PRICED, kind: true } });
    const invoices = await tx.salesInvoice.findMany({ ...own, select: PRICED });
    const billed = ofInvoices(await tx.salesInvoice.findMany(ids));
    const notes = await tx.salesCreditNote.findMany({ ...billed, select: PRICED });
    sales = listed<'quote' | 'order' | 'invoice' | 'credit_note'>([
      ['quote', orders.filter((o) => o.kind === 'quote')],
      ['order', orders.filter((o) => o.kind === 'order')],
      ['invoice', invoices],
      ['credit_note', notes],
    ]);
  }
  let purchases = null;
  if (may.orders || may.bills) {
    const orders = may.orders ? await tx.purchaseOrder.findMany({ ...own, select: PRICED }) : [];
    const invoices = may.bills ? await tx.purchaseInvoice.findMany({ ...own, select: PRICED }) : [];
    const billed = may.bills ? ofInvoices(await tx.purchaseInvoice.findMany(ids)) : null;
    const returns = billed ? await tx.purchaseReturn.findMany({ ...billed, select: PRICED }) : [];
    purchases = listed<'order' | 'invoice' | 'return'>([
      ['order', orders],
      ['invoice', invoices],
      ['return', returns],
    ]);
  }
  const stock = may.stock
    ? (
        await tx.stockAdjustment.findMany({
          ...own,
          select: { ...SELECT, reversal: { select: { id: true } } },
        })
      ).map(({ createdAt: _at, date, reversal, ...r }) => ({
        ...r,
        date: fmt(date),
        reversed: reversal !== null,
      }))
    : null;
  return { sales, purchases, stock };
}
