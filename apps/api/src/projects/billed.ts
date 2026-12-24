import type { TenantTx } from '@trova/db';
import { add, compare, isZero } from '@trova/money';

/**
 * Which of these invoices still bill what points at them. A rejected one does not, and neither
 * does one that credit notes took back in full, so its milestones and hours can be billed again.
 * A deleted draft has already let go of them.
 */
export async function liveInvoices(
  tx: TenantTx,
  ids: (string | null | undefined)[],
): Promise<Set<string>> {
  const wanted = [...new Set(ids.flatMap((i) => i ?? []))];
  if (!wanted.length) return new Set();
  const invoices = await tx.salesInvoice.findMany({
    where: { id: { in: wanted }, status: { not: 'rejected' } },
    select: { id: true, total: true },
  });
  const notes = await tx.salesCreditNote.findMany({
    where: { invoiceId: { in: wanted }, status: 'posted' },
    select: { invoiceId: true, total: true },
  });
  return new Set(
    invoices
      .filter((i) => {
        const credited = add(
          '0',
          ...notes.filter((n) => n.invoiceId === i.id).map((n) => n.total.toFixed()),
        );
        // A free invoice has nothing to credit in money: it bills until it is deleted.
        return isZero(i.total.toFixed()) || compare(credited, i.total.toFixed()) < 0;
      })
      .map((i) => i.id),
  );
}
