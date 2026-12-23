import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { tagProject } from '../projects/project-link.js';
import { controlAccount, nextSalesNumber } from '../sales/posting.js';
import type { PurchasePostResult } from './purchase-invoice.service.js';

export const RETURN_DOC = 'purchases.return';

export interface ReturnInput {
  invoiceId: string;
  date: Date;
  /** Printed on the note; tax rules require one. */
  reason: string;
  lines: { invoiceLineNo: number; qty: string }[];
}

/**
 * Purchase returns. Takes back part of a posted purchase invoice at the invoice's own prices and
 * tax. Stock leaves at its current cost; the difference from the invoice price goes to the
 * purchases expense account.
 */
@Injectable()
export class PurchaseReturnService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(RETURN_DOC, async (tx, req) => {
      if (req.status === 'approved') {
        await this.post(tx, { tenantId: req.tenantId, userId: req.requestedBy }, req.docId);
        return;
      }
      const status =
        req.status === 'rejected' ? 'rejected' : req.status === 'cancelled' ? 'draft' : null;
      if (status) {
        await tx.purchaseReturn.update({
          where: { id: req.docId },
          data: { status },
          select: { id: true },
        });
      }
    });
  }

  async createDraft(tx: TenantTx, ctx: StockCtx, input: ReturnInput): Promise<{ id: string }> {
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    const doc = await tx.purchaseReturn.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.purchaseReturnLine.createMany({
      data: this.rows(lines, ctx.tenantId, doc.id),
    });
    return doc;
  }

  async replaceDraft(tx: TenantTx, ctx: StockCtx, id: string, input: ReturnInput): Promise<void> {
    await this.editable(tx, id);
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    await tx.purchaseReturn.update({ where: { id }, data: header, select: { id: true } });
    await tx.purchaseReturnLine.deleteMany({ where: { returnId: id } });
    await tx.purchaseReturnLine.createMany({
      data: this.rows(lines, ctx.tenantId, id),
    });
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.editable(tx, id);
    await tx.purchaseReturn.delete({ where: { id }, select: { id: true } });
  }

  async postOrSubmit(tx: TenantTx, ctx: StockCtx, id: string): Promise<PurchasePostResult> {
    await this.editable(tx, id);
    const doc = await tx.purchaseReturn.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, total: true },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: RETURN_DOC,
      docId: id,
      facts: {
        amount: doc.total.toFixed(),
        currency: tenant.baseCurrency,
        branchId: doc.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await tx.purchaseReturn.update({
        where: { id },
        data: { status: 'pending_approval' },
        select: { id: true },
      });
      return { status: 'pending_approval', requestId: res.requestId! };
    }
    return { status: 'posted', number: await this.post(tx, ctx, id) };
  }

  async post(tx: TenantTx, ctx: StockCtx, id: string): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM purchase_returns WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseReturn.findUnique({
      where: { id },
      select: {
        status: true,
        invoiceId: true,
        date: true,
        reason: true,
        netTotal: true,
        taxTotal: true,
        total: true,
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'RETURN_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'RETURN_NOT_OPEN' });
    }
    // Notes on one invoice queue up here, so together they can never exceed it.
    await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${doc.invoiceId}::uuid FOR UPDATE`;

    const { header, lines: fresh } = await this.build(tx, ctx.tenantId, {
      invoiceId: doc.invoiceId,
      date: doc.date,
      reason: doc.reason,
      lines: doc.lines.map((l) => ({ invoiceLineNo: l.invoiceLineNo, qty: l.qty.toFixed() })),
    });
    // Another note posted since this one was saved can move a rounding cent: save it again.
    if (
      fresh.some(
        (l, i) =>
          compare(l.net, doc.lines[i]!.net.toFixed()) !== 0 ||
          compare(l.tax, doc.lines[i]!.tax.toFixed()) !== 0,
      )
    ) {
      throw new ConflictException({ code: 'RETURN_STALE' });
    }

    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: header.branchId },
      select: { code: true },
    });

    let cost = '0';
    let stockNet = '0';
    let expense = '0';
    for (const l of fresh) {
      // Goods of an order came in with their receipt, any others with the invoice itself.
      const received = await tx.purchaseInvoiceLine.findFirst({
        where: {
          invoiceId: doc.invoiceId,
          lineNo: l.invoiceLineNo,
          receiptLineId: { not: null },
        },
        select: { itemId: true, lotCode: true },
      });
      const bought =
        received ??
        (await tx.stockMove.findFirst({
          where: { idempotencyKey: `pinv:${doc.invoiceId}:${l.invoiceLineNo}` },
          select: { itemId: true, lotCode: true },
        }));
      // A line that never moved stock was booked to expense.
      if (!bought) {
        expense = add(expense, l.net);
        continue;
      }
      const r = await this.stock.issue(tx, ctx, {
        kind: 'return_out',
        itemId: bought.itemId,
        warehouseId: header.warehouseId,
        date: doc.date,
        sourceType: 'purchase_return',
        sourceId: id,
        qty: l.qty,
        lotCode: bought.lotCode ?? undefined,
        idempotencyKey: `pret:${id}:${l.lineNo}`,
      });
      cost = add(cost, r.totalCost);
      stockNet = add(stockNet, l.net);
    }
    const costAmount = roundToCurrency(cost, tenant.baseCurrency);
    const variance = sub(stockNet, costAmount);

    const tax = doc.taxTotal.toFixed();
    const total = doc.total.toFixed();
    const lines: LineInput[] = [
      {
        accountId: await controlAccount(tx, 'ap'),
        debit: total,
        partyType: 'supplier',
        partyId: header.supplierId,
        description: 'Purchase return',
      },
    ];
    if (!isZero(tax)) {
      lines.push({ accountId: await controlAccount(tx, 'vat_input'), credit: tax });
    }
    if (!isZero(costAmount)) {
      lines.push({ accountId: await controlAccount(tx, 'inventory'), credit: costAmount });
    }
    if (!isZero(expense) || !isZero(variance)) {
      const settings = await tx.purchaseSettings.findUnique({
        where: { tenantId: ctx.tenantId },
      });
      if (!settings) throw new ConflictException({ code: 'PURCHASE_SETTINGS_MISSING' });
      const accountId = settings.expenseAccountId;
      if (!isZero(expense)) lines.push({ accountId, credit: expense });
      if (compare(variance, '0') > 0) lines.push({ accountId, credit: variance });
      if (compare(variance, '0') < 0) lines.push({ accountId, debit: sub('0', variance) });
    }
    const invoice = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: doc.invoiceId },
      select: { projectId: true },
    });
    await tagProject(tx, lines, invoice.projectId);
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: doc.date,
      branchId: header.branchId,
      sourceType: RETURN_DOC,
      sourceId: id,
      memo: doc.reason,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      header.branchId,
      branch.code,
      'PRET',
      doc.date.getUTCFullYear(),
    );
    await tx.purchaseReturn.update({
      where: { id },
      data: {
        status: 'posted',
        number,
        journalEntryId: entry.id,
        postedBy: ctx.userId,
        postedAt: new Date(),
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'purchases.return.post',
      entity: 'purchase_return',
      entityId: id,
      after: { number, journalNumber: entry.number, total, cost: costAmount },
    });
    return number;
  }

  // ---------- internals ----------

  private rows(
    lines: { lineNo: number; invoiceLineNo: number; qty: string; net: string; tax: string }[],
    tenantId: string,
    returnId: string,
  ) {
    return lines.map(({ lineNo, invoiceLineNo, qty, net, tax }) => ({
      tenantId,
      returnId,
      lineNo,
      invoiceLineNo,
      qty,
      net,
      tax,
    }));
  }

  private async editable(tx: TenantTx, id: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM purchase_returns WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseReturn.findUnique({ where: { id }, select: { status: true } });
    if (!doc) throw new NotFoundException({ code: 'RETURN_NOT_FOUND' });
    if (doc.status === 'pending_approval') {
      throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'RETURN_NOT_DRAFT' });
  }

  /**
   * The part of an amount that belongs to `qty`, after `before` was already returned.
   * Rounding the running total means full returns add up to the original exactly.
   */
  private share(
    amount: string,
    soldQty: string,
    before: string,
    qty: string,
    rounding: (v: string) => string,
  ): string {
    const upTo = (q: string) => rounding(div(mul(amount, q), soldQty, 10));
    return sub(upTo(add(before, qty)), upTo(before));
  }

  private async build(tx: TenantTx, tenantId: string, input: ReturnInput) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const money = (v: string) => roundToCurrency(v, tenant.baseCurrency);
    const invoice = await tx.purchaseInvoice.findUnique({
      where: { id: input.invoiceId },
      select: {
        status: true,
        date: true,
        branchId: true,
        warehouseId: true,
        supplierId: true,
        currency: true,
        lines: true,
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (invoice.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NOT_POSTED' });
    // A return would have to take back the debt at the invoice's rate, which is not built.
    if (invoice.currency) throw new ConflictException({ code: 'FX_RETURN_UNSUPPORTED' });
    if (input.date < invoice.date) {
      throw new BadRequestException({ code: 'RETURN_BEFORE_INVOICE' });
    }
    if (new Set(input.lines.map((l) => l.invoiceLineNo)).size !== input.lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const returned = await tx.purchaseReturnLine.groupBy({
      by: ['invoiceLineNo'],
      where: { purchaseReturn: { invoiceId: input.invoiceId, status: 'posted' } },
      _sum: { qty: true },
    });
    const before = new Map(returned.map((r) => [r.invoiceLineNo, r._sum.qty?.toFixed() ?? '0']));
    const sold = new Map(invoice.lines.map((l) => [l.lineNo, l]));

    const lines = input.lines.map((l, i) => {
      const line = sold.get(l.invoiceLineNo);
      if (!line) throw new BadRequestException({ code: 'INVOICE_LINE_NOT_FOUND' });
      if (compare(l.qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      const soldQty = line.qty.toFixed();
      const returnedBefore = before.get(l.invoiceLineNo) ?? '0';
      if (compare(add(returnedBefore, l.qty), soldQty) > 0) {
        throw new ConflictException({
          code: 'RETURN_EXCEEDS_PURCHASED',
          invoiceLineNo: l.invoiceLineNo,
          remaining: sub(soldQty, returnedBefore),
        });
      }
      return {
        lineNo: i + 1,
        invoiceLineNo: l.invoiceLineNo,
        qty: l.qty,
        net: this.share(line.net.toFixed(), soldQty, returnedBefore, l.qty, money),
        tax: this.share(line.tax.toFixed(), soldQty, returnedBefore, l.qty, money),
        soldQty,
        returnedBefore,
      };
    });
    const netTotal = add('0', ...lines.map((l) => l.net));
    const taxTotal = add('0', ...lines.map((l) => l.tax));
    const total = add(netTotal, taxTotal);
    if (isZero(total)) throw new BadRequestException({ code: 'ZERO_VALUE_RETURN' });
    return {
      header: {
        invoiceId: input.invoiceId,
        branchId: invoice.branchId,
        warehouseId: invoice.warehouseId,
        supplierId: invoice.supplierId,
        date: input.date,
        reason: input.reason,
        netTotal,
        taxTotal,
        total,
      },
      lines,
    };
  }
}
