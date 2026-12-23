import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { queueEInvoice } from '../e-invoicing/queue.js';
import { isOn } from '../integrations/switch.js';
import { checkPacks, packColumns, packsOn, packToBase, type Pack } from '../inventory/pack.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { consumeRecipes } from '../manufacturing/recipe-consumption.js';
import { checkProject, tagProject } from '../projects/project-link.js';
import { lineAmounts } from './line-math.js';
import { controlAccount, nextSalesNumber } from './posting.js';

export const INVOICE_DOC = 'sales.invoice';

export type InvoiceLineInput = {
  itemId: string;
  description?: string;
  /** Amount off the whole line, before tax. */
  discount?: string;
  taxCodeId: string;
  lotCode?: string;
} & (
  | {
      /** Base unit. */
      qty: string;
      /** Before tax. */
      unitPrice: string;
      pack?: undefined;
    }
  /** Typed in one of the item's other units; the base numbers are worked out from it. */
  | { pack: Pack; qty?: undefined; unitPrice?: undefined }
);

export interface InvoiceInput {
  customerId: string;
  warehouseId: string;
  date: Date;
  memo?: string;
  /** Left out when replacing: the document keeps the project it has. */
  projectId?: string | null;
  lines: InvoiceLineInput[];
  /**
   * The lines are copied from a saved document, which keeps its own factor even if the item's
   * has changed since. The API never accepts this from a client.
   */
  fromDocument?: boolean;
  /** Set when saving over a draft: the units it already has. */
  keptPacks?: Set<string>;
}

/** What makes an invoice a debit note. Set when it is created and never changed. */
export interface Correction {
  invoiceId: string;
  reason: string;
}

export type InvoicePostResult =
  { status: 'posted'; number: string } | { status: 'pending_approval'; requestId: string };

/**
 * Credit sales (docs/ACCOUNTING_RULES.md section 7). Posting issues the stock and writes one
 * journal entry: receivable against revenue and output VAT, and cost of sales against stock.
 */
