import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round, sub } from '@trova/money';

export interface OrderedLine {
  lineNo: number;
  itemId: string;
  qty: { toFixed(): string };
  unitPrice: { toFixed(): string };
  discount: { toFixed(): string };
  grossUnitPrice: { toFixed(): string } | null;
  grossDiscount: { toFixed(): string } | null;
  packFactor: { toFixed(): string } | null;
}

const smaller = (a: string, b: string) => (compare(a, b) > 0 ? b : a);

/** A line's price per base unit and its discount in its own terms: with the tax inside, or before. */
function typed(l: Omit<OrderedLine, 'lineNo' | 'itemId' | 'qty'>) {
  return l.grossUnitPrice === null
    ? { gross: false, price: l.unitPrice.toFixed(), discount: l.discount.toFixed() }
    : {
        gross: true,
        price: div(l.grossUnitPrice.toFixed(), l.packFactor?.toFixed() ?? '1', 6),
        discount: l.grossDiscount!.toFixed(),
      };
}

/**
 * How much of each order line is already on an invoice. Drafts count, so the same goods cannot be
 * invoiced twice; a rejected or deleted invoice gives its quantity back. A draft may be edited
 * after it is made, so invoice lines are matched to order lines by item: first at the same price,
 * then whatever is left in line order. `discounted` is in the order line's own terms.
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
      lines: {
        select: {
          itemId: true,
          unitPrice: true,
          qty: true,
          discount: true,
          grossUnitPrice: true,
          grossDiscount: true,
          packFactor: true,
          taxRate: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  });
  const billed = invoices
    .flatMap((i) => i.lines)
    .map((l) => ({
      ...typed(l),
      itemId: l.itemId,
      qty: l.qty.toFixed(),
      withTax: add('1', div(l.taxRate.toFixed(), '100', 5)),
    }));
  const invoiced = new Map<number, string>(order.lines.map((l) => [l.lineNo, '0']));
  const discounted = new Map<number, string>(order.lines.map((l) => [l.lineNo, '0']));
  for (const samePrice of [true, false]) {
    for (const l of order.lines) {
      for (const b of billed) {
        if (b.itemId !== l.itemId) continue;
        const own = typed(l);
        if (samePrice && (b.gross !== own.gross || compare(b.price, own.price) !== 0)) continue;
        const qty = smaller(b.qty, sub(l.qty.toFixed(), invoiced.get(l.lineNo)!));
        // A draft may have been re-typed in the other mode: its discount changes terms with it.
        const convert = (v: string, toGross: boolean) =>
          b.gross === own.gross ? v : toGross ? round(mul(v, b.withTax), 6) : div(v, b.withTax, 6);
        const offered = convert(b.discount, own.gross);
        const discount = smaller(offered, sub(own.discount, discounted.get(l.lineNo)!));
        invoiced.set(l.lineNo, add(invoiced.get(l.lineNo)!, qty));
        discounted.set(l.lineNo, add(discounted.get(l.lineNo)!, discount));
        b.qty = sub(b.qty, qty);
        // All of it used leaves exactly nothing, not what two roundings leave behind.
        b.discount =
          compare(discount, offered) === 0 ? '0' : sub(b.discount, convert(discount, b.gross));
      }
    }
  }
  return { invoiced, discounted, invoiceIds: invoices.map((i) => i.id) };
}
