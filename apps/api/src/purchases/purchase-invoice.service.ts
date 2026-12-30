import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, round, roundToCurrency, sub } from '@trova/money';
import { isSupportedCurrency } from '../accounting/fx.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { checkPacks, packColumns, packsOn, packToBase, type Pack } from '../inventory/pack.js';
import { StockService, type StockCtx } from '../inventory/stock.service.js';
import { checkProject, tagProject } from '../projects/project-link.js';
import { inspectedItems } from '../manufacturing/quality-gate.js';
import { controlAccount, costAdjustmentLines, nextSalesNumber } from '../sales/posting.js';
import { matchOrder } from './order-matching.js';

export const PURCHASE_DOC = 'purchases.invoice';

export type PurchaseLineInput = {
  itemId: string;
  description?: string;
  /** Amount off the whole line, before tax. */
  discount?: string;
  taxCodeId: string;
  lotCode?: string;
  expiryDate?: Date;
  /** Bills goods already received; only with an order. */
  receiptLineId?: string;
  /** Bills an order line that is never received, such as a service. */
  orderLineId?: string;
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

export interface PurchaseInput {
  supplierId: string;
  supplierRef: string;
  warehouseId: string;
  date: Date;
  memo?: string;
  /** The order this invoice bills. Without one, posting receives the goods itself. */
  orderId?: string;
  /** Left out: taken from the order on create, kept as it is on replace. */
  projectId?: string | null;
  /**
   * A foreign currency and its rate: line prices and discounts are then in that currency.
   * Both are left out on an invoice in the company's currency.
   */
  /** Null turns a saved foreign draft into one in the company's currency. */
  currency?: string | null;
  /** Base currency units for one unit of `currency`; kept on the draft, never looked up again. */
  fxRate?: string;
  lines: PurchaseLineInput[];
  /**
   * The units the saved documents behind this one already carry (the draft being saved over,
   * the order being billed). The API never accepts this from a client.
   */
  keptPacks?: Set<string>;
}

export type PriceInput = Omit<PurchaseInput, 'supplierRef' | 'orderId' | 'currency' | 'fxRate'>;

interface FxTerms {
  currency?: string | null;
  fxRate?: string;
}

export type PurchasePostResult =
  { status: 'posted'; number: string } | { status: 'pending_approval'; requestId: string };

/**
 * Purchase invoices. Without an order, posting receives the stock at the line's net value and
 * writes one entry: stock or expense and input VAT against payable. With an order the goods are
 * already in stock, so posting clears goods received not invoiced instead, and any difference
 * between the invoice and the order's price goes to the purchases expense account.
 */
@Injectable()
export class PurchaseInvoiceService implements OnModuleInit {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  private readonly postedHooks: ((tx: TenantTx, ctx: StockCtx, id: string) => Promise<void>)[] = [];

  /** Run inside the posting transaction, after the entry is written. */
  onPosted(fn: (tx: TenantTx, ctx: StockCtx, id: string) => Promise<void>): void {
    this.postedHooks.push(fn);
  }

  /** Whether the order of a bill still expects the work of this supplier. */
  private async stillSubcontracted(
    tx: TenantTx,
    doc: { mfgOrderId: string | null; supplierId: string },
  ): Promise<boolean> {
    await tx.$executeRaw`SELECT 1 FROM mfg_orders WHERE id = ${doc.mfgOrderId}::uuid FOR UPDATE`;
    const order = await tx.mfgOrder.findUnique({
      where: { id: doc.mfgOrderId! },
      select: { status: true, subcontractorId: true },
    });
    return (
      order?.subcontractorId === doc.supplierId &&
      order.status !== 'cancelled' &&
      order.status !== 'reversed'
    );
  }

  private async absorbed(tx: TenantTx, tenantId: string): Promise<string> {
    const settings = await tx.mfgSettings.findUnique({ where: { tenantId } });
    if (!settings?.absorbedAccountId) {
      throw new ConflictException({ code: 'MFG_ACCOUNT_MISSING', account: 'absorbed' });
    }
    return settings.absorbedAccountId;
  }

  onModuleInit(): void {
    this.approvals.onDecided(PURCHASE_DOC, async (tx, req) => {
      if (req.status === 'approved') {
        await this.post(tx, { tenantId: req.tenantId, userId: req.requestedBy }, req.docId);
        return;
      }
      const status =
        req.status === 'rejected' ? 'rejected' : req.status === 'cancelled' ? 'draft' : null;
      if (status) {
        await tx.purchaseInvoice.update({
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
    input: PurchaseInput,
    /** A project that may be closed: a finished project is still billed. */
    closed?: string,
  ): Promise<{ id: string }> {
    const order = input.orderId
      ? await tx.purchaseOrder.findUnique({
          where: { id: input.orderId },
          select: { projectId: true },
        })
      : null;
    const projectId = input.projectId === undefined ? order?.projectId : input.projectId;
    await checkProject(tx, projectId, { was: closed ?? order?.projectId });
    const keptPacks = await this.orderPacks(tx, input.orderId);
    const { header, lines } = await this.build(tx, ctx.tenantId, {
      ...input,
      projectId,
      keptPacks,
    });
    const doc = await tx.purchaseInvoice.create({
      data: { ...header, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.purchaseInvoiceLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, invoiceId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(tx: TenantTx, ctx: StockCtx, id: string, input: PurchaseInput): Promise<void> {
    const { projectId: was, currency } = await this.editable(tx, id);
    // A subcontract claim's retention and a release's account were worked out from the lines.
    if (
      (await tx.projectSubClaim.count({ where: { invoiceId: id } })) ||
      (await tx.projectSubRelease.count({ where: { invoiceId: id } }))
    ) {
      throw new ConflictException({ code: 'SUB_INVOICE_LOCKED' });
    }
    // A client that knows nothing of currencies must not turn 100 dollars into 100 riyals.
    if (currency && input.currency === undefined) {
      throw new BadRequestException({ code: 'FX_CURRENCY_REQUIRED' });
    }
    await checkProject(tx, input.projectId === undefined ? was : input.projectId, { was });
    const keptPacks = new Set([
      ...(await this.orderPacks(tx, input.orderId)),
      ...packsOn(
        await tx.purchaseInvoiceLine.findMany({
          where: { invoiceId: id },
          select: { itemId: true, packUnit: true, packFactor: true },
        }),
      ),
    ]);
    const { header, lines } = await this.build(tx, ctx.tenantId, { ...input, keptPacks }, id);
    await tx.purchaseInvoice.update({ where: { id }, data: header, select: { id: true } });
    await tx.purchaseInvoiceLine.deleteMany({ where: { invoiceId: id } });
    await tx.purchaseInvoiceLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, invoiceId: id })),
    });
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.editable(tx, id);
    await tx.purchaseInvoice.delete({ where: { id }, select: { id: true } });
  }

  /** Post now, or send for approval when a company policy covers it. */
  async postOrSubmit(tx: TenantTx, ctx: StockCtx, id: string): Promise<PurchasePostResult> {
    await this.editable(tx, id);
    const doc = await tx.purchaseInvoice.findUniqueOrThrow({
      where: { id },
      select: { branchId: true, total: true },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: PURCHASE_DOC,
      docId: id,
      facts: {
        amount: doc.total.toFixed(),
        currency: tenant.baseCurrency,
        branchId: doc.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      await tx.purchaseInvoice.update({
        where: { id },
        data: { status: 'pending_approval' },
        select: { id: true },
      });
      return { status: 'pending_approval', requestId: res.requestId! };
    }
    return { status: 'posted', number: await this.post(tx, ctx, id) };
  }

  /** Receive the stock, write the journal entry, number the invoice and close it. */
  async post(tx: TenantTx, ctx: StockCtx, id: string): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseInvoice.findUnique({
      where: { id },
      select: {
        status: true,
        date: true,
        branchId: true,
        warehouseId: true,
        supplierId: true,
        orderId: true,
        memo: true,
        taxTotal: true,
        total: true,
        currency: true,
        fxRate: true,
        fxTotal: true,
        projectId: true,
        retentionAccountId: true,
        mfgOrderId: true,
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!doc) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (doc.status !== 'draft' && doc.status !== 'pending_approval') {
      throw new ConflictException({ code: 'INVOICE_NOT_OPEN' });
    }
    if (doc.currency) await this.requireFxSettings(tx, ctx.tenantId);
    const branch = await tx.branch.findUniqueOrThrow({
      where: { id: doc.branchId },
      select: { code: true },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });

    const stocked = new Set(
      (
        await tx.item.findMany({
          where: { id: { in: doc.lines.map((l) => l.itemId) }, isStocked: true },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
    const matched = await matchOrder(
      tx,
      {
        supplierId: doc.supplierId,
        warehouseId: doc.warehouseId,
        orderId: doc.orderId ?? undefined,
        lines: doc.lines.map((l) => ({
          itemId: l.itemId,
          qty: l.qty.toFixed(),
          receiptLineId: l.receiptLineId ?? undefined,
          orderLineId: l.orderLineId ?? undefined,
        })),
      },
      tenant.baseCurrency,
      id,
    );
    // Goods of an inspected item come in by a goods receipt, where they are inspected.
    const inspected = await inspectedItems(tx, 'receipt', [...stocked]);
    let stockValue = '0';
    let expense = '0';
    let adjustment = '0';
    let received = '0';
    let variance = '0';
    for (const [i, l] of doc.lines.entries()) {
      const net = l.net.toFixed();
      const receivedValue = matched[i]!.receivedValue;
      if (receivedValue !== null) {
        await tx.purchaseInvoiceLine.update({
          where: { id: l.id },
          data: { receivedValue },
          select: { id: true },
        });
        received = add(received, receivedValue);
        variance = add(variance, sub(net, receivedValue));
        continue;
      }
      // Releasing retention moves a debt back to the subcontractor: the cost was booked already.
      if (doc.retentionAccountId) continue;
      if (!stocked.has(l.itemId)) {
        expense = add(expense, net);
        continue;
      }
      if (inspected.has(l.itemId)) {
        throw new ConflictException({ code: 'INSPECTION_NEEDS_RECEIPT', itemId: l.itemId });
      }
      const r = await this.stock.receive(tx, ctx, {
        kind: 'purchase_receipt',
        itemId: l.itemId,
        warehouseId: doc.warehouseId,
        date: doc.date,
        sourceType: 'purchase_invoice',
        sourceId: id,
        qty: l.qty.toFixed(),
        totalCost: net,
        lotCode: l.lotCode ?? undefined,
        expiryDate: l.expiryDate ?? undefined,
        idempotencyKey: `pinv:${id}:${l.lineNo}`,
      });
      stockValue = add(stockValue, net);
      adjustment = add(adjustment, r.costAdjustment);
    }

    const total = doc.total.toFixed();
    const lines: LineInput[] = [];
    if (doc.retentionAccountId) {
      lines.push({ accountId: doc.retentionAccountId, debit: total });
    }
    if (!isZero(stockValue)) {
      lines.push({ accountId: await controlAccount(tx, 'inventory'), debit: stockValue });
    }
    if (!isZero(received)) {
      lines.push({
        accountId: await controlAccount(tx, 'grni'),
        debit: received,
        partyType: 'supplier',
        partyId: doc.supplierId,
      });
    }
    if (!isZero(expense) || !isZero(variance)) {
      const settings = await tx.purchaseSettings.findUnique({
        where: { tenantId: ctx.tenantId },
      });
      if (!settings) throw new ConflictException({ code: 'PURCHASE_SETTINGS_MISSING' });
      const accountId = settings.expenseAccountId;
      // A subcontractor's work was already put into the goods: it clears the absorbed costs.
      const linked = doc.mfgOrderId && (await this.stillSubcontracted(tx, doc));
      if (doc.mfgOrderId && !linked) {
        await tx.purchaseInvoice.update({
          where: { id },
          data: { mfgOrderId: null },
          select: { id: true },
        });
      }
      const service = linked ? await this.absorbed(tx, ctx.tenantId) : accountId;
      if (!isZero(expense)) lines.push({ accountId: service, debit: expense });
      const description = 'Purchase price difference';
      if (compare(variance, '0') > 0) lines.push({ accountId, debit: variance, description });
      if (compare(variance, '0') < 0) {
        lines.push({ accountId, credit: sub('0', variance), description });
      }
    }
    if (!isZero(doc.taxTotal.toFixed())) {
      lines.push({
        accountId: await controlAccount(tx, 'vat_input'),
        debit: doc.taxTotal.toFixed(),
      });
    }
    // Everything else is booked in the base currency. The debt keeps what the supplier billed,
    // worth exactly the sum of the converted lines.
    const owed = doc.currency
      ? {
          credit: doc.fxTotal!.toFixed(),
          currency: doc.currency,
          fxRate: doc.fxRate!.toFixed(),
          baseAmount: total,
        }
      : { credit: total };
    lines.push({
      accountId: await controlAccount(tx, 'ap'),
      ...owed,
      partyType: 'supplier',
      partyId: doc.supplierId,
      description: 'Purchase invoice',
    });
    // Before the cost adjustment, which corrects the cost of other sales.
    await tagProject(tx, lines, doc.projectId);
    lines.push(...(await costAdjustmentLines(tx, ctx.tenantId, adjustment, tenant.baseCurrency)));
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: doc.date,
      branchId: doc.branchId,
      sourceType: PURCHASE_DOC,
      sourceId: id,
      memo: doc.memo ?? undefined,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      doc.branchId,
      branch.code,
      'PINV',
      doc.date.getUTCFullYear(),
    );
    await tx.purchaseInvoice.update({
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
      action: 'purchases.invoice.post',
      entity: 'purchase_invoice',
      entityId: id,
      after: { number, journalNumber: entry.number, total },
    });
    for (const hook of this.postedHooks) await hook(tx, ctx, id);
    return number;
  }

  // ---------- internals ----------

  /** An invoice bills its order in the order's own units, whatever the item says now. */
  private async orderPacks(tx: TenantTx, orderId: string | undefined): Promise<Set<string>> {
    if (!orderId) return new Set();
    return packsOn(
      await tx.purchaseOrderLine.findMany({
        where: { orderId },
        select: { itemId: true, packUnit: true, packFactor: true },
      }),
    );
  }

  private async editable(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.purchaseInvoice.findUnique({
      where: { id },
      select: { status: true, projectId: true, currency: true },
    });
    if (!doc) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    if (doc.status === 'pending_approval') {
      throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'INVOICE_NOT_DRAFT' });
    return doc;
  }

  /** Settling a foreign invoice books the rate difference, so the account must be chosen. */
  private async requireFxSettings(tx: TenantTx, tenantId: string): Promise<void> {
    if (!(await tx.fxSettings.findUnique({ where: { tenantId }, select: { tenantId: true } }))) {
      throw new ConflictException({ code: 'FX_SETTINGS_MISSING' });
    }
  }

  /** What a foreign invoice cannot be combined with yet, and what its terms must be. */
  private async checkFx(tx: TenantTx, tenantId: string, input: PurchaseInput): Promise<void> {
    if (!input.currency) {
      if (input.fxRate) throw new BadRequestException({ code: 'FX_CURRENCY_REQUIRED' });
      return;
    }
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    if (input.currency === baseCurrency) {
      throw new BadRequestException({ code: 'BASE_CURRENCY_HAS_NO_RATE' });
    }
    if (!isSupportedCurrency(input.currency)) {
      throw new BadRequestException({ code: 'CURRENCY_UNSUPPORTED' });
    }
    if (!input.fxRate) {
      throw new BadRequestException({ code: 'FX_RATE_REQUIRED', currency: input.currency });
    }
    if (compare(input.fxRate, '0') <= 0) {
      throw new BadRequestException({ code: 'RATE_MUST_BE_POSITIVE' });
    }
    if (input.orderId || input.lines.some((l) => l.orderLineId || l.receiptLineId)) {
      throw new BadRequestException({ code: 'FX_ORDER_UNSUPPORTED' });
    }
    if (input.lines.some((l) => l.pack)) {
      throw new BadRequestException({ code: 'FX_PACK_UNSUPPORTED' });
    }
    await this.requireFxSettings(tx, tenantId);
  }

  /** The priced invoice, checked for a repeated supplier number and against its order. */
  async build(tx: TenantTx, tenantId: string, input: PurchaseInput, id?: string) {
    await this.checkFx(tx, tenantId, input);
    const { header, fxHeader, lines, currency } = await this.price(tx, tenantId, input, input);
    const duplicate = await tx.purchaseInvoice.findFirst({
      where: {
        supplierId: input.supplierId,
        supplierRef: input.supplierRef,
        status: { not: 'rejected' },
        ...(id ? { id: { not: id } } : {}),
      },
      select: { id: true },
    });
    if (duplicate) throw new ConflictException({ code: 'SUPPLIER_REF_TAKEN' });
    // Received and billed quantities are compared in the base unit.
    const matched = await matchOrder(
      tx,
      {
        ...input,
        lines: input.lines.map((l, i) => ({
          itemId: l.itemId,
          qty: lines[i]!.qty,
          receiptLineId: l.receiptLineId,
          orderLineId: l.orderLineId,
        })),
      },
      currency,
      id,
    );
    return {
      header: {
        ...header,
        ...fxHeader,
        supplierRef: input.supplierRef,
        orderId: input.orderId ?? null,
        projectId: input.projectId,
      },
      lines: lines.map((l, i) => {
        const { orderLineId, receiptLineId, lotCode, expiryDate } = matched[i]!;
        // Received goods keep the lot they came in with, so a return finds it.
        return receiptLineId
          ? { ...l, orderLineId, receiptLineId, lotCode, expiryDate }
          : { ...l, orderLineId, receiptLineId };
      }),
    };
  }

  /**
   * Every amount of a purchase document, checked and worked out on the server. With `fx` the
   * typed prices are foreign: each line is worked out in that currency, then converted and
   * rounded on its own, and the base totals are the sums of the lines.
   */
  async price(tx: TenantTx, tenantId: string, input: PriceInput, fx: FxTerms = {}) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true, branchId: true },
    });
    if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    const supplier = await tx.supplier.findUnique({
      where: { id: input.supplierId },
      select: { isActive: true, paymentTermsDays: true },
    });
    if (!supplier?.isActive) throw new BadRequestException({ code: 'SUPPLIER_NOT_FOUND' });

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

    await checkPacks(tx, input.lines, input.keptPacks);

    const lines = input.lines.map((l, i) => {
      const rate = taxes.get(l.taxCodeId);
      if (rate === undefined) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
      const discount = l.discount ?? '0';
      const { qty, unitPrice } = l.pack ? packToBase(l.pack) : l;
      // A pack line is priced from what was typed: the base price is rounded.
      const gross = sub(mul(l.pack?.qty ?? qty, l.pack?.unitPrice ?? unitPrice), discount);
      if (compare(qty, '0') <= 0) throw new BadRequestException({ code: 'QTY_INVALID' });
      if (compare(gross, '0') < 0) throw new BadRequestException({ code: 'DISCOUNT_TOO_LARGE' });
      const typed = fx.currency ?? tenant.baseCurrency;
      const typedNet = roundToCurrency(gross, typed);
      const typedTax = roundToCurrency(mul(typedNet, div(rate, '100', 5)), typed);
      const toBase = (v: string) => roundToCurrency(mul(v, fx.fxRate!), tenant.baseCurrency);
      const net = fx.currency ? toBase(typedNet) : typedNet;
      const tax = fx.currency ? toBase(typedTax) : typedTax;
      return {
        lineNo: i + 1,
        itemId: l.itemId,
        description: l.description ?? null,
        qty,
        // A foreign price is kept as typed beside its value in the base currency.
        unitPrice: fx.currency ? round(mul(unitPrice, fx.fxRate!), 6) : unitPrice,
        ...packColumns(l.pack),
        discount: fx.currency ? toBase(discount) : discount,
        fxUnitPrice: fx.currency ? unitPrice : null,
        fxDiscount: fx.currency ? discount : null,
        fxNet: fx.currency ? typedNet : null,
        fxTax: fx.currency ? typedTax : null,
        taxCodeId: l.taxCodeId,
        taxRate: rate,
        net,
        tax,
        lotCode: l.lotCode ?? null,
        expiryDate: l.expiryDate ?? null,
      };
    });
    const netTotal = add('0', ...lines.map((l) => l.net));
    const taxTotal = add('0', ...lines.map((l) => l.tax));
    const total = add(netTotal, taxTotal);
    if (isZero(total)) throw new BadRequestException({ code: 'ZERO_VALUE_INVOICE' });
    const fxNetTotal = fx.currency ? add('0', ...lines.map((l) => l.fxNet!)) : null;
    const fxTaxTotal = fx.currency ? add('0', ...lines.map((l) => l.fxTax!)) : null;
    const dueDate = new Date(input.date);
    dueDate.setUTCDate(dueDate.getUTCDate() + supplier.paymentTermsDays);
    return {
      header: {
        branchId: wh.branchId,
        warehouseId: input.warehouseId,
        supplierId: input.supplierId,
        date: input.date,
        dueDate,
        memo: input.memo ?? null,
        netTotal,
        taxTotal,
        total,
      },
      // What only an invoice keeps. Null too, so a draft can go back to the base currency.
      fxHeader: {
        currency: fx.currency ?? null,
        fxRate: fx.currency ? fx.fxRate! : null,
        fxNetTotal,
        fxTaxTotal,
        fxTotal: fx.currency ? add(fxNetTotal!, fxTaxTotal!) : null,
      },
      lines,
      currency: tenant.baseCurrency,
    };
  }
}