@Injectable()
export class SalesInvoiceService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(INVOICE_DOC, async (tx, req) => {
      if (req.status === 'approved') {
        // The approver may hold one branch only: the company-wide balance stays out.
        const actor = { tenantId: req.tenantId, userId: req.requestedBy };
        await this.post(tx, actor, req.docId, { hideOwed: true });
        return;
      }
      const status =
        req.status === 'rejected' ? 'rejected' : req.status === 'cancelled' ? 'draft' : null;
      if (status) {
        await tx.salesInvoice.update({
          where: { id: req.docId },
          data: { status },
          select: { id: true },
        });
      }
    });
  }

  /** `from` is the project of the order being invoiced. */
  async createDraft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    input: InvoiceInput,
    from?: string | null,
    correction?: Correction,
  ): Promise<{ id: string }> {
    // Before anything else is read from the original, including its project.
    if (correction) await this.requireVisible(tx, scope, correction.invoiceId);
    // A debit note stays on its invoice's project, finished or not, like a credit note.
    const was = correction ? await this.projectOf(tx, correction.invoiceId) : from;
    const projectId = input.projectId === undefined && correction ? was : input.projectId;
    await checkProject(tx, projectId, { customerId: input.customerId, was });
    const { header, lines } = await this.build(tx, ctx.tenantId, scope, { ...input, projectId });
    if (correction) await this.checkCorrection(tx, ctx.tenantId, correction.invoiceId, input);
    const doc = await tx.salesInvoice.create({
      data: {
        ...header,
        ...(correction
          ? { correctsInvoiceId: correction.invoiceId, correctionReason: correction.reason }
          : {}),
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.salesInvoiceLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, invoiceId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    input: InvoiceInput,
  ): Promise<void> {
    const { projectId: was, correctsInvoiceId } = await this.editable(tx, scope, id);
    if (correctsInvoiceId) await this.requireVisible(tx, scope, correctsInvoiceId);
    const projectId = input.projectId === undefined ? was : input.projectId;
    await checkProject(tx, projectId, { customerId: input.customerId, was });
    const keptPacks = packsOn(
      await tx.salesInvoiceLine.findMany({
        where: { invoiceId: id },
        select: { itemId: true, packUnit: true, packFactor: true },
      }),
    );
    const { header, lines } = await this.build(tx, ctx.tenantId, scope, { ...input, keptPacks });
    if (correctsInvoiceId) {
      await this.checkCorrection(tx, ctx.tenantId, correctsInvoiceId, input);
    }
    await tx.salesInvoice.update({ where: { id }, data: header, select: { id: true } });
    await tx.salesInvoiceLine.deleteMany({ where: { invoiceId: id } });
    await tx.salesInvoiceLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, invoiceId: id })),
    });
  }

  async deleteDraft(tx: TenantTx, scope: BranchScope, id: string): Promise<void> {
    await this.editable(tx, scope, id);
    await tx.salesInvoice.delete({ where: { id }, select: { id: true } });
  }

  /** Post now, or send for approval when a company policy covers it. */
  async postOrSubmit(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
  ): Promise<InvoicePostResult> {
    await this.editable(tx, scope, id);
    const doc = await tx.salesInvoice.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, total: true },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: INVOICE_DOC,
      docId: id,
      facts: {
        amount: doc.total.toFixed(),
        currency: tenant.baseCurrency,
        branchId: doc.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await tx.salesInvoice.update({
        where: { id },
        data: { status: 'pending_approval' },
        select: { id: true },
      });
      return { status: 'pending_approval', requestId: res.requestId! };
    }
    // What a customer owes spans every branch, so a branch user is not told the amount.
    const hideOwed = scope.kind !== 'company';
    return { status: 'posted', number: await this.post(tx, ctx, id, { hideOwed }) };
  }

  /** Issue the stock, write the journal entry, number the invoice and close it. */
  async post(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    opts: { allowNegativeStock?: boolean; till?: boolean; hideOwed?: boolean } = {},
  ): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesInvoice.findUnique({
      where: { id },
      select: {
        status: true,
        date: true,
        branchId: true,
        warehouseId: true,
        customerId: true,
        memo: true,
        netTotal: true,
        taxTotal: true,
        total: true,
        projectId: true,
        correctsInvoiceId: true,
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'INVOICE_NOT_OPEN' });
    }
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: doc.branchId },
      select: { code: true },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const settings = await tx.salesSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    if (!settings) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });

    const total = doc.total.toFixed();
    const receivable = await controlAccount(tx, 'ar');
    await this.checkCredit(tx, doc.customerId, receivable, total, opts.hideOwed);

    const stocked = new Set(
      (
        await tx.item.findMany({
          where: { id: { in: doc.lines.map((l) => l.itemId) }, isStocked: true },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
    // Checked again: an item may have become a stocked one, or ETA been switched on, since.
    if (doc.correctsInvoiceId) {
      await this.checkCorrection(tx, ctx.tenantId, doc.correctsInvoiceId, {
        customerId: doc.customerId,
        date: doc.date,
        lines: doc.lines,
      });
    }
    let cost = '0';
    for (const l of doc.lines) {
      if (!stocked.has(l.itemId)) continue;
      const r = await this.stock.issue(tx, ctx, {
        kind: 'sale_issue',
        itemId: l.itemId,
        warehouseId: doc.warehouseId,
        date: doc.date,
        sourceType: 'sales_invoice',
        sourceId: id,
        qty: l.qty.toFixed(),
        allowNegative: opts.allowNegativeStock,
        lotCode: l.lotCode ?? undefined,
        idempotencyKey: `inv:${id}:${l.lineNo}`,
      });
      cost = add(cost, r.totalCost);
    }
    const used = await consumeRecipes(
      tx,
      this.stock,
      ctx,
      {
        id,
        warehouseId: doc.warehouseId,
        date: doc.date,
        // A debit note charges money only: it cooks and delivers nothing.
        lines: (doc.correctsInvoiceId ? [] : doc.lines)
          .filter((l) => !stocked.has(l.itemId))
          .map((l) => ({ itemId: l.itemId, qty: l.qty.toFixed() })),
      },
      opts.allowNegativeStock,
    );
    cost = add(cost, used);
    const costAmount = roundToCurrency(cost, tenant.baseCurrency);

    const lines: LineInput[] = [
      {
        accountId: receivable,
        debit: total,
        partyType: 'customer',
        partyId: doc.customerId,
        description: 'Sales invoice',
      },
    ];
    if (!isZero(doc.netTotal.toFixed())) {
      lines.push({ accountId: settings.revenueAccountId, credit: doc.netTotal.toFixed() });
    }
    if (!isZero(doc.taxTotal.toFixed())) {
      lines.push({
        accountId: await controlAccount(tx, 'vat_output'),
        credit: doc.taxTotal.toFixed(),
      });
    }
    if (!isZero(costAmount)) {
      lines.push({ accountId: settings.cogsAccountId, debit: costAmount });
      lines.push({ accountId: await controlAccount(tx, 'inventory'), credit: costAmount });
    }
    await tagProject(tx, lines, doc.projectId);
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: doc.date,
      branchId: doc.branchId,
      sourceType: INVOICE_DOC,
      sourceId: id,
      memo: doc.memo ?? undefined,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      doc.branchId,
      branch.code,
      doc.correctsInvoiceId ? 'DBN' : 'INV',
      doc.date.getUTCFullYear(),
    );
    await tx.salesInvoice.update({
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
      action: 'sales.invoice.post',
      entity: 'sales_invoice',
      entityId: id,
      after: { number, journalNumber: entry.number, total, cost: costAmount },
    });
    await queueEInvoice(tx, ctx.tenantId, { invoiceId: id }, opts.till);
    return number;
  }

  // ---------- internals ----------

  /** An invoice of a branch outside the scope answers exactly like one that does not exist. */
  private async requireVisible(tx: TenantTx, scope: BranchScope, id: string): Promise<void> {
    const doc = await tx.salesInvoice.findUnique({ where: { id }, select: { branchId: true } });
    if (!doc || !inBranchScope(scope, doc.branchId)) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
  }

  private async editable(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesInvoice.findUnique({
      where: { id },
      select: { status: true, branchId: true, projectId: true, correctsInvoiceId: true },
    });
    if (!doc || !inBranchScope(scope, doc.branchId)) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
    if (doc.status === 'pending_approval') {
      throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'INVOICE_NOT_DRAFT' });
    return doc;
  }

  private async projectOf(tx: TenantTx, invoiceId: string): Promise<string | null> {
    const d = await tx.salesInvoice.findUnique({
      where: { id: invoiceId },
      select: { projectId: true },
    });
    return d?.projectId ?? null;
  }

  /**
   * A debit note adds money to a posted invoice of the same customer. It moves no stock, so
   * its lines are services and charges; more goods are an invoice of their own.
   */
  private async checkCorrection(
    tx: TenantTx,
    tenantId: string,
    originalId: string,
    doc: { customerId: string; date: Date; lines: { itemId: string }[] },
  ): Promise<void> {
    const original = await tx.salesInvoice.findUnique({
      where: { id: originalId },
      select: { status: true, customerId: true, date: true, correctsInvoiceId: true },
    });
    if (!original) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (original.status !== 'posted' || original.correctsInvoiceId) {
      throw new ConflictException({ code: 'DEBIT_NOTE_ORIGINAL' });
    }
    if (original.customerId !== doc.customerId) {
      throw new BadRequestException({ code: 'DEBIT_NOTE_CUSTOMER' });
    }
    if (doc.date < original.date) throw new BadRequestException({ code: 'DEBIT_NOTE_DATE' });
    const stocked = await tx.item.count({
      where: { id: { in: doc.lines.map((l) => l.itemId) }, isStocked: true },
    });
    if (stocked) throw new BadRequestException({ code: 'DEBIT_NOTE_STOCK_ITEM' });
    // The Egyptian debit note document is not built, so ETA would never hear of it.
    if (await isOn(tx, tenantId, 'eta')) {
      throw new ConflictException({ code: 'DEBIT_NOTE_ETA' });
    }
  }

  /** Checks the invoice against the company's data and works out every amount on the server. */
  async build(tx: TenantTx, tenantId: string, scope: BranchScope, input: InvoiceInput) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true, branchId: true },
    });
    if (!wh?.isActive || !inBranchScope(scope, wh.branchId)) {
      throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    }
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { isActive: true, paymentTermsDays: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });

    const itemIds = [...new Set(input.lines.map((l) => l.itemId))];
    const items = await tx.item.count({ where: { id: { in: itemIds }, isActive: true } });
    if (items !== itemIds.length) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    const taxes = new Map(
      (
        await tx.taxCode.findMany({
          where: { id: { in: input.lines.map((l) => l.taxCodeId) }, isActive: true },
          select: { id: true, rate: true },
        })
      ).map((t) => [t.id, t.rate.toFixed()]),
    );

    if (!input.fromDocument) await checkPacks(tx, input.lines, input.keptPacks);

    const lines = input.lines.map((l, i) => {
      const rate = taxes.get(l.taxCodeId);
      if (rate === undefined) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
      const discount = l.discount ?? '0';
      const { qty, unitPrice } = l.pack ? packToBase(l.pack) : l;
      // A pack line is priced from what was typed: the base price is rounded.
      const { gross, net, tax } = lineAmounts(
        l.pack?.qty ?? qty,
        l.pack?.unitPrice ?? unitPrice,
        discount,
        rate,
        tenant.baseCurrency,
      );
      if (compare(qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      if (compare(gross, '0') < 0) throw new BadRequestException({ code: 'DISCOUNT_TOO_LARGE' });
      return {
        lineNo: i + 1,
        itemId: l.itemId,
        description: l.description ?? null,
        qty,
        unitPrice,
        ...packColumns(l.pack),
        discount,
        taxCodeId: l.taxCodeId,
        taxRate: rate,
        net,
        tax,
        lotCode: l.lotCode ?? null,
      };
    });
    const netTotal = add('0', ...lines.map((l) => l.net));
    const taxTotal = add('0', ...lines.map((l) => l.tax));
    const total = add(netTotal, taxTotal);
    if (isZero(total)) throw new BadRequestException({ code: 'ZERO_VALUE_INVOICE' });
    const dueDate = new Date(input.date);
    dueDate.setUTCDate(dueDate.getUTCDate() + customer.paymentTermsDays);
    return {
      header: {
        branchId: wh.branchId,
        warehouseId: input.warehouseId,
        customerId: input.customerId,
        date: input.date,
        dueDate,
        memo: input.memo ?? null,
        projectId: input.projectId,
        netTotal,
        taxTotal,
        total,
      },
      lines,
    };
  }

  /** The customer row is locked, so two invoices posted together cannot both pass the limit. */
  private async checkCredit(
    tx: TenantTx,
    customerId: string,
    receivable: string,
    amount: string,
    hideOwed = false,
  ): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${customerId}::uuid FOR UPDATE`;
    const c = await tx.customer.findUniqueOrThrow({
      where: { id: customerId },
      select: { creditLimit: true },
    });
    if (!c.creditLimit) return;
    const sum = await tx.journalLine.aggregate({
      where: {
        accountId: receivable,
        partyType: 'customer',
        partyId: customerId,
        entry: { status: { not: 'draft' } },
      },
      _sum: { debitBase: true, creditBase: true },
    });
    const owed = sub(sum._sum.debitBase?.toFixed() ?? '0', sum._sum.creditBase?.toFixed() ?? '0');
    if (compare(add(owed, amount), c.creditLimit.toFixed()) > 0) {
      throw new ConflictException({
        code: 'CREDIT_LIMIT_EXCEEDED',
        ...(hideOwed ? {} : { owed }),
      });
    }
  }
}
