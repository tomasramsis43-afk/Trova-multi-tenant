import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { PurchaseInvoiceService } from '../purchases/purchase-invoice.service.js';
import { audit, type Ctx } from './common.js';

export interface SubcontractInvoiceInput {
  itemId: string;
  taxCodeId: string;
  supplierRef: string;
  date: string;
  amount: string;
}

/** The subcontractor's bill for an order, as a purchase invoice draft of that supplier. */
@Injectable()
export class SubcontractService {
  constructor(private readonly invoices: PurchaseInvoiceService) {}

  /** What the bill is made of: services that take no stock, and the tax codes. */
  async options(tx: TenantTx) {
    const items = await tx.item.findMany({
      where: { isStocked: false, isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { nameAr: 'asc' },
      take: 500,
    });
    const taxCodes = await tx.taxCode.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true, rate: true },
      orderBy: { code: 'asc' },
    });
    return {
      items: items.map((i) => ({ id: i.id, name: i.nameAr })),
      taxCodes: taxCodes.map((t) => ({ id: t.id, name: t.nameAr, rate: t.rate.toFixed() })),
    };
  }

  async bill(tx: TenantTx, ctx: Ctx, orderId: string, input: SubcontractInvoiceInput) {
    await tx.$executeRaw`SELECT 1 FROM mfg_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    const order = await tx.mfgOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    if (!order.subcontractorId) throw new ConflictException({ code: 'ORDER_NOT_SUBCONTRACTED' });
    if (order.status === 'cancelled' || order.status === 'reversed') {
      throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    }
    const item = await tx.item.findUnique({ where: { id: input.itemId } });
    if (!item || item.isStocked) throw new BadRequestException({ code: 'SERVICE_ITEM_REQUIRED' });
    const doc = await this.invoices.createDraft(tx, ctx, {
      supplierId: order.subcontractorId,
      supplierRef: input.supplierRef,
      warehouseId: order.warehouseId,
      date: toDate(input.date),
      memo: order.number,
      lines: [
        {
          itemId: input.itemId,
          taxCodeId: input.taxCodeId,
          qty: '1',
          unitPrice: input.amount,
          description: order.number,
        },
      ],
    });
    await tx.purchaseInvoice.update({
      where: { id: doc.id },
      data: { mfgOrderId: orderId },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.subcontract_invoice', 'mfg_order', orderId, {
      number: order.number,
      invoiceId: doc.id,
    });
    return { id: doc.id };
  }
}
