import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { liveInvoices } from '../projects/billed.js';
import { SalesInvoiceService, type InvoiceLineInput } from '../sales/sales-invoice.service.js';
import { audit, type Ctx } from './common.js';
import { contractOf, lockOrder, orderCosts } from './orders.service.js';
import { quoteOf } from './quotes.service.js';

export interface MaintInvoiceInput {
  date: string;
  warehouseId: string;
  itemId: string;
  taxCodeId: string;
  parts: { itemId: string; unitPrice: string; priceIncludesTax?: true }[];
  charges: { description: string; amount: string; priceIncludesTax?: true }[];
  fromQuote?: true;
}

/**
 * Bills a finished order to the customer whose equipment it was. The parts already left stock
 * when they were issued, so they are billed as lines of a service item.
 */
@Injectable()
export class MaintBillingService {
  constructor(private readonly invoices: SalesInvoiceService) {}

  /**
   * Finished orders in a period, each with what was billed for it (posted invoices only, less
   * posted credit notes, before tax) and what it cost: parts, labour and outside work.
   */
  async profit(tx: TenantTx, q: { from?: string; to?: string }) {
    const orders = await tx.maintOrder.findMany({
      where: {
        status: 'done',
        customerId: { not: null },
        finishedOn: {
          gte: q.from ? toDate(q.from) : undefined,
          lte: q.to ? toDate(q.to) : undefined,
        },
      },
      select: {
        id: true,
        title: true,
        invoiceId: true,
        labourCost: true,
        externalCost: true,
        issues: { select: { cost: true, returnedCost: true } },
        equipment: { select: { name: true } },
      },
      orderBy: [{ finishedOn: 'desc' }, { id: 'desc' }],
    });
    const ids = orders.flatMap((o) => o.invoiceId ?? []);
    const live = await liveInvoices(tx, ids);
    // The invoice of an order, and the debit notes that add to it.
    const invoices = await tx.salesInvoice.findMany({
      where: {
        status: 'posted',
        OR: [{ id: { in: [...live] } }, { correctsInvoiceId: { in: [...live] } }],
      },
      select: { id: true, netTotal: true, correctsInvoiceId: true },
    });
    const notes = await tx.salesCreditNote.findMany({
      where: { invoiceId: { in: invoices.map((i) => i.id) }, status: 'posted' },
      select: { invoiceId: true, netTotal: true },
    });
    const credited = new Map<string, string>();
    for (const n of notes) {
      credited.set(n.invoiceId, add(credited.get(n.invoiceId) ?? '0', n.netTotal.toFixed()));
    }
    const posted = new Set(invoices.map((i) => i.id));
    const net = new Map<string, string>();
    for (const i of invoices) {
      const own = i.correctsInvoiceId ?? i.id;
      // A debit note counts only beside its posted invoice.
      if (!posted.has(own)) continue;
      const left = sub(i.netTotal.toFixed(), credited.get(i.id) ?? '0');
      net.set(own, add(net.get(own) ?? '0', left));
    }
    const rows = orders.map((o) => {
      const revenue = o.invoiceId ? (net.get(o.invoiceId) ?? null) : null;
      const cost = orderCosts(o).total;
      return {
        id: o.id,
        title: o.title,
        device: o.equipment.name,
        revenue,
        cost,
        profit: revenue === null ? null : sub(revenue, cost),
      };
    });
    const billed = rows.filter((r) => r.revenue !== null);
    const revenue = add('0', ...billed.map((r) => r.revenue!));
    const cost = add('0', ...billed.map((r) => r.cost));
    return {
      // The totals are of every order; the list shows the latest.
      rows: rows.slice(0, 20),
      totals: { revenue, cost, profit: sub(revenue, cost) },
      notBilled: rows.length - billed.length,
    };
  }

