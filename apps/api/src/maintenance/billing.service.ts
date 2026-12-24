import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { liveInvoices } from '../projects/billed.js';
import { SalesInvoiceService, type InvoiceLineInput } from '../sales/sales-invoice.service.js';
import { audit, type Ctx } from './common.js';
import { lockOrder } from './orders.service.js';

export interface MaintInvoiceInput {
  date: string;
  warehouseId: string;
  itemId: string;
  taxCodeId: string;
  parts: { itemId: string; unitPrice: string }[];
  charges: { description: string; amount: string }[];
}

/**
 * Bills a finished order to the customer whose equipment it was. The parts already left stock
 * when they were issued, so they are billed as lines of a service item.
 */
@Injectable()
export class MaintBillingService {
  constructor(private readonly invoices: SalesInvoiceService) {}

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

    const used = await tx.maintPartLine.findMany({
      where: { issue: { orderId } },
      select: {
        itemId: true,
        qty: true,
        returnedQty: true,
        item: { select: { nameAr: true, salePrice: true } },
      },
      orderBy: [{ issueId: 'asc' }, { lineNo: 'asc' }],
    });
    const parts = new Map<string, { name: string; qty: string; price?: string }>();
    for (const l of used) {
      const qty = sub(l.qty.toFixed(), l.returnedQty.toFixed());
      if (compare(qty, '0') <= 0) continue;
      parts.set(l.itemId, {
        name: l.item.nameAr,
        qty: add(parts.get(l.itemId)?.qty ?? '0', qty),
        price: l.item.salePrice?.toFixed(),
      });
    }
    const line = (description: string, qty: string, unitPrice: string): InvoiceLineInput => ({
      itemId: input.itemId,
      taxCodeId: input.taxCodeId,
      description,
      qty,
      unitPrice,
    });
    const lines = [...parts].map(([itemId, p]) => {
      const price = input.parts.find((x) => x.itemId === itemId)?.unitPrice ?? p.price;
      if (price === undefined) throw new BadRequestException({ code: 'PART_PRICE_MISSING' });
      return line(p.name, p.qty, price);
    });
    lines.push(...input.charges.map((c) => line(c.description, '1', c.amount)));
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
