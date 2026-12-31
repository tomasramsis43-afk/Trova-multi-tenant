import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { liveInvoices } from '../projects/billed.js';

export interface PlanRow {
  id: string;
  seq: number;
  dueDate: string;
  amount: string;
  paid: string;
}

export interface PlanState {
  /** The invoice was credited in full: nothing more is due. */
  cancelled: boolean;
  received: string;
  credited: string;
  rows: PlanRow[];
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Each sale's instalments with what is in: receipts not reversed, given to the earliest first.
 * A partial credit note lowers the price from the last instalment back. A sale whose invoice was
 * credited in full is cancelled; what had been received is still shown.
 */
export async function planStates(
  tx: TenantTx,
  source: string,
  sales: { id: string; invoiceId: string }[],
): Promise<Map<string, PlanState>> {
  const rows = await tx.installment.findMany({
    where: { source, sourceId: { in: sales.map((s) => s.id) } },
    orderBy: { seq: 'asc' },
  });
  const invoiceIds = sales.map((s) => s.invoiceId);
  const live = await liveInvoices(tx, invoiceIds);
  const received = new Map(
    (
      await tx.salesReceiptAllocation.groupBy({
        by: ['invoiceId'],
        where: { invoiceId: { in: invoiceIds }, receipt: { reversal: { is: null } } },
        _sum: { amount: true },
      })
    ).map((r) => [r.invoiceId, r._sum.amount?.toFixed() ?? '0']),
  );
  const notes = await tx.salesCreditNote.findMany({
    where: { invoiceId: { in: invoiceIds }, status: 'posted' },
    select: { invoiceId: true, total: true },
  });
  return new Map(
    sales.map((s) => {
      const got = received.get(s.invoiceId) ?? '0';
      const credited = add(
        '0',
        ...notes.filter((n) => n.invoiceId === s.invoiceId).map((n) => n.total.toFixed()),
      );
      const mine = rows.filter((r) => r.sourceId === s.id);
      const amounts = mine.map((r) => r.amount.toFixed());
      let off = credited;
      for (let i = amounts.length - 1; i >= 0; i--) {
        const cut = compare(off, amounts[i]!) < 0 ? off : amounts[i]!;
        amounts[i] = sub(amounts[i]!, cut);
        off = sub(off, cut);
      }
      let left = got;
      const plan = mine.map((r, i) => {
        const amount = amounts[i]!;
        const taken = compare(left, amount) < 0 ? left : amount;
        left = sub(left, taken);
        return { id: r.id, seq: r.seq, dueDate: iso(r.dueDate), amount, paid: taken };
      });
      const cancelled = !live.has(s.invoiceId);
      return [s.id, { cancelled, received: got, credited, rows: plan }] as const;
    }),
  );
}
