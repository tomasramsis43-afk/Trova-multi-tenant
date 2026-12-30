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
  div,
  isZero,
  mul,
  roundToCurrency,
  sub,
} from '@trova/money';
import { realizedAccount, realizedFxLine } from '../accounting/fx.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { tagProject } from '../projects/project-link.js';
import { controlAccount, nextSalesNumber } from '../sales/posting.js';
import {
  isPriceOnly,
  NOTHING_NOTED,
  notedByLine,
  priceShare,
  type NoteLineInput,
} from '../sales/price-note.js';
import type { PurchasePostResult } from './purchase-invoice.service.js';

export const RETURN_DOC = 'purchases.return';

export interface ReturnInput {
  invoiceId: string;
  date: Date;
  /** Printed on the note; tax rules require one. */
  reason: string;
  /** All quantities (goods back) or all amounts (a lower price, the goods stay). */
  lines: NoteLineInput[];
}

/**
 * Purchase returns. Takes back part of a posted purchase invoice at the invoice's own prices and
 * tax. Stock leaves at its current cost; the difference from the invoice price goes to the
 * purchases expense account.
 *
 * A return of amounts only lowers the price: the share of the goods still on hand comes off the
 * stock value, the share of the goods already gone off the purchases expense account.
 *
 * A return of a foreign invoice is at the invoice's rate. Line rounding and the rounding of
 * earlier settlements can differ by a halala, so the return that uses up the foreign amount
 * takes all the base value left, and the difference goes to the realised FX account.
 */
