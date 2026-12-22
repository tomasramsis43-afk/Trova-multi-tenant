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
import { queueEInvoice } from '../e-invoicing/queue.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { consumeRecipes } from '../manufacturing/recipe-consumption.js';
import { checkProject, tagProject } from '../projects/project-link.js';
import { controlAccount, nextSalesNumber } from './posting.js';

export const INVOICE_DOC = 'sales.invoice';

export interface InvoiceLineInput {
  itemId: string;
  description?: string;
  /** Base unit. */
  qty: string;
  /** Before tax. */
  unitPrice: string;
  /** Amount off the whole line, before tax. */
  discount?: string;
  taxCodeId: string;
  lotCode?: string;
}

export interface InvoiceInput {
  customerId: string;
  warehouseId: string;
  date: Date;
  memo?: string;
  /** Left out when replacing: the document keeps the project it has. */
  projectId?: string | null;
  lines: InvoiceLineInput[];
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
        await this.post(tx, { tenantId: req.tenantId, userId: req.requestedBy }, req.docId);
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
    input: InvoiceInput,
    from?: string | null,
  ): Promise<{ id: string }> {
    await checkProject(tx, input.projectId, { customerId: input.customerId, was: from });
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    const doc = await tx.salesInvoice.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.salesInvoiceLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, invoiceId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(tx: TenantTx, ctx: StockCtx, id: string, input: InvoiceInput): Promise<void> {
    const { projectId: was } = await this.editable(tx, id);
    const projectId = input.projectId === undefined ? was : input.projectId;
    await checkProject(tx, projectId, { customerId: input.customerId, was });
    const { header, lines } = await this.build(tx, ctx.tenantId, input);
    await tx.salesInvoice.update({ where: { id }, data: header, select: { id: true } });
    await tx.salesInvoiceLine.deleteMany({ where: { invoiceId: id } });
    await tx.salesInvoiceLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, invoiceId: id })),
    });
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.editable(tx, id);
    await tx.salesInvoice.delete({ where: { id }, select: { id: true } });
  }

  /** Post now, or send for approval when a company policy covers it. */
  async postOrSubmit(tx: TenantTx, ctx: StockCtx, id: string): Promise<InvoicePostResult> {
    await this.editable(tx, id);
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
    return { status: 'posted', number: await this.post(tx, ctx, id) };
  }

  /** Issue the stock, write the journal entry, number the invoice and close it. */
  async post(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    opts: { allowNegativeStock?: boolean; till?: boolean } = {},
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
    await this.checkCredit(tx, doc.customerId, receivable, total);

    const stocked = new Set(
      (
        await tx.item.findMany({
          where: { id: { in: doc.lines.map((l) => l.itemId) }, isStocked: true },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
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
        lines: doc.lines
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
      'INV',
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

  private async editable(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesInvoice.findUnique({
      where: { id },
      select: { status: true, projectId: true },
    });
    if (!doc) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (doc.status === 'pending_approval') {
      throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'INVOICE_NOT_DRAFT' });
    return doc;
  }

  /** Checks the invoice against the company's data and works out every amount on the server. */
  async build(tx: TenantTx, tenantId: string, input: InvoiceInput) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true, branchId: true },
    });
    if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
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

    const lines = input.lines.map((l, i) => {
      const rate = taxes.get(l.taxCodeId);
      if (rate === undefined) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
      const discount = l.discount ?? '0';
      const gross = sub(mul(l.qty, l.unitPrice), discount);
      if (compare(l.qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      if (compare(gross, '0') < 0) throw new BadRequestException({ code: 'DISCOUNT_TOO_LARGE' });
      const net = roundToCurrency(gross, tenant.baseCurrency);
      const tax = roundToCurrency(mul(net, div(rate, '100', 5)), tenant.baseCurrency);
      return {
        lineNo: i + 1,
        itemId: l.itemId,
        description: l.description ?? null,
        qty: l.qty,
        unitPrice: l.unitPrice,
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
      throw new ConflictException({ code: 'CREDIT_LIMIT_EXCEEDED', owed });
    }
  }
}
