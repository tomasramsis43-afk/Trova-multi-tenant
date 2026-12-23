import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import {
  add,
  compare,
  currencyDecimals,
  isZero,
  roundToCurrency,
  shareOf,
  sub,
} from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { queueEInvoice } from '../e-invoicing/queue.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { tagProject } from '../projects/project-link.js';
import { controlAccount, costAdjustmentLines, nextSalesNumber } from './posting.js';
import type { InvoicePostResult } from './sales-invoice.service.js';

export const CREDIT_NOTE_DOC = 'sales.credit_note';

export interface CreditNoteInput {
  invoiceId: string;
  date: Date;
  /** Printed on the note; tax rules require one. */
  reason: string;
  lines: { invoiceLineNo: number; qty: string }[];
}

/**
 * Sales returns. A credit note takes back part of a posted invoice at the invoice's own prices
 * and tax, and puts the goods back at the cost they left with.
 */
@Injectable()
export class CreditNoteService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(CREDIT_NOTE_DOC, async (tx, req) => {
      if (req.status === 'approved') {
        await this.post(tx, { tenantId: req.tenantId, userId: req.requestedBy }, req.docId);
        return;
      }
      const status =
        req.status === 'rejected' ? 'rejected' : req.status === 'cancelled' ? 'draft' : null;
      if (status) {
        await tx.salesCreditNote.update({
          where: { id: req.docId },
          data: { status },
          select: { id: true },
        });
      }
    });
  }

  async createDraft(tx: TenantTx, ctx: StockCtx, input: CreditNoteInput): Promise<{ id: string }> {
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    const doc = await tx.salesCreditNote.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.salesCreditNoteLine.createMany({
      data: this.rows(lines, ctx.tenantId, doc.id),
    });
    return doc;
  }

  async replaceDraft(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: CreditNoteInput,
  ): Promise<void> {
    await this.editable(tx, id);
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    await tx.salesCreditNote.update({ where: { id }, data: header, select: { id: true } });
    await tx.salesCreditNoteLine.deleteMany({ where: { creditNoteId: id } });
    await tx.salesCreditNoteLine.createMany({
      data: this.rows(lines, ctx.tenantId, id),
    });
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.editable(tx, id);
    await tx.salesCreditNote.delete({ where: { id }, select: { id: true } });
  }

  async postOrSubmit(tx: TenantTx, ctx: StockCtx, id: string): Promise<InvoicePostResult> {
    await this.editable(tx, id);
    const doc = await tx.salesCreditNote.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, total: true },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: CREDIT_NOTE_DOC,
      docId: id,
      facts: {
        amount: doc.total.toFixed(),
        currency: tenant.baseCurrency,
        branchId: doc.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await tx.salesCreditNote.update({
        where: { id },
        data: { status: 'pending_approval' },
        select: { id: true },
      });
      return { status: 'pending_approval', requestId: res.requestId! };
    }
    return { status: 'posted', number: await this.post(tx, ctx, id) };
  }

  async post(tx: TenantTx, ctx: StockCtx, id: string): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM sales_credit_notes WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesCreditNote.findUnique({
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
    if (!doc) throw new NotFoundException({ code: 'CREDIT_NOTE_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'CREDIT_NOTE_NOT_OPEN' });
    }
    // Notes on one invoice queue up here, so together they can never exceed it.
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${doc.invoiceId}::uuid FOR UPDATE`;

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
      throw new ConflictException({ code: 'CREDIT_NOTE_STALE' });
    }

    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const settings = await tx.salesSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!settings) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: header.branchId },
      select: { code: true },
    });

    let cost = '0';
    let adjustment = '0';
    for (const l of fresh) {
      const sold = await tx.stockMove.findFirst({
        where: { idempotencyKey: `inv:${doc.invoiceId}:${l.invoiceLineNo}` },
        select: { itemId: true, totalCost: true, lotCode: true },
      });
      // A service line never moved stock.
      if (!sold) continue;
      const lineCost = shareOf(
        sold.totalCost.abs().toFixed(),
        l.soldQty,
        l.returnedBefore,
        l.qty,
        6,
      );
      const r = await this.stock.receive(tx, ctx, {
        kind: 'return_in',
        itemId: sold.itemId,
        warehouseId: header.warehouseId,
        date: doc.date,
        sourceType: 'sales_credit_note',
        sourceId: id,
        qty: l.qty,
        totalCost: lineCost,
        lotCode: sold.lotCode ?? undefined,
        idempotencyKey: `crn:${id}:${l.lineNo}`,
      });
      cost = add(cost, r.totalCost);
      adjustment = add(adjustment, r.costAdjustment);
    }
    const costAmount = roundToCurrency(cost, tenant.baseCurrency);

    const net = doc.netTotal.toFixed();
    const tax = doc.taxTotal.toFixed();
    const total = doc.total.toFixed();
    const lines: LineInput[] = [];
    if (!isZero(net)) lines.push({ accountId: settings.returnsAccountId, debit: net });
    if (!isZero(tax)) {
      lines.push({ accountId: await controlAccount(tx, 'vat_output'), debit: tax });
    }
    lines.push({
      accountId: await controlAccount(tx, 'ar'),
      credit: total,
      partyType: 'customer',
      partyId: header.customerId,
      description: 'Credit note',
    });
    if (!isZero(costAmount)) {
      lines.push({ accountId: await controlAccount(tx, 'inventory'), debit: costAmount });
      lines.push({ accountId: settings.cogsAccountId, credit: costAmount });
    }
    // The return belongs to the project of the sale. The cost adjustment below does not: it
    // corrects the cost of other sales.
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: doc.invoiceId },
      select: { projectId: true },
    });
    await tagProject(tx, lines, invoice.projectId);
    lines.push(...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, tenant.baseCurrency)));
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: doc.date,
      branchId: header.branchId,
      sourceType: CREDIT_NOTE_DOC,
      sourceId: id,
      memo: doc.reason,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      header.branchId,
      branch.code,
      'CRN',
      doc.date.getUTCFullYear(),
    );
    await tx.salesCreditNote.update({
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
      action: 'sales.credit_note.post',
      entity: 'sales_credit_note',
      entityId: id,
      after: { number, journalNumber: entry.number, total, cost: costAmount },
    });
    await queueEInvoice(tx, ctx.tenantId, { creditNoteId: id });
    return number;
  }

  // ---------- internals ----------

  private rows(
    lines: { lineNo: number; invoiceLineNo: number; qty: string; net: string; tax: string }[],
    tenantId: string,
    creditNoteId: string,
  ) {
    return lines.map(({ lineNo, invoiceLineNo, qty, net, tax }) => ({
      tenantId,
      creditNoteId,
      lineNo,
      invoiceLineNo,
      qty,
      net,
      tax,
    }));
  }

  private async editable(tx: TenantTx, id: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM sales_credit_notes WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesCreditNote.findUnique({ where: { id }, select: { status: true } });
    if (!doc) throw new NotFoundException({ code: 'CREDIT_NOTE_NOT_FOUND' });
    if (doc.status === 'pending_approval') {
      throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'CREDIT_NOTE_NOT_DRAFT' });
  }

  private async build(tx: TenantTx, tenantId: string, input: CreditNoteInput) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const scale = currencyDecimals(tenant.baseCurrency);
    const invoice = await tx.salesInvoice.findUnique({
      where: { id: input.invoiceId },
      select: {
        status: true,
        date: true,
        branchId: true,
        warehouseId: true,
        customerId: true,
        currency: true,
        lines: true,
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (invoice.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NOT_POSTED' });
    if (invoice.currency) throw new ConflictException({ code: 'FX_CREDIT_NOTE_UNSUPPORTED' });
    if (input.date < invoice.date) {
      throw new BadRequestException({ code: 'CREDIT_NOTE_BEFORE_INVOICE' });
    }
    if (new Set(input.lines.map((l) => l.invoiceLineNo)).size !== input.lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const returned = await tx.salesCreditNoteLine.groupBy({
      by: ['invoiceLineNo'],
      where: { creditNote: { invoiceId: input.invoiceId, status: 'posted' } },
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
          code: 'RETURN_EXCEEDS_SOLD',
          invoiceLineNo: l.invoiceLineNo,
          remaining: sub(soldQty, returnedBefore),
        });
      }
      return {
        lineNo: i + 1,
        invoiceLineNo: l.invoiceLineNo,
        qty: l.qty,
        net: shareOf(line.net.toFixed(), soldQty, returnedBefore, l.qty, scale),
        tax: shareOf(line.tax.toFixed(), soldQty, returnedBefore, l.qty, scale),
        soldQty,
        returnedBefore,
      };
    });
    const netTotal = add('0', ...lines.map((l) => l.net));
    const taxTotal = add('0', ...lines.map((l) => l.tax));
    const total = add(netTotal, taxTotal);
    if (isZero(total)) throw new BadRequestException({ code: 'ZERO_VALUE_CREDIT_NOTE' });
    return {
      header: {
        invoiceId: input.invoiceId,
        branchId: invoice.branchId,
        warehouseId: invoice.warehouseId,
        customerId: invoice.customerId,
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