@Injectable()
export class PurchaseReturnService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  private readonly postedHooks: ((tx: TenantTx, ctx: StockCtx, id: string) => Promise<void>)[] = [];

  onPosted(fn: (tx: TenantTx, ctx: StockCtx, id: string) => Promise<void>): void {
    this.postedHooks.push(fn);
  }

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
        supplierId: true,
        currency: true,
        fxRate: true,
        fxTotal: true,
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'RETURN_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'RETURN_NOT_OPEN' });
    }
    // Reversing a payment locks the supplier only: taken first, in the order payments take them.
    if (doc.currency || (await tx.projectSubClaim.count({ where: { invoiceId: doc.invoiceId } }))) {
      await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${doc.supplierId}::uuid FOR UPDATE`;
    }
    // Notes on one invoice queue up here, so together they can never exceed it.
    await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${doc.invoiceId}::uuid FOR UPDATE`;

    const { header, lines: fresh } = await this.build(tx, ctx.tenantId, {
      invoiceId: doc.invoiceId,
      date: doc.date,
      reason: doc.reason,
      // Purchase prices are before tax.
      lines: doc.lines.map((l) =>
        isZero(l.qty.toFixed())
          ? { invoiceLineNo: l.invoiceLineNo, amount: l.net.toFixed() }
          : { invoiceLineNo: l.invoiceLineNo, qty: l.qty.toFixed() },
      ),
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

    const money = (v: string) => roundToCurrency(v, tenant.baseCurrency);
    let cost = '0';
    let stockNet = '0';
    let expense = '0';
    // Units on hand already counted by an earlier line of this document.
    const counted = new Map<string, string>();
    for (const l of fresh) {
      // Goods of an order came in with their receipt, any others with the invoice itself.
      const received = await tx.purchaseInvoiceLine.findFirst({
        where: {
          invoiceId: doc.invoiceId,
          lineNo: l.invoiceLineNo,
          receiptLineId: { not: null },
        },
        select: { itemId: true, lotCode: true, receiptLineId: true },
      });
      const bought =
        received ??
        (await tx.stockMove.findFirst({
          where: { idempotencyKey: `pinv:${doc.invoiceId}:${l.invoiceLineNo}` },
          select: { id: true, itemId: true, lotCode: true },
        }));
      // A line that never moved stock was booked to expense.
      if (!bought) {
        expense = add(expense, l.net);
        continue;
      }
      if (isZero(l.qty)) {
        const move = {
          itemId: bought.itemId,
          warehouseId: header.warehouseId,
          layerMoveId: received
            ? await this.receiptMove(tx, received.receiptLineId!)
            : (bought as { id: string }).id,
        };
        const held = await this.stock.holding(tx, ctx, move);
        const used = counted.get(held.pool) ?? '0';
        const free = sub(held.qty, used);
        const bill = sub(l.soldQty, l.returnedBefore);
        const covered = compare(free, bill) < 0 ? free : bill;
        let taken = '0';
        if (compare(covered, '0') > 0) {
          counted.set(held.pool, add(used, covered));
          taken = await this.stock.revalue(tx, ctx, {
            ...move,
            date: doc.date,
            sourceType: 'purchase_return',
            sourceId: id,
            amount: money(div(mul(l.net, covered), bill, 10)),
            scale: currencyDecimals(tenant.baseCurrency),
            idempotencyKey: `pret:${id}:${l.lineNo}`,
          });
        }
        cost = add(cost, taken);
        stockNet = add(stockNet, l.net);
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
    const costAmount = money(cost);
    const variance = sub(stockNet, costAmount);

    const tax = doc.taxTotal.toFixed();
    const total = doc.total.toFixed();
    const settled = doc.currency
      ? await this.settles(tx, doc.invoiceId, total, doc.fxTotal!.toFixed())
      : total;
    const owed = doc.currency
      ? {
          debit: doc.fxTotal!.toFixed(),
          currency: doc.currency,
          fxRate: doc.fxRate!.toFixed(),
          baseAmount: settled,
        }
      : { debit: total };
    const lines: LineInput[] = [];
    // Goods returned after their whole price was taken off are worth nothing.
    if (!isZero(total)) {
      lines.push({
        accountId: await controlAccount(tx, 'ap'),
        ...owed,
        partyType: 'supplier',
        partyId: header.supplierId,
        description: 'Purchase return',
      });
    }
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
      if (!isZero(expense)) {
        // A subcontractor's bill cleared absorbed costs: its return puts them back.
        const bill = await tx.purchaseInvoice.findUniqueOrThrow({
          where: { id: doc.invoiceId },
          select: { mfgOrderId: true },
        });
        const mfg = bill.mfgOrderId
          ? await tx.mfgSettings.findUnique({ where: { tenantId: ctx.tenantId } })
          : null;
        if (bill.mfgOrderId && !mfg?.absorbedAccountId) {
          throw new ConflictException({ code: 'MFG_ACCOUNT_MISSING', account: 'absorbed' });
        }
        lines.push({ accountId: mfg?.absorbedAccountId ?? accountId, credit: expense });
      }
      if (compare(variance, '0') > 0) lines.push({ accountId, credit: variance });
      if (compare(variance, '0') < 0) lines.push({ accountId, debit: sub('0', variance) });
    }
    const invoice = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: doc.invoiceId },
      select: { projectId: true },
    });
    await tagProject(tx, lines, invoice.projectId);
    if (compare(total, settled) !== 0) {
      const account = await realizedAccount(tx, ctx.tenantId);
      lines.push(realizedFxLine(account, 'payable', total, settled)!);
    }
    // Worth nothing and moving no cost: there is nothing to record.
    if (!lines.length) throw new BadRequestException({ code: 'ZERO_VALUE_RETURN' });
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
        settledBase: compare(total, settled) === 0 ? null : settled,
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
    for (const hook of this.postedHooks) await hook(tx, ctx, id);
    return number;
  }

  // ---------- internals ----------

  /** The stock move that brought in goods received against an order. */
  private async receiptMove(tx: TenantTx, receiptLineId: string): Promise<string | undefined> {
    const line = await tx.goodsReceiptLine.findUniqueOrThrow({
      where: { id: receiptLineId },
      select: { receiptId: true, lineNo: true },
    });
    const move = await tx.stockMove.findFirst({
      where: { idempotencyKey: `grn:${line.receiptId}:${line.lineNo}` },
      select: { id: true },
    });
    return move?.id;
  }

  /**
   * The base value a foreign return takes off what is owed on its invoice. Call with the
   * invoice locked. It is the return's own total, except where the return uses up the foreign
   * amount left, or would take more base value than is left while some foreign amount stays.
   * A return beyond what is owed (already paid) is a credit with the supplier at its total.
   */
  private async settles(
    tx: TenantTx,
    invoiceId: string,
    total: string,
    fxTotal: string,
  ): Promise<string> {
    const invoice = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { total: true, fxTotal: true },
    });
    let base = invoice.total.toFixed();
    let fx = invoice.fxTotal!.toFixed();
    const returned = await tx.purchaseReturn.findMany({
      where: { invoiceId, status: 'posted' },
      select: { total: true, settledBase: true, fxTotal: true },
    });
    for (const r of returned) {
      base = sub(base, (r.settledBase ?? r.total).toFixed());
      fx = sub(fx, r.fxTotal!.toFixed());
    }
    const paid = await tx.supplierPaymentAllocation.aggregate({
      where: { invoiceId, payment: { reversal: { is: null } } },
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
    returnId: string,
  ) {
    return lines.map(({ lineNo, invoiceLineNo, qty, net, tax, fxNet, fxTax }) => ({
      fxNet,
      fxTax,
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
        retentionAccountId: true,
        date: true,
        branchId: true,
        warehouseId: true,
        supplierId: true,
        currency: true,
        fxRate: true,
        lines: true,
      },
    });
    if (!invoice) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (invoice.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NOT_POSTED' });
    // Returning a release would take the money off the expense it was never booked to.
    if (invoice.retentionAccountId) {
      throw new ConflictException({ code: 'RETENTION_INVOICE_NOT_RETURNABLE' });
    }
    if (input.date < invoice.date) {
      throw new BadRequestException({ code: 'RETURN_BEFORE_INVOICE' });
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
      await tx.purchaseReturnLine.findMany({
        where: { purchaseReturn: { invoiceId: input.invoiceId, status: 'posted' } },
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
      const bought = { net: line.net.toFixed(), tax: line.tax.toFixed() };
      const left = { net: sub(bought.net, before.net), tax: sub(bought.tax, before.tax) };
      const at = { lineNo: i + 1, invoiceLineNo: l.invoiceLineNo, soldQty, returnedBefore };
      if (priceOnly) {
        const share = priceShare({
          invoiceLineNo: l.invoiceLineNo,
          amount: l.amount!,
          inclusive: false,
          line: bought,
          left,
          scale: currencyDecimals(tenant.baseCurrency),
        });
        return { ...at, qty: '0', ...share, fxNet: null, fxTax: null, priced: false };
      }
      const qty = l.qty!;
      if (compare(qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      if (compare(add(returnedBefore, qty), soldQty) > 0) {
        throw new ConflictException({
          code: 'RETURN_EXCEEDS_PURCHASED',
          invoiceLineNo: l.invoiceLineNo,
          remaining: sub(soldQty, returnedBefore),
        });
      }
      const { currency } = invoice;
      const foreign = (v: string) => roundToCurrency(v, currency!);
      // After a price reduction, what is left of the line is what its remaining units are worth.
      const [whole, done, value] = before.priced
        ? [sub(soldQty, returnedBefore), '0', left]
        : [soldQty, returnedBefore, bought];
      return {
        ...at,
        qty,
        net: this.share(value.net, whole, done, qty, money),
        tax: this.share(value.tax, whole, done, qty, money),
        fxNet: currency
          ? this.share(line.fxNet!.toFixed(), soldQty, returnedBefore, qty, foreign)
          : null,
        fxTax: currency
          ? this.share(line.fxTax!.toFixed(), soldQty, returnedBefore, qty, foreign)
          : null,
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
      throw new BadRequestException({ code: 'ZERO_VALUE_RETURN' });
    }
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
