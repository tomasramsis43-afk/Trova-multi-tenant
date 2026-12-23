import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round, sub } from '@trova/money';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { packOf, packsOn, packsOf } from '../inventory/pack.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { checkProject } from '../projects/project-link.js';
import { nextSalesNumber } from '../sales/posting.js';
import { orderProgress } from './order-matching.js';
import { PurchaseInvoiceService, type PriceInput } from './purchase-invoice.service.js';

export const ORDER_DOC = 'purchases.order';

export type PurchaseOrderInput = PriceInput & { expectedDate?: Date };

type OrderStatus = 'draft' | 'pending_approval' | 'confirmed' | 'closed' | 'rejected' | 'cancelled';

/**
 * Purchase orders: draft, confirm (through approval when a policy asks), then receive and bill
 * in as many parts as it takes. An order itself moves no stock and no money.
 */
@Injectable()
export class PurchaseOrderService implements OnModuleInit {
  constructor(
    private readonly invoices: PurchaseInvoiceService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(ORDER_DOC, async (tx, req) => {
      const ctx = { tenantId: req.tenantId, userId: req.requestedBy };
      if (req.status === 'approved') await this.markConfirmed(tx, ctx, req.docId);
      else if (req.status === 'rejected') await this.setStatus(tx, req.docId, 'rejected');
      else if (req.status === 'cancelled') await this.setStatus(tx, req.docId, 'draft');
    });
  }

