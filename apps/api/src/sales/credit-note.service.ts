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
  shareOfGross,
  sub,
} from '@trova/money';
import { realizedAccount, realizedFxLine } from '../accounting/fx.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { queueEInvoice } from '../e-invoicing/queue.js';
import { isOn } from '../integrations/switch.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { tagProject } from '../projects/project-link.js';
import { controlAccount, costAdjustmentLines, nextSalesNumber } from './posting.js';
import {
  isPriceOnly,
  NOTHING_NOTED,
  notedByLine,
  priceShare,
  type NoteLineInput,
} from './price-note.js';
import type { InvoicePostResult } from './sales-invoice.service.js';

export const CREDIT_NOTE_DOC = 'sales.credit_note';

export interface CreditNoteInput {
  invoiceId: string;
  date: Date;
  /** Printed on the note; tax rules require one. */
  reason: string;
  /** All quantities (goods back) or all amounts (a lower price, the goods stay). */
  lines: NoteLineInput[];
}

/**
 * Sales returns. A credit note takes back part of a posted invoice at the invoice's own prices
 * and tax, and puts the goods back at the cost they left with. A note of amounts only lowers the
 * price: nothing moves in stock.
 *
 * A note on a foreign invoice is at the invoice's rate. Line rounding and the rounding of earlier
 * settlements can differ by a halala, so the note that uses up the foreign amount takes all the
 * base value left, and the difference goes to the realised FX account.
 */