  async bill(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    orderId: string,
    input: MaintInvoiceInput,
  ): Promise<{ id: string }> {
    const order = await lockOrder(tx, orderId);
    if (order.status !== 'done') throw new ConflictException({ code: 'ORDER_NOT_DONE' });
    if (!order.customerId) throw new ConflictException({ code: 'ORDER_NO_CUSTOMER' });
    if ((await liveInvoices(tx, [order.invoiceId])).size) {
      throw new ConflictException({ code: 'ORDER_INVOICED' });
    }
    const service = await tx.item.findUnique({
      where: { id: input.itemId },
      select: { isStocked: true },
    });
    if (!service || service.isStocked) {
      throw new BadRequestException({ code: 'SERVICE_ITEM_REQUIRED' });
    }

    // The approved quote is the price agreed, parts and all.
    const quote = input.fromQuote ? await quoteOf(tx, orderId) : null;
    if (input.fromQuote && quote?.status !== 'approved') {
      throw new ConflictException({ code: 'QUOTE_NOT_APPROVED' });
    }
    // Parts a contract includes are already paid for; only other work is billed.
    const covered = quote !== null || (await contractOf(tx, order))?.includesParts === true;
    const used = await tx.maintPartLine.findMany({
      where: { issue: { orderId: covered ? { in: [] } : orderId } },
      select: {
        itemId: true,
        qty: true,
        returnedQty: true,
        item: { select: { nameAr: true, salePrice: true, salePriceGross: true } },
      },
      orderBy: [{ issueId: 'asc' }, { lineNo: 'asc' }],
    });
    type Price = { unitPrice: string; priceIncludesTax?: true };
    const parts = new Map<string, { name: string; qty: string; price?: Price }>();
    for (const l of used) {
      const qty = sub(l.qty.toFixed(), l.returnedQty.toFixed());
      if (compare(qty, '0') <= 0) continue;
      parts.set(l.itemId, {
        name: l.item.nameAr,
        qty: add(parts.get(l.itemId)?.qty ?? '0', qty),
        // The item's own price, with the tax inside where it has one.
        price: l.item.salePriceGross
          ? { unitPrice: l.item.salePriceGross.toFixed(), priceIncludesTax: true }
          : l.item.salePrice
            ? { unitPrice: l.item.salePrice.toFixed() }
            : undefined,
      });
    }
    const line = (description: string, qty: string, price: Price): InvoiceLineInput => ({
      itemId: input.itemId,
      taxCodeId: input.taxCodeId,
      description,
      qty,
      ...price,
    });
    const lines: InvoiceLineInput[] = [...parts].map(([itemId, p]) => {
      const sent = input.parts.find((x) => x.itemId === itemId);
      const price = sent
        ? { unitPrice: sent.unitPrice, priceIncludesTax: sent.priceIncludesTax }
        : p.price;
      if (price === undefined) throw new BadRequestException({ code: 'PART_PRICE_MISSING' });
      return line(p.name, p.qty, price);
    });
    lines.push(
      ...input.charges.map((c) =>
        line(c.description, '1', { unitPrice: c.amount, priceIncludesTax: c.priceIncludesTax }),
      ),
    );
    if (quote) {
      // Anything charged beside it is extra work and stays.
      lines.unshift(
        ...quote.lines.map((l) => ({
          ...line(l.description, l.qty, {
            unitPrice: l.unitPrice,
            ...(quote.pricesIncludeTax ? { priceIncludesTax: true as const } : {}),
          }),
          taxCodeId: quote.taxCodeId,
        })),
      );
    }
    if (!lines.length) throw new BadRequestException({ code: 'NOTHING_TO_BILL' });

    const doc = await this.invoices.createDraft(tx, ctx, scope, {
      customerId: order.customerId,
      warehouseId: input.warehouseId,
      date: toDate(input.date),
      memo: order.number,
      lines,
    });
    await tx.maintOrder.update({
      where: { id: orderId },
      data: { invoiceId: doc.id },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.invoice', 'maint_order', orderId, {
      number: order.number,
      invoiceId: doc.id,
    });
    return doc;
  }
}
