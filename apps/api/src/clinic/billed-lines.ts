import type { TenantTx } from '@trova/db';
import { add, allocate, compare, currencyDecimals, isZero } from '@trova/money';

/** What one line of a clinic bill was for, and its part of the invoice. */
export interface SplitLine {
  bookingId?: string;
  orderId?: string;
  operationId?: string;
  admissionId?: string;
  kind: string;
  amount: string;
  /** The service's whole price, when an insurer and the patient share it. */
  whole: string;
}

/** A bill part's key (`visit`, `order:<id>` ...) as what it was billed for. */
export function sourceOf(
  key: string,
  parent: { bookingId?: string; admissionId?: string },
): Omit<SplitLine, 'kind' | 'amount' | 'whole'> {
  const [type, id] = key.split(':') as [string, string | undefined];
  if (type === 'order') return { orderId: id };
  if (type === 'operation') return { operationId: id };
  if (type === 'visit') return { bookingId: parent.bookingId };
  return { admissionId: parent.admissionId };
}

/** The split of an earlier invoice, to carry over to the one that replaces it. */
export async function splitOf(
  tx: TenantTx,
  invoiceId: string,
  orderIds?: string[],
): Promise<SplitLine[]> {
  const rows = await tx.clinicBilledLine.findMany({
    where: { invoiceId, ...(orderIds ? { orderId: { in: orderIds } } : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((r) => ({
    bookingId: r.bookingId ?? undefined,
    orderId: r.orderId ?? undefined,
    operationId: r.operationId ?? undefined,
    admissionId: r.admissionId ?? undefined,
    kind: r.kind,
    amount: r.amount.toFixed(),
    whole: r.whole.toFixed(),
  }));
}

/** Keeps the split of one invoice: the rows add up to its total exactly. */
export async function writeSplit(
  tx: TenantTx,
  tenantId: string,
  invoice: { id: string; total: string },
  lines: SplitLine[],
  currency: string,
): Promise<void> {
  // Supplies are many on a stay and one line here; a line of nothing is not kept.
  const merged = new Map<string, SplitLine>();
  for (const l of lines) {
    const key = [l.bookingId, l.orderId, l.operationId, l.admissionId, l.kind].join('|');
    const had = merged.get(key);
    merged.set(
      key,
      had ? { ...l, amount: add(had.amount, l.amount), whole: add(had.whole, l.whole) } : l,
    );
  }
  const kept = [...merged.values()].filter((l) => compare(l.amount, '0') > 0);
  if (!kept.length || isZero(invoice.total)) return;
  const parts = allocate(
    invoice.total,
    kept.map((l) => l.amount),
    currencyDecimals(currency),
  );
  await tx.clinicBilledLine.createMany({
    data: kept.map((l, i) => ({ ...l, amount: parts[i]!, tenantId, invoiceId: invoice.id })),
  });
}
