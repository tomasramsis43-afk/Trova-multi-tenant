import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, div, isZero, mul, roundToCurrency, sub } from '@trova/money';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { winLead } from '../crm/quote-link.js';
import { packOf, packsOn, packsOf } from '../inventory/pack.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { checkProject } from '../projects/project-link.js';
import { invoicedByLine } from './order-remaining.js';
import { nextSalesNumber } from './posting.js';
import { COMPANY_SCOPE, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { SalesInvoiceService, type InvoiceInput } from './sales-invoice.service.js';

export type OrderKind = 'quote' | 'order';
export type OrderInput = InvoiceInput & { validUntil?: Date };

const DOC = { quote: 'sales.quote', order: 'sales.order' } as const;

/**
 * Quotes and sales orders: draft, confirm (through approval when a policy asks), then
 * quote -> order -> draft invoice. They move no stock and no money, and reserve nothing.
 */
@Injectable()
export class SalesOrderService implements OnModuleInit {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    for (const docType of Object.values(DOC)) {
      this.approvals.onDecided(docType, async (tx, req) => {
        const ctx = { tenantId: req.tenantId, userId: req.requestedBy };
        if (req.status === 'approved') await this.markConfirmed(tx, ctx, req.docId);
        else if (req.status === 'rejected') await this.setStatus(tx, req.docId, 'rejected');
        else if (req.status === 'cancelled') await this.setStatus(tx, req.docId, 'draft');
      });
    }
  }

  async createDraft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    kind: OrderKind,
    input: OrderInput,
    link: { sourceId?: string; leadId?: string } = {},
  ): Promise<{ id: string }> {
    // An order made from a quote takes over the quote's project, closed or not.
    await checkProject(tx, input.projectId, {
      customerId: input.customerId,
      was: link.sourceId ? input.projectId : undefined,
    });
    const { header, lines } = await this.build(tx, ctx.tenantId, scope, input);
    const doc = await tx.salesOrder.create({
      data: { ...header, ...link, kind, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await tx.salesOrderLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, orderId: doc.id })),
    });
    return doc;
  }

  async replaceDraft(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    kind: OrderKind,
    id: string,
    input: OrderInput,
  ): Promise<void> {
    const old = await this.expect(tx, scope, kind, id, 'draft');
    if (old.leadId && old.customerId !== input.customerId) {
      throw new ConflictException({ code: 'LEAD_CUSTOMER_MISMATCH' });
    }
    await checkProject(tx, input.projectId === undefined ? old.projectId : input.projectId, {
      customerId: input.customerId,
      was: old.projectId,
    });
    const { header, lines } = await this.build(tx, ctx.tenantId, scope, {
      ...input,
      keptPacks: packsOn(old.lines),
    });
    await tx.salesOrder.update({ where: { id }, data: header, select: { id: true } });
    await tx.salesOrderLine.deleteMany({ where: { orderId: id } });
    await tx.salesOrderLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId: ctx.tenantId, orderId: id })),
    });
  }

  async confirm(tx: TenantTx, ctx: StockCtx, scope: BranchScope, kind: OrderKind, id: string) {
    const doc = await this.expect(tx, scope, kind, id, 'draft');
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: DOC[kind],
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

  async cancel(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    kind: OrderKind,
    id: string,
  ): Promise<void> {
    const doc = await this.expect(tx, scope, kind, id, 'draft', 'confirmed');
    // A partly invoiced order stays open; its invoices would be left behind a cancelled order.
    if (kind === 'order' && (await invoicedByLine(tx, doc)).invoiceIds.length) {
      throw new ConflictException({ code: 'ORDER_ALREADY_INVOICED' });
    }
    await this.setStatus(tx, id, 'cancelled');
    await this.audit(tx, ctx, id, `sales.${kind}.cancel`, {});
  }

  /** An order whose invoice was deleted or rejected is cancelled; a live invoice keeps it. */
  async cancelUninvoiced(tx: TenantTx, ctx: StockCtx, id: string): Promise<void> {
    const order = await this.expect(tx, COMPANY_SCOPE, 'order', id, 'converted');
    if ((await invoicedByLine(tx, order)).invoiceIds.length) {
      throw new ConflictException({ code: 'ORDER_ALREADY_INVOICED' });
    }
    await this.setStatus(tx, id, 'cancelled');
    await this.audit(tx, ctx, id, 'sales.order.cancel', {});
  }

  /**
   * Gives up on what is left of a partly invoiced order: nothing more is invoiced from it. With
   * nothing invoiced yet, cancelling is the way.
   */
  async close(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    reason: string,
  ): Promise<void> {
    const order = await this.expect(tx, scope, 'order', id, 'confirmed');
    const { invoiced, invoiceIds } = await invoicedByLine(tx, order);
    if (!invoiceIds.length) throw new ConflictException({ code: 'ORDER_NOT_INVOICED' });
    await tx.salesOrder.update({
      where: { id },
      data: {
        status: 'converted',
        closedAt: new Date(),
        closedBy: ctx.userId,
        closeReason: reason,
      },
      select: { id: true },
    });
    const left = order.lines.flatMap((l) => {
      const qty = sub(l.qty.toFixed(), invoiced.get(l.lineNo)!);
      return isZero(qty) ? [] : [{ lineNo: l.lineNo, qty }];
    });
    await this.audit(tx, ctx, id, 'sales.order.close', { reason, left });
  }

  /** An accepted quote becomes a draft order with the same lines. */
  async toOrder(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    date: Date,
  ): Promise<{ id: string }> {
    const quote = await this.expect(tx, scope, 'quote', id, 'confirmed');
    if (quote.validUntil && date > quote.validUntil) {
      throw new ConflictException({ code: 'QUOTE_EXPIRED' });
    }
    const order = await this.createDraft(tx, ctx, scope, 'order', this.asInput(quote, date), {
      sourceId: id,
    });
    await this.setStatus(tx, id, 'converted');
    if (quote.leadId) await winLead(tx, ctx, quote.leadId);
    await this.audit(tx, ctx, id, 'sales.quote.convert', { orderId: order.id });
    return order;
  }

  /**
   * Some or all of a confirmed order becomes a draft invoice; posting that is what moves stock and
   * money. The order stays open until every quantity is on an invoice.
   */
  async toInvoice(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    date: Date,
    picked?: { lineNo: number; qty: string }[],
  ): Promise<{ id: string }> {
    const order = await this.expect(tx, scope, 'order', id, 'confirmed', 'converted');
    if (order.closedAt) throw new ConflictException({ code: 'ORDER_CLOSED' });
    const { invoiced, discounted } = await invoicedByLine(tx, order);
    const remaining = new Map(
      order.lines.map((l) => [l.lineNo, sub(l.qty.toFixed(), invoiced.get(l.lineNo)!)]),
    );
    if ([...remaining.values()].every(isZero)) {
      throw new ConflictException({ code: 'ORDER_ALREADY_INVOICED' });
    }
    const take = new Map<number, string>();
    for (const p of picked ?? [...remaining].map(([lineNo, qty]) => ({ lineNo, qty }))) {
      if (isZero(p.qty)) continue;
      const open = remaining.get(p.lineNo);
      if (open === undefined || take.has(p.lineNo) || compare(p.qty, open) > 0) {
        throw new BadRequestException({ code: 'ORDER_QTY_EXCEEDED', lineNo: p.lineNo });
      }
      take.set(p.lineNo, p.qty);
    }
    if (!take.size) throw new BadRequestException({ code: 'NOTHING_TO_INVOICE' });

    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const input = this.asInput(order, date);
    const lines = order.lines.flatMap((l, i) => {
      const qty = take.get(l.lineNo);
      if (!qty) return [];
      // In the line's own terms: with the tax inside on a gross line, before tax on any other.
      const gross = l.grossUnitPrice?.toFixed();
      const whole = (l.grossDiscount ?? l.discount).toFixed();
      // The line's discount follows the quantity; the part that completes it takes the rest.
      const left = sub(whole, discounted.get(l.lineNo)!);
      let discount = left;
      if (compare(qty, remaining.get(l.lineNo)!) < 0) {
        const share = div(mul(whole, qty), l.qty.toFixed(), 6);
        const down = roundToCurrency(share, baseCurrency, 'down');
        if (compare(down, left) < 0) discount = down;
      }
      // A part that is a whole number of packs stays in packs; any other goes in the base unit.
      const pack = packOf(l);
      const packs = pack && packsOf(qty, pack.factor);
      const unitPrice =
        gross === undefined ? l.unitPrice.toFixed() : pack ? div(gross, pack.factor, 6) : gross;
      const price = packs ? (gross ?? pack!.unitPrice) : unitPrice;
      // Never more than this part is worth, if an earlier invoice carried less than its share.
      const worth = roundToCurrency(mul(packs ?? qty, price), baseCurrency, 'down');
      if (compare(discount, worth) > 0) discount = worth;
      const { itemId, description, taxCodeId, lotCode, priceIncludesTax } = input.lines[i]!;
      const line = { itemId, description, taxCodeId, lotCode, discount, priceIncludesTax };
      return [
        packs
          ? { ...line, pack: { ...pack!, unitPrice: price, qty: packs } }
          : { ...line, qty, unitPrice },
      ];
    });
    const invoice = await this.invoices.createDraft(
      tx,
      ctx,
      scope,
      { ...input, lines },
      order.projectId,
    );
    await tx.salesOrderInvoice.create({
      data: { tenantId: ctx.tenantId, orderId: id, invoiceId: invoice.id },
      select: { invoiceId: true },
    });
    const complete = [...remaining].every(([lineNo, qty]) =>
      isZero(sub(qty, take.get(lineNo) ?? '0')),
    );
    await tx.salesOrder.update({
      where: { id },
      data: { status: complete ? 'converted' : 'confirmed', invoiceId: invoice.id },
      select: { id: true },
    });
    // The one invoice an older order named must not be forgotten once the column moves on.
    if (order.invoiceId) {
      await tx.salesOrderInvoice.createMany({
        data: [{ tenantId: ctx.tenantId, orderId: id, invoiceId: order.invoiceId }],
        skipDuplicates: true,
      });
    }
    await this.audit(tx, ctx, id, 'sales.order.invoice', { invoiceId: invoice.id });
    return invoice;
  }

  // ---------- internals ----------

  private async build(tx: TenantTx, tenantId: string, scope: BranchScope, input: OrderInput) {
    const { validUntil, ...rest } = input;
    if (validUntil && validUntil < input.date) {
      throw new BadRequestException({ code: 'VALID_UNTIL_BEFORE_DATE' });
    }
    const built = await this.invoices.build(tx, tenantId, scope, rest);
    const header: Omit<typeof built.header, 'dueDate'> & { dueDate?: Date } = { ...built.header };
    delete header.dueDate;
    return { header: { ...header, validUntil: validUntil ?? null }, lines: built.lines };
  }

  private asInput(doc: Awaited<ReturnType<SalesOrderService['expect']>>, date: Date): OrderInput {
    return {
      customerId: doc.customerId,
      warehouseId: doc.warehouseId,
      date,
      memo: doc.memo ?? undefined,
      projectId: doc.projectId,
      fromDocument: true,
      lines: doc.lines.map((l) => {
        const pack = packOf(l);
        const gross = l.grossUnitPrice?.toFixed();
        return {
          itemId: l.itemId,
          description: l.description ?? undefined,
          ...(pack
            ? { pack: gross ? { ...pack, unitPrice: gross } : pack }
            : { qty: l.qty.toFixed(), unitPrice: gross ?? l.unitPrice.toFixed() }),
          ...(gross ? { priceIncludesTax: true as const } : {}),
          discount: (l.grossDiscount ?? l.discount).toFixed(),
          taxCodeId: l.taxCodeId,
          lotCode: l.lotCode ?? undefined,
        };
      }),
    };
  }

  /**
   * Locks the document and checks it is the right kind, in the caller's branches and in one of
   * the given states. Another branch's document answers as a missing one.
   */
  private async expect(
    tx: TenantTx,
    scope: BranchScope,
    kind: OrderKind,
    id: string,
    ...states: string[]
  ) {
    await tx.$executeRaw`SELECT 1 FROM sales_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.salesOrder.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!doc || doc.kind !== kind || !inBranchScope(scope, doc.branchId)) {
      throw new NotFoundException({ code: 'DOCUMENT_NOT_FOUND' });
    }
    if (!states.includes(doc.status)) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: doc.status });
    }
    return doc;
  }

  private async setStatus(
    tx: TenantTx,
    id: string,
    status: 'draft' | 'pending_approval' | 'rejected' | 'cancelled' | 'converted',
  ): Promise<void> {
    await tx.salesOrder.update({ where: { id }, data: { status }, select: { id: true } });
  }

  private async markConfirmed(tx: TenantTx, ctx: StockCtx, id: string): Promise<string> {
    const doc = await tx.salesOrder.findUniqueOrThrow({
      where: { id },
      select: { kind: true, date: true, branchId: true },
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
      doc.kind === 'quote' ? 'QUO' : 'SO',
      doc.date.getUTCFullYear(),
    );
    await tx.salesOrder.update({
      where: { id },
      data: { status: 'confirmed', number },
      select: { id: true },
    });
    await this.audit(tx, ctx, id, `sales.${doc.kind}.confirm`, { number });
    return number;
  }

  private audit(tx: TenantTx, ctx: StockCtx, id: string, action: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'sales_order',
      entityId: id,
      after,
    });
  }
}
