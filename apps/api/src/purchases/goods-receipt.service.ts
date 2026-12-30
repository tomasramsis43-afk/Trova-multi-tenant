import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { writeAudit } from '../common/audit.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { tagProject } from '../projects/project-link.js';
import { assertReceiptInspected } from '../manufacturing/quality-gate.js';
import { controlAccount, costAdjustmentLines, nextSalesNumber } from '../sales/posting.js';
import { orderProgress, shareOfRest } from './order-matching.js';

export interface GoodsReceiptInput {
  orderId: string;
  date: Date;
  deliveryRef?: string;
  memo?: string;
  /** One order line may appear more than once: a line for each lot or serial number. */
  lines: { orderLineId: string; qty: string; lotCode?: string; expiryDate?: Date }[];
}

/**
 * Goods receipts against a confirmed order. Posting takes the goods into stock at the order's
 * price before tax and credits goods received not invoiced until the supplier's invoice arrives.
 * A mistake is reversed whole, while nothing on it has been billed.
 */
@Injectable()
export class GoodsReceiptService {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
  ) {}

  async createDraft(
    tx: TenantTx,
    ctx: StockCtx,
    input: GoodsReceiptInput,
  ): Promise<{ id: string }> {
    const { header, lines } = await this.build(tx, input);
    const doc = await tx.goodsReceipt.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.goodsReceiptLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, receiptId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: GoodsReceiptInput,
  ): Promise<void> {
    await this.lock(tx, id, 'draft');
    const { header, lines } = await this.build(tx, input);
    await tx.goodsReceipt.update({ where: { id }, data: header, select: { id: true } });
    await tx.goodsReceiptLine.deleteMany({ where: { receiptId: id } });
    await tx.goodsReceiptLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, receiptId: id })),
    });
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.lock(tx, id, 'draft');
    await tx.goodsReceipt.delete({ where: { id }, select: { id: true } });
  }

  async post(tx: TenantTx, ctx: StockCtx, id: string): Promise<{ number: string }> {
    const doc = await this.lock(tx, id, 'draft');
    // Locks the order, so two receipts together can never exceed it.
    const { orderLines, progress } = await this.build(tx, {
      orderId: doc.orderId,
      date: doc.date,
      lines: doc.lines.map((l) => ({ orderLineId: l.orderLineId, qty: l.qty.toFixed() })),
    });
    // Everything on the draft was rejected at inspection: there is nothing to take in.
    if (!doc.lines.length) throw new ConflictException({ code: 'RECEIPT_EMPTY' });
    await assertReceiptInspected(
      tx,
      id,
      doc.lines.map((l) => ({
        itemId: l.itemId,
        orderLineId: l.orderLineId,
        lotCode: l.lotCode,
        qty: l.qty.toFixed(),
      })),
    );
    const { currency, branchCode } = await this.context(tx, ctx, doc.branchId);

    let value = '0';
    let adjustment = '0';
    for (const l of doc.lines) {
      const ordered = orderLines.get(l.orderLineId)!;
      const before = progress.get(l.orderLineId)!;
      const qty = l.qty.toFixed();
      const lineValue = shareOfRest(
        sub(ordered.net.toFixed(), before.receivedValue),
        sub(ordered.qty.toFixed(), before.received),
        qty,
        currency,
      );
      before.received = add(before.received, qty);
      before.receivedValue = add(before.receivedValue, lineValue);
      const r = await this.stock.receive(tx, ctx, {
        kind: 'purchase_receipt',
        itemId: l.itemId,
        warehouseId: doc.warehouseId,
        date: doc.date,
        sourceType: 'goods_receipt',
        sourceId: id,
        qty,
        totalCost: lineValue,
        lotCode: l.lotCode ?? undefined,
        expiryDate: l.expiryDate ?? undefined,
        idempotencyKey: `grn:${id}:${l.lineNo}`,
      });
      await tx.goodsReceiptLine.update({
        where: { id: l.id },
        data: { value: lineValue },
        select: { id: true },
      });
      value = add(value, lineValue);
      adjustment = add(adjustment, r.costAdjustment);
    }

    const lines: LineInput[] = [];
    if (!isZero(value)) {
      lines.push(
        { accountId: await controlAccount(tx, 'inventory'), debit: value },
        {
          accountId: await controlAccount(tx, 'grni'),
          credit: value,
          partyType: 'supplier',
          partyId: doc.supplierId,
          description: 'Goods received',
        },
      );
    }
    lines.push(...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, currency)));
    // Free goods write no entry.
    const entry = lines.length
      ? await this.journal.postSystemEntry(tx, ctx, {
          date: doc.date,
          branchId: doc.branchId,
          sourceType: 'purchases.receipt',
          sourceId: id,
          memo: doc.memo ?? undefined,
          lines,
        })
      : null;
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      doc.branchId,
      branchCode,
      'GRN',
      doc.date.getUTCFullYear(),
    );
    await tx.goodsReceipt.update({
      where: { id },
      data: {
        status: 'posted',
        number,
        value,
        journalEntryId: entry?.id ?? null,
        postedBy: ctx.userId,
        postedAt: new Date(),
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, 'purchases.receipt.post', {
      number,
      journalNumber: entry?.number ?? null,
      value,
    });
    return { number };
  }

  /**
   * Undo a posted receipt before it is billed. The goods leave at their current cost; the
   * difference from what they came in at goes to the purchases expense account.
   */
  async reverse(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: { date: Date; reason: string },
  ): Promise<void> {
    const doc = await this.lock(tx, id, 'posted');
    await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${doc.orderId}::uuid FOR UPDATE`;
    if (input.date < doc.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_RECEIPT' });
    const billed = await tx.purchaseInvoiceLine.count({
      where: {
        receiptLineId: { in: doc.lines.map((l) => l.id) },
        invoice: { status: { in: ['posted', 'pending_approval'] } },
      },
    });
    if (billed > 0) throw new ConflictException({ code: 'RECEIPT_BILLED' });
    const { currency } = await this.context(tx, ctx, doc.branchId);

    let cost = '0';
    for (const l of doc.lines) {
      const r = await this.stock.issue(tx, ctx, {
        kind: 'return_out',
        itemId: l.itemId,
        warehouseId: doc.warehouseId,
        date: input.date,
        sourceType: 'goods_receipt_reversal',
        sourceId: id,
        qty: l.qty.toFixed(),
        lotCode: l.lotCode ?? undefined,
        idempotencyKey: `grnr:${id}:${l.lineNo}`,
      });
      cost = add(cost, r.totalCost);
    }
    const costAmount = roundToCurrency(cost, currency);
    const value = doc.value.toFixed();
    const variance = sub(value, costAmount);

    const lines: LineInput[] = [];
    if (!isZero(value)) {
      lines.push({
        accountId: await controlAccount(tx, 'grni'),
        debit: value,
        partyType: 'supplier',
        partyId: doc.supplierId,
        description: 'Goods receipt reversal',
      });
    }
    if (!isZero(costAmount)) {
      lines.push({ accountId: await controlAccount(tx, 'inventory'), credit: costAmount });
    }
    if (!isZero(variance)) {
      const settings = await tx.purchaseSettings.findUnique({ where: { tenantId: ctx.tenantId } });
      if (!settings) throw new ConflictException({ code: 'PURCHASE_SETTINGS_MISSING' });
      const accountId = settings.expenseAccountId;
      lines.push(
        compare(variance, '0') > 0
          ? { accountId, credit: variance }
          : { accountId, debit: sub('0', variance) },
      );
    }
    const order = await tx.purchaseOrder.findUniqueOrThrow({
      where: { id: doc.orderId },
      select: { projectId: true },
    });
    await tagProject(tx, lines, order.projectId);
    const entry = lines.length
      ? await this.journal.postSystemEntry(tx, ctx, {
          date: input.date,
          branchId: doc.branchId,
          sourceType: 'purchases.receipt_reversal',
          sourceId: id,
          memo: input.reason,
          lines,
        })
      : null;
    await tx.goodsReceipt.update({
      where: { id },
      data: {
        status: 'reversed',
        reversalDate: input.date,
        reversalReason: input.reason,
        reversalEntryId: entry?.id ?? null,
        reversedBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, 'purchases.receipt.reverse', {
      reason: input.reason,
      journalNumber: entry?.number ?? null,
    });
  }

  // ---------- internals ----------

  private async context(tx: TenantTx, ctx: StockCtx, branchId: string) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: branchId },
      select: { code: true },
    });
    return { currency: tenant.baseCurrency, branchCode: branch.code };
  }

  private async lock(tx: TenantTx, id: string, status: 'draft' | 'posted') {
    await tx.$executeRaw`SELECT 1 FROM goods_receipts WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.goodsReceipt.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!doc) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    if (doc.status !== status) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: doc.status });
    }
    return doc;
  }

  /** Checks the receipt against its order, which it locks. */
  private async build(tx: TenantTx, input: GoodsReceiptInput) {
    await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;
    const order = await tx.purchaseOrder.findUnique({
      where: { id: input.orderId },
      include: { lines: true },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    if (order.status !== 'confirmed') throw new ConflictException({ code: 'ORDER_NOT_CONFIRMED' });
    if (input.date < order.date) throw new BadRequestException({ code: 'RECEIPT_BEFORE_ORDER' });

    const orderLines = new Map(order.lines.map((l) => [l.id, l]));
    const progress = await orderProgress(tx, [input.orderId]);
    const taken = new Map<string, string>();
    const lines = input.lines.map((l, i) => {
      const line = orderLines.get(l.orderLineId);
      if (!line) throw new BadRequestException({ code: 'ORDER_LINE_NOT_FOUND' });
      if (!line.isStocked) throw new BadRequestException({ code: 'ITEM_NOT_STOCKED' });
      if (compare(l.qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      const left = sub(line.qty.toFixed(), progress.get(line.id)!.received);
      const asked = add(taken.get(line.id) ?? '0', l.qty);
      if (compare(asked, left) > 0) {
        throw new ConflictException({
          code: 'RECEIPT_EXCEEDS_ORDERED',
          orderLineNo: line.lineNo,
          remaining: left,
        });
      }
      taken.set(line.id, asked);
      return {
        lineNo: i + 1,
        orderLineId: line.id,
        itemId: line.itemId,
        qty: l.qty,
        lotCode: l.lotCode ?? null,
        expiryDate: l.expiryDate ?? null,
      };
    });
    return {
      header: {
        orderId: input.orderId,
        branchId: order.branchId,
        warehouseId: order.warehouseId,
        supplierId: order.supplierId,
        date: input.date,
        deliveryRef: input.deliveryRef ?? null,
        memo: input.memo ?? null,
      },
      lines,
      orderLines,
      progress,
    };
  }

  private audit(tx: TenantTx, ctx: StockCtx, id: string, action: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'goods_receipt',
      entityId: id,
      after,
    });
  }
}
