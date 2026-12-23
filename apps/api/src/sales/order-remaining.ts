import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';

export interface OrderedLine {
  lineNo: number;
  itemId: string;
  qty: { toFixed(): string };
  unitPrice: { toFixed(): string };
  discount: { toFixed(): string };
}

const smaller = (a: string, b: string) => (compare(a, b) > 0 ? b : a);

/**
 * How much of each order line is already on an invoice. Drafts count, so the same goods cannot be
 * invoiced twice; a rejected or deleted invoice gives its quantity back. A draft may be edited
 * after it is made, so invoice lines are matched to order lines by item: first at the same price,
 * then whatever is left in line order.
 */
export async function invoicedByLine(
  tx: TenantTx,
  order: { id: string; invoiceId: string | null; lines: OrderedLine[] },
): Promise<{
  invoiced: Map<number, string>;
  discounted: Map<number, string>;
  invoiceIds: string[];
}> {
  const links = await tx.salesOrderInvoice.findMany({
    where: { orderId: order.id },
    select: { invoiceId: true },
  });
  const ids = new Set(links.map((l) => l.invoiceId));
  if (order.invoiceId) ids.add(order.invoiceId);
  const invoices = await tx.salesInvoice.findMany({
    where: { id: { in: [...ids] }, status: { not: 'rejected' } },
    select: {
      id: true,
      lines: { select: { itemId: true, unitPrice: true, qty: true, discount: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const billed = invoices
    .flatMap((i) => i.lines)
    .map((l) => ({
      itemId: l.itemId,
      unitPrice: l.unitPrice.toFixed(),
      qty: l.qty.toFixed(),
      discount: l.discount.toFixed(),
    }));
  const invoiced = new Map<number, string>(order.lines.map((l) => [l.lineNo, '0']));
  const discounted = new Map<number, string>(order.lines.map((l) => [l.lineNo, '0']));
  for (const samePrice of [true, false]) {
    for (const l of order.lines) {
      for (const b of billed) {
        if (b.itemId !== l.itemId) continue;
        if (samePrice && compare(b.unitPrice, l.unitPrice.toFixed()) !== 0) continue;
        const qty = smaller(b.qty, sub(l.qty.toFixed(), invoiced.get(l.lineNo)!));
        const discount = smaller(b.discount, sub(l.discount.toFixed(), discounted.get(l.lineNo)!));
        invoiced.set(l.lineNo, add(invoiced.get(l.lineNo)!, qty));
        discounted.set(l.lineNo, add(discounted.get(l.lineNo)!, discount));
        b.qty = sub(b.qty, qty);
        b.discount = sub(b.discount, discount);
      }
    }
  }
  return { invoiced, discounted, invoiceIds: invoices.map((i) => i.id) };
}