  async createDraft(
    tx: TenantTx,
    ctx: StockCtx,
    input: PurchaseOrderInput,
  ): Promise<{ id: string }> {
    await checkProject(tx, input.projectId);
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    const doc = await tx.purchaseOrder.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.purchaseOrderLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, orderId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: PurchaseOrderInput,
  ): Promise<void> {
    const { projectId: was } = await this.expect(tx, id, 'draft');
    await checkProject(tx, input.projectId === undefined ? was : input.projectId, { was });
    const keptPacks = packsOn(
      await tx.purchaseOrderLine.findMany({
        where: { orderId: id },
        select: { itemId: true, packUnit: true, packFactor: true },
      }),
    );
    const { header, lines } = await this.build(tx, ctx.tenantId, { ...input, keptPacks });
    await tx.purchaseOrder.update({ where: { id }, data: header, select: { id: true } });
    await tx.purchaseOrderLine.deleteMany({ where: { orderId: id } });
    await tx.purchaseOrderLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, orderId: id })),
    });
  }

  async confirm(tx: TenantTx, ctx: StockCtx, id: string) {
    const doc = await this.expect(tx, id, 'draft');
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: ORDER_DOC,
      docId: id,
      facts: {
        amount: doc.total.toFixed(),
        currency: tenant.baseCurrency,
        branchId: doc.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await this.setStatus(tx, id, 'pending_approval');
      return { status: 'pending_approval' as const, requestId: res.requestId! };
    }
    return { status: 'confirmed' as const, number: await this.markConfirmed(tx, ctx, id) };
  }

  /** Call the order off. Once anything was received or billed, close it instead. */
  async cancel(tx: TenantTx, ctx: StockCtx, id: string): Promise<void> {
    await this.expect(tx, id, 'draft', 'confirmed');
    const progress = [...(await orderProgress(tx, [id])).values()];
    if (progress.some((p) => compare(p.received, '0') > 0 || compare(p.billed, '0') > 0)) {
      throw new ConflictException({ code: 'ORDER_IN_PROGRESS' });
    }
    await this.setStatus(tx, id, 'cancelled');
    await this.audit(tx, ctx, id, 'purchases.order.cancel', {});
  }

  /** The rest is not coming: no more receipts, but what did arrive can still be billed. */
  async close(tx: TenantTx, ctx: StockCtx, id: string): Promise<void> {
    await this.expect(tx, id, 'confirmed');
    await this.setStatus(tx, id, 'closed');
    await this.audit(tx, ctx, id, 'purchases.order.close', {});
  }

  /** What an invoice for this order can hold now: received and not billed, and open services. */
  async billable(tx: TenantTx, id: string) {
    const order = await tx.purchaseOrder.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const progress = await orderProgress(tx, [id]);
    const received = await tx.goodsReceiptLine.findMany({
      where: { receipt: { orderId: id, status: 'posted' } },
      include: { receipt: { select: { number: true } } },
      orderBy: [{ receipt: { postedAt: 'asc' } }, { lineNo: 'asc' }],
    });
    const billed = await tx.purchaseInvoiceLine.groupBy({
      by: ['receiptLineId'],
      where: {
        receiptLineId: { in: received.map((r) => r.id) },
        invoice: { status: { in: ['posted', 'pending_approval'] } },
      },
      _sum: { qty: true },
    });
    const taken = new Map(billed.map((b) => [b.receiptLineId, b._sum.qty?.toFixed() ?? '0']));

    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: order.lines.map((l) => l.itemId) } },
          select: { id: true, sku: true, nameAr: true },
        })
      ).map((i) => [i.id, i]),
    );
    const open = order.lines.flatMap((l) => {
      const row = (qty: string, extra: object) => {
        // A part that is a whole number of packs is billed in packs; any other in the base unit.
        const pack = packOf(l);
        const packs = pack && packsOf(qty, pack.factor);
        // The line's discount spreads over its quantity.
        let discount = round(div(mul(l.discount.toFixed(), qty), l.qty.toFixed(), 10), 6);
        // A free line stays free where the rounded base price falls just short of the discount.
        const worth = mul(packs ?? qty, packs ? pack!.unitPrice : l.unitPrice.toFixed());
        if (compare(qty, '0') > 0 && compare(discount, worth) > 0) {
          discount = round(worth, 6, 'down');
        }
        return {
          orderLineId: l.id,
          receiptLineId: null as string | null,
          receiptNumber: null as string | null,
          lotCode: null as string | null,
          itemId: l.itemId,
          sku: items.get(l.itemId)!.sku,
          itemName: items.get(l.itemId)!.nameAr,
          description: l.description,
          qty,
          unitPrice: l.unitPrice.toFixed(),
          pack: packs ? { ...pack!, qty: add('0', packs) } : null,
          discount,
          taxCodeId: l.taxCodeId,
          ...extra,
        };
      };
      if (!l.isStocked) return [row(sub(l.qty.toFixed(), progress.get(l.id)!.billed), {})];
      return received
        .filter((r) => r.orderLineId === l.id)
        .map((r) =>
          row(sub(r.qty.toFixed(), taken.get(r.id) ?? '0'), {
            receiptLineId: r.id,
            receiptNumber: r.receipt.number,
            lotCode: r.lotCode,
          }),
        );
    });
    return {
      orderId: id,
      number: order.number,
      supplierId: order.supplierId,
      warehouseId: order.warehouseId,
      lines: open.filter((l) => compare(l.qty, '0') > 0),
    };
  }

  // ---------- internals ----------

  private async build(tx: TenantTx, tenantId: string, input: PurchaseOrderInput) {
    const { expectedDate, ...rest } = input;
    if (expectedDate && expectedDate < input.date) {
      throw new BadRequestException({ code: 'EXPECTED_BEFORE_ORDER' });
    }
    const priced = await this.invoices.price(tx, tenantId, rest);
    const stocked = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: rest.lines.map((l) => l.itemId) } },
          select: { id: true, isStocked: true },
        })
      ).map((i) => [i.id, i.isStocked]),
    );
    const header: Omit<typeof priced.header, 'dueDate'> & { dueDate?: Date } = { ...priced.header };
    delete header.dueDate;
    return {
      header: { ...header, expectedDate: expectedDate ?? null, projectId: input.projectId },
      // Which lot arrives is known at receipt, not here.
      lines: priced.lines.map(
        ({
          lotCode: _lot,
          expiryDate: _expiry,
          fxUnitPrice: _price,
          fxDiscount: _discount,
          fxNet: _net,
          fxTax: _tax,
          ...l
        }) => ({ ...l, isStocked: stocked.get(l.itemId)! }),
      ),
    };
  }

  /** Locks the order and checks it is in one of the given states. */
  private async expect(tx: TenantTx, id: string, ...states: OrderStatus[]) {
    await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseOrder.findUnique({
      where: { id },
      select: { status: true, total: true, branchId: true, projectId: true },
    });
    if (!doc) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    if (!states.includes(doc.status)) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: doc.status });
    }
    return doc;
  }

  private async setStatus(tx: TenantTx, id: string, status: OrderStatus): Promise<void> {
    await tx.purchaseOrder.update({ where: { id }, data: { status }, select: { id: true } });
  }

  private async markConfirmed(tx: TenantTx, ctx: StockCtx, id: string): Promise<string> {
    const doc = await tx.purchaseOrder.findUniqueOrThrow({
      where: { id },
      select: { date: true, branchId: true },
    });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: doc.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      doc.branchId,
      branch.code,
      'PO',
      doc.date.getUTCFullYear(),
    );
    await tx.purchaseOrder.update({
      where: { id },
      data: { status: 'confirmed', number },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, 'purchases.order.confirm', { number });
    return number;
  }

  private audit(tx: TenantTx, ctx: StockCtx, id: string, action: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'purchase_order',
      entityId: id,
      after,
    });
  }
}
