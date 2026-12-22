import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { nextSalesNumber } from '../sales/posting.js';
import { PurchaseOrderService } from './purchase-order.service.js';

export interface RequestInput {
  warehouseId: string;
  date: Date;
  neededDate?: Date;
  memo?: string;
  lines: { itemId: string; qty: string; description?: string }[];
}

export interface QuoteInput {
  supplierId: string;
  date: Date;
  validUntil?: Date;
  memo?: string;
  prices: { requestLineId: string; unitPrice: string; taxCodeId: string }[];
}

type Status = 'draft' | 'submitted' | 'approved' | 'ordered' | 'rejected' | 'cancelled';

/**
 * What a company needs before it is priced: asked for, approved, quoted by suppliers, and
 * turned into a purchase order from the chosen quote. Moves no stock and no money.
 */
@Injectable()
export class PurchaseRequestService {
  constructor(private readonly orders: PurchaseOrderService) {}

  async createDraft(tx: TenantTx, ctx: StockCtx, input: RequestInput): Promise<{ id: string }> {
    const { header, lines } = await this.build(tx, input);
    const doc = await tx.purchaseRequest.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.purchaseRequestLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, requestId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(tx: TenantTx, ctx: StockCtx, id: string, input: RequestInput): Promise<void> {
    await this.expect(tx, id, 'draft');
    const { header, lines } = await this.build(tx, input);
    await tx.purchaseRequest.update({ where: { id }, data: header, select: { id: true } });
    await tx.purchaseRequestLine.deleteMany({ where: { requestId: id } });
    await tx.purchaseRequestLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, requestId: id })),
    });
  }

  async submit(tx: TenantTx, ctx: StockCtx, id: string): Promise<{ number: string }> {
    const doc = await this.expect(tx, id, 'draft');
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: doc.branchId },
      select: { code: true },
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      doc.branchId,
      branch.code,
      'RQ',
      doc.date.getUTCFullYear(),
    );
    await tx.purchaseRequest.update({
      where: { id },
      data: { status: 'submitted', number },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, 'purchases.request.submit', { number });
    return { number };
  }

  async decide(tx: TenantTx, ctx: StockCtx, id: string, approve: boolean, reason?: string) {
    await this.expect(tx, id, 'submitted');
    const status = approve ? ('approved' as const) : ('rejected' as const);
    await tx.purchaseRequest.update({
      where: { id },
      data: {
        status,
        decidedBy: ctx.userId,
        decidedAt: new Date(),
        rejectReason: approve ? null : (reason ?? null),
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, `purchases.request.${approve ? 'approve' : 'reject'}`, {});
  }

  /** The one who asked may withdraw it; so may whoever can approve. */
  async cancel(tx: TenantTx, ctx: StockCtx, id: string, mayDecide: boolean): Promise<void> {
    const doc = await this.expect(tx, id, 'draft', 'submitted', 'approved');
    if (!mayDecide && doc.createdBy !== ctx.userId) {
      throw new ForbiddenException({ code: 'ONLY_REQUESTER_CAN_CANCEL' });
    }
    await tx.purchaseRequest.update({
      where: { id },
      data: { status: 'cancelled' },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, 'purchases.request.cancel', {});
  }

  /** One quote per supplier: saving again replaces it. */
  async saveQuote(tx: TenantTx, ctx: StockCtx, id: string, input: QuoteInput): Promise<void> {
    await this.expect(tx, id, 'approved');
    const supplier = await tx.supplier.findUnique({
      where: { id: input.supplierId },
      select: { isActive: true },
    });
    if (!supplier?.isActive) throw new BadRequestException({ code: 'SUPPLIER_NOT_FOUND' });
    const lines = await tx.purchaseRequestLine.findMany({
      where: { requestId: id },
      select: { id: true },
    });
    const priced = new Set(input.prices.map((p) => p.requestLineId));
    if (
      input.prices.length !== lines.length ||
      priced.size !== lines.length ||
      !lines.every((l) => priced.has(l.id))
    ) {
      throw new BadRequestException({ code: 'QUOTE_LINES_MISMATCH' });
    }
    const codes = [...new Set(input.prices.map((p) => p.taxCodeId))];
    const found = await tx.taxCode.count({ where: { id: { in: codes }, isActive: true } });
    if (found !== codes.length) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    const data = {
      date: input.date,
      validUntil: input.validUntil ?? null,
      memo: input.memo ?? null,
      prices: input.prices,
      createdBy: ctx.userId,
    };
    await tx.supplierQuote.upsert({
      where: { requestId_supplierId: { requestId: id, supplierId: input.supplierId } },
      create: { ...data, tenantId: ctx.tenantId, requestId: id, supplierId: input.supplierId },
      update: data,
      select: { id: true },
    });
  }

  /** The chosen quote becomes a draft purchase order, confirmed like any other. */
  async order(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    quoteId: string,
    date: Date,
  ): Promise<{ orderId: string }> {
    await tx.$executeRaw`SELECT 1 FROM purchase_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseRequest.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!doc) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
    // An order that was called off leaves the request free to be ordered again.
    const dropped =
      doc.status === 'ordered' &&
      (await tx.purchaseOrder.count({
        where: { id: doc.orderId!, status: { in: ['cancelled', 'rejected'] } },
      })) > 0;
    if (doc.status !== 'approved' && !dropped) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: doc.status });
    }
    const quote = await tx.supplierQuote.findFirst({ where: { id: quoteId, requestId: id } });
    if (!quote) throw new NotFoundException({ code: 'QUOTE_NOT_FOUND' });
    const prices = new Map(
      (quote.prices as unknown as QuoteInput['prices']).map((p) => [p.requestLineId, p]),
    );
    const order = await this.orders.createDraft(tx, ctx, {
      supplierId: quote.supplierId,
      warehouseId: doc.warehouseId,
      date,
      ...(doc.neededDate && doc.neededDate >= date ? { expectedDate: doc.neededDate } : {}),
      ...(doc.memo ? { memo: doc.memo } : {}),
      lines: doc.lines.map((l) => ({
        itemId: l.itemId,
        qty: l.qty.toFixed(),
        ...(l.description ? { description: l.description } : {}),
        unitPrice: prices.get(l.id)!.unitPrice,
        taxCodeId: prices.get(l.id)!.taxCodeId,
      })),
    });
    await tx.purchaseRequest.update({
      where: { id },
      data: { status: 'ordered', orderId: order.id },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, 'purchases.request.order', { orderId: order.id, quoteId });
    return { orderId: order.id };
  }

  // ---------- internals ----------

  private async build(tx: TenantTx, input: RequestInput) {
    if (input.neededDate && input.neededDate < input.date) {
      throw new BadRequestException({ code: 'NEEDED_BEFORE_REQUEST' });
    }
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true, branchId: true },
    });
    if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    const ids = [...new Set(input.lines.map((l) => l.itemId))];
    const items = await tx.item.count({ where: { id: { in: ids }, isActive: true } });
    if (items !== ids.length) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    return {
      header: {
        branchId: wh.branchId,
        warehouseId: input.warehouseId,
        date: input.date,
        neededDate: input.neededDate ?? null,
        memo: input.memo ?? null,
      },
      lines: input.lines.map((l, i) => ({
        lineNo: i + 1,
        itemId: l.itemId,
        qty: l.qty,
        description: l.description ?? null,
      })),
    };
  }

  /** Locks the request and checks it is in one of the given states. */
  private async expect(tx: TenantTx, id: string, ...states: Status[]) {
    await tx.$executeRaw`SELECT 1 FROM purchase_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseRequest.findUnique({
      where: { id },
      select: { status: true, branchId: true, date: true, createdBy: true },
    });
    if (!doc) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
    if (!states.includes(doc.status)) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: doc.status });
    }
    return doc;
  }

  private audit(tx: TenantTx, ctx: StockCtx, id: string, action: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'purchase_request',
      entityId: id,
      after,
    });
  }
}