@Injectable()
export class CreditNoteService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  private readonly posted: ((tx: TenantTx, ctx: StockCtx, id: string) => Promise<void>)[] = [];

  onPosted(fn: (tx: TenantTx, ctx: StockCtx, id: string) => Promise<void>): void {
    this.posted.push(fn);
  }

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

  async createDraft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    input: CreditNoteInput,
  ): Promise<{ id: string }> {
    await this.requireInvoice(tx, scope, input.invoiceId);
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
    scope: BranchScope,
    id: string,
    input: CreditNoteInput,
  ): Promise<void> {
    await this.editable(tx, scope, id);
    await this.requireInvoice(tx, scope, input.invoiceId);
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    await tx.salesCreditNote.update({ where: { id }, data: header, select: { id: true } });
    await tx.salesCreditNoteLine.deleteMany({ where: { creditNoteId: id } });
    await tx.salesCreditNoteLine.createMany({
      data: this.rows(lines, ctx.tenantId, id),
    });
  }

  async deleteDraft(tx: TenantTx, scope: BranchScope, id: string): Promise<void> {
    await this.editable(tx, scope, id);
    await tx.salesCreditNote.delete({ where: { id }, select: { id: true } });
  }

  async postOrSubmit(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
  ): Promise<InvoicePostResult> {
    await this.editable(tx, scope, id);
    const doc = await tx.salesCreditNote.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, total: true, currency: true },
    });
    // Said now, not to the last approver.
    if (doc.currency) await this.refuseEInvoicing(tx, ctx.tenantId);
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
        customerId: true,
        currency: true,
        fxRate: true,
        fxTotal: true,
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'CREDIT_NOTE_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'CREDIT_NOTE_NOT_OPEN' });
    }
    if (doc.currency) {
      // The e-invoice documents are built from the base amounts, which would be wrong figures.
      await this.refuseEInvoicing(tx, ctx.tenantId);
      // Reversing a receipt locks the customer only: taken first, in the order receipts take them.
      await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${doc.customerId}::uuid FOR UPDATE`;
    }
    // Notes on one invoice queue up here, so together they can never exceed it.
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${doc.invoiceId}::uuid FOR UPDATE`;

    const { header, lines: fresh } = await this.build(tx, ctx.tenantId, {
      invoiceId: doc.invoiceId,
      date: doc.date,
      reason: doc.reason,
      lines: await this.asInput(tx, doc.invoiceId, doc.lines),
    });
    // Another note posted since this one was saved can move a rounding cent: save it again.
    if (
      fresh.some(
        (l, i) =>
          compare(l.net, doc.lines[i]!.net.toFixed()) !== 0 ||
          compare(l.tax, doc.lines[i]!.tax.toFixed()) !== 0 ||
          compare(l.fxNet ?? '0', doc.lines[i]!.fxNet?.toFixed() ?? '0') !== 0 ||
          compare(l.fxTax ?? '0', doc.lines[i]!.fxTax?.toFixed() ?? '0') !== 0,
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
      if (isZero(l.qty)) continue;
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
    const settled = doc.currency
      ? await this.settles(tx, doc.invoiceId, total, doc.fxTotal!.toFixed())
      : total;
    const owed = doc.currency
      ? {
          credit: doc.fxTotal!.toFixed(),
          currency: doc.currency,
          fxRate: doc.fxRate!.toFixed(),
          baseAmount: settled,
        }
      : { credit: total };
    const lines: LineInput[] = [];
    if (!isZero(net)) lines.push({ accountId: settings.returnsAccountId, debit: net });
    if (!isZero(tax)) {
      lines.push({ accountId: await controlAccount(tx, 'vat_output'), debit: tax });
    }
    // Goods returned after their whole price was taken off are worth nothing.
    if (!isZero(total)) {
      lines.push({
        accountId: await controlAccount(tx, 'ar'),
        ...owed,
        partyType: 'customer',
        partyId: header.customerId,
        description: 'Credit note',
      });
    }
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
    if (compare(total, settled) !== 0) {
      const account = await realizedAccount(tx, ctx.tenantId);
      lines.push(realizedFxLine(account, 'receivable', total, settled)!);
    }
    // Worth nothing and moving no cost: there is nothing to record.
    if (!lines.length) throw new BadRequestException({ code: 'ZERO_VALUE_CREDIT_NOTE' });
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
        settledBase: compare(total, settled) === 0 ? null : settled,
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
      after: {
        number,
        journalNumber: entry.number,
        total,
        cost: costAmount,
        ...(doc.currency
          ? { currency: doc.currency, fxTotal: doc.fxTotal!.toFixed(), settledBase: settled }
          : {}),
      },
    });
    await queueEInvoice(tx, ctx.tenantId, { creditNoteId: id });
    for (const fn of this.posted) await fn(tx, ctx, id);
    return number;
  }

  // ---------- internals ----------

  /** The stored lines as they were asked for, to work them out again. */
  private async asInput(
    tx: TenantTx,
    invoiceId: string,
    lines: {
      invoiceLineNo: number;
      qty: { toFixed(): string };
      net: { toFixed(): string };
      tax: { toFixed(): string };
    }[],
  ): Promise<NoteLineInput[]> {
    const inside = new Set(
      (
        await tx.salesInvoiceLine.findMany({
          where: { invoiceId, grossUnitPrice: { not: null } },
          select: { lineNo: true },
        })
      ).map((l) => l.lineNo),
    );
    return lines.map(({ invoiceLineNo, qty, net, tax }) => {
      if (!isZero(qty.toFixed())) return { invoiceLineNo, qty: qty.toFixed() };
      const amount = inside.has(invoiceLineNo) ? add(net.toFixed(), tax.toFixed()) : net.toFixed();
      return { invoiceLineNo, amount };
    });
  }

  private async refuseEInvoicing(tx: TenantTx, tenantId: string): Promise<void> {
    if ((await isOn(tx, tenantId, 'zatca')) || (await isOn(tx, tenantId, 'eta'))) {
      throw new ConflictException({ code: 'FX_EINVOICE_UNSUPPORTED' });
    }
  }

  /**
   * The base value a foreign note takes off what is owed on its invoice. Call with the invoice
   * locked. It is the note's own total, except where the note uses up the foreign amount left,
   * or would take more base value than is left while some foreign amount stays. A note beyond
   * what is owed (already paid) is a credit of the customer at its total.
   */
  private async settles(
    tx: TenantTx,
    invoiceId: string,
    total: string,
    fxTotal: string,
  ): Promise<string> {
    const invoice = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { total: true, fxTotal: true },
    });
    let base = invoice.total.toFixed();
    let fx = invoice.fxTotal!.toFixed();
    const noted = await tx.salesCreditNote.findMany({
      where: { invoiceId, status: 'posted' },
      select: { total: true, settledBase: true, fxTotal: true },
    });
    for (const n of noted) {
      base = sub(base, (n.settledBase ?? n.total).toFixed());
      fx = sub(fx, n.fxTotal!.toFixed());
    }
    const paid = await tx.salesReceiptAllocation.aggregate({
      where: { invoiceId, receipt: { reversal: { is: null } } },
      _sum: { amount: true, fxAmount: true },
    });
    base = sub(base, paid._sum.amount?.toFixed() ?? '0');
    fx = sub(fx, paid._sum.fxAmount?.toFixed() ?? '0');
    const against = compare(fxTotal, fx);
    if (against > 0 || (against < 0 && compare(total, base) <= 0)) return total;
    return compare(base, '0') > 0 ? base : '0';
  }

  private rows(
    lines: {
      lineNo: number;
      invoiceLineNo: number;
      qty: string;
      net: string;
      tax: string;
      fxNet: string | null;
      fxTax: string | null;
    }[],
    tenantId: string,
    creditNoteId: string,
  ) {
    return lines.map(({ lineNo, invoiceLineNo, qty, net, tax, fxNet, fxTax }) => ({
      fxNet,
      fxTax,
      tenantId,
      creditNoteId,
      lineNo,
      invoiceLineNo,
      qty,
      net,
      tax,
    }));
  }

  /** An invoice of a branch outside the scope answers exactly like a missing one. */
  private async requireInvoice(tx: TenantTx, scope: BranchScope, id: string): Promise<void> {
    const invoice = await tx.salesInvoice.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (!invoice || !inBranchScope(scope, invoice.branchId)) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
  }

  private async editable(tx: TenantTx, scope: BranchScope, id: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM sales_credit_notes WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesCreditNote.findUnique({
      where: { id },
      select: { status: true, branchId: true },
    });
    if (!doc || !inBranchScope(scope, doc.branchId)) {
      throw new NotFoundException({ code: 'CREDIT_NOTE_NOT_FOUND' });
    }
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
        fxRate: true,
        retentionAccountId: true,
        lines: true,
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (invoice.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NOT_POSTED' });
    // It would take the amount out of sales, which a release never put it into.
    if (invoice.retentionAccountId) {
      throw new ConflictException({ code: 'CREDIT_NOTE_RETENTION' });
    }
    if (input.date < invoice.date) {
      throw new BadRequestException({ code: 'CREDIT_NOTE_BEFORE_INVOICE' });
    }
    if (new Set(input.lines.map((l) => l.invoiceLineNo)).size !== input.lines.length) {
      throw new BadRequestException({ code: 'DUPLICATE_LINE' });
    }
    const priceOnly = isPriceOnly(input.lines);
    // The difference in the rate would be neither a return nor a realised gain.
    if (priceOnly && invoice.currency) {
      throw new ConflictException({ code: 'FX_PRICE_NOTE_UNSUPPORTED' });
    }
    const noted = notedByLine(
      await tx.salesCreditNoteLine.findMany({
        where: { creditNote: { invoiceId: input.invoiceId, status: 'posted' } },
        select: { invoiceLineNo: true, qty: true, net: true, tax: true },
      }),
    );
    const sold = new Map(invoice.lines.map((l) => [l.lineNo, l]));

    const lines = input.lines.map((l, i) => {
      const line = sold.get(l.invoiceLineNo);
      if (!line) throw new BadRequestException({ code: 'INVOICE_LINE_NOT_FOUND' });
      const soldQty = line.qty.toFixed();
      const before = noted.get(l.invoiceLineNo) ?? NOTHING_NOTED;
      const returnedBefore = before.qty;
      const sale = { net: line.net.toFixed(), tax: line.tax.toFixed() };
      const left = { net: sub(sale.net, before.net), tax: sub(sale.tax, before.tax) };
      const inclusive = line.grossUnitPrice !== null;
      const at = { lineNo: i + 1, invoiceLineNo: l.invoiceLineNo, soldQty, returnedBefore };
      if (priceOnly) {
        const amount = l.amount!;
        const share = priceShare({
          invoiceLineNo: l.invoiceLineNo,
          amount,
          inclusive,
          line: sale,
          left,
          scale,
        });
        return { ...at, qty: '0', ...share, fxNet: null, fxTax: null, priced: false };
      }
      const qty = l.qty!;
      if (compare(qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      if (compare(add(returnedBefore, qty), soldQty) > 0) {
        throw new ConflictException({
          code: 'RETURN_EXCEEDS_SOLD',
          invoiceLineNo: l.invoiceLineNo,
          remaining: sub(soldQty, returnedBefore),
        });
      }
      const { currency } = invoice;
      const fxShare = (amount: string) =>
        shareOf(amount, soldQty, returnedBefore, qty, currencyDecimals(currency!));
      // After a price reduction, what is left of the line is what its remaining units are worth.
      const [whole, done, value] = before.priced
        ? [sub(soldQty, returnedBefore), '0', left]
        : [soldQty, returnedBefore, sale];
      // Priced with the tax inside: what was paid is split first, so no extra cent goes back.
      const { net, tax } = inclusive
        ? shareOfGross(value, whole, done, qty, scale)
        : {
            net: shareOf(value.net, whole, done, qty, scale),
            tax: shareOf(value.tax, whole, done, qty, scale),
          };
      return {
        ...at,
        qty,
        net,
        tax,
        fxNet: currency ? fxShare(line.fxNet!.toFixed()) : null,
        fxTax: currency ? fxShare(line.fxTax!.toFixed()) : null,
        priced: before.priced,
      };
    });
    const netTotal = add('0', ...lines.map((l) => l.net));
    const taxTotal = add('0', ...lines.map((l) => l.tax));
    const total = add(netTotal, taxTotal);
    const { currency } = invoice;
    const fxNetTotal = currency ? add('0', ...lines.map((l) => l.fxNet!)) : null;
    const fxTaxTotal = currency ? add('0', ...lines.map((l) => l.fxTax!)) : null;
    const fxTotal = currency ? add(fxNetTotal!, fxTaxTotal!) : null;
    if ((isZero(total) && !lines.some((l) => l.priced)) || (fxTotal && isZero(fxTotal))) {
      throw new BadRequestException({ code: 'ZERO_VALUE_CREDIT_NOTE' });
    }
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
        currency,
        fxRate: currency ? invoice.fxRate!.toFixed() : null,
        fxNetTotal,
        fxTaxTotal,
        fxTotal,
      },
      lines,
    };
  }
}
