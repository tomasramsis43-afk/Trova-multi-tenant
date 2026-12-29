import {
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { refundedFrom } from '../accounting/refunds.js';
import { COMPANY_SCOPE, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { CreditNoteService } from './credit-note.service.js';
import { correctionBlock } from './invoice-references.js';
import { ReceiptService } from './receipt.service.js';
import { SalesInvoiceService } from './sales-invoice.service.js';
import { savedLine } from './saved-lines.js';

/**
 * «تصحيح الفاتورة»: a posted invoice is never edited. It is credited in full, its lines are
 * copied into a new draft, and the money paid on it moves to that draft when it is posted.
 */
@Injectable()
export class InvoiceCorrectionService implements OnModuleInit {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly notes: CreditNoteService,
    private readonly receipts: ReceiptService,
  ) {}

  onModuleInit(): void {
    this.invoices.onPosted((tx, ctx, id) => this.moveMoney(tx, ctx, id));
  }

  /** `scope` is where the caller may both write invoices and post them. */
  async correct(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    input: { date: Date; reason: string },
  ): Promise<{ creditNoteId: string; creditNoteNumber: string; draftId: string }> {
    const found = await tx.salesInvoice.findUnique({
      where: { id },
      select: { branchId: true, customerId: true },
    });
    if (!found || !inBranchScope(scope, found.branchId)) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
    // The order receipts take them, so the two cannot deadlock. A second press waits here.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${found.customerId}::uuid FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    const old = await tx.salesInvoice.findUniqueOrThrow({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const blocked = await correctionBlock(tx, old);
    if (blocked) throw new ConflictException({ code: blocked });

    const note = await this.notes.createDraft(tx, ctx, scope, {
      invoiceId: id,
      date: input.date,
      reason: input.reason,
      lines: old.lines.map((l) => ({ invoiceLineNo: l.lineNo, qty: l.qty.toFixed() })),
    });
    const credited = await this.notes.postOrSubmit(tx, ctx, scope, note.id);
    // Thrown inside the transaction: the note and its request are undone with everything else.
    if (credited.status !== 'posted') {
      throw new ConflictException({ code: 'CORRECTION_NEEDS_APPROVAL' });
    }

    const due = new Date(input.date.getTime() + (old.dueDate.getTime() - old.date.getTime()));
    const draft = await this.invoices.createDraft(
      tx,
      ctx,
      scope,
      {
        customerId: old.customerId,
        warehouseId: old.warehouseId,
        date: input.date,
        dueDate: due,
        memo: old.memo ?? undefined,
        projectId: old.projectId,
        salespersonId: old.salespersonId,
        fromDocument: true,
        lines: old.lines.map(savedLine),
      },
      old.projectId,
    );
    await tx.salesInvoiceCorrection.create({
      data: {
        tenantId: ctx.tenantId,
        oldInvoiceId: id,
        newInvoiceId: draft.id,
        creditNoteId: note.id,
        reason: input.reason,
        createdBy: ctx.userId,
      },
      select: { oldInvoiceId: true },
    });
    const freed = await this.freeMoney(tx, ctx, id);
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.invoice.correct',
      entity: 'sales_invoice',
      entityId: id,
      after: {
        reason: input.reason,
        creditNoteNumber: credited.number,
        replacementId: draft.id,
        freed,
      },
    });
    return { creditNoteId: note.id, creditNoteNumber: credited.number, draftId: draft.id };
  }

  /** Takes live receipts off the old invoice and notes what each had put on it. */
  private async freeMoney(tx: TenantTx, ctx: StockCtx, id: string) {
    const allocations = await tx.salesReceiptAllocation.findMany({
      where: { invoiceId: id, receipt: { reversal: { is: null } } },
      select: { receiptId: true, amount: true },
      orderBy: { id: 'asc' },
    });
    if (!allocations.length) return [];
    await tx.salesInvoiceCorrectionMoney.createMany({
      data: allocations.map((a, position) => ({
        tenantId: ctx.tenantId,
        oldInvoiceId: id,
        receiptId: a.receiptId,
        amount: a.amount,
        position,
      })),
    });
    await tx.$queryRaw`SELECT release_replaced_allocations(${id}::uuid) AS n`;
    return allocations.map((a) => ({ receiptId: a.receiptId, amount: a.amount.toFixed() }));
  }

  /**
   * The replacement is posted: the freed money goes on it, as far as each receipt still has it
   * (it may have been refunded or set elsewhere since) and the invoice still needs it.
   */
  private async moveMoney(tx: TenantTx, ctx: StockCtx, id: string): Promise<void> {
    const link = await tx.salesInvoiceCorrection.findFirst({ where: { newInvoiceId: id } });
    if (!link) return;
    const money = await tx.salesInvoiceCorrectionMoney.findMany({
      where: { oldInvoiceId: link.oldInvoiceId },
      orderBy: { position: 'asc' },
    });
    if (!money.length) return;
    // The draft may have been given to another customer, whose invoice this money cannot pay.
    const { customerId } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id },
      select: { customerId: true },
    });
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${customerId}::uuid FOR UPDATE`;
    for (const m of money) {
      // The money was on the old invoice already, so no branch limit applies to moving it.
      const [open] = await this.receipts.openInvoices(tx, COMPANY_SCOPE, customerId, [id]);
      if (!open || open.currency) return;
      const r = await tx.salesReceipt.findUniqueOrThrow({
        where: { id: m.receiptId },
        select: {
          customerId: true,
          amount: true,
          withheld: true,
          allocations: { select: { amount: true } },
          reversal: { select: { id: true } },
        },
      });
      if (r.reversal || r.customerId !== customerId) continue;
      const left = sub(
        sub(
          add(r.amount.toFixed(), r.withheld.toFixed()),
          add('0', ...r.allocations.map((a) => a.amount.toFixed())),
        ),
        await refundedFrom(tx, { receiptId: m.receiptId }),
      );
      const amount = [left, open.open].reduce(
        (least, v) => (compare(v, least) < 0 ? v : least),
        m.amount.toFixed(),
      );
      if (compare(amount, '0') <= 0) continue;
      await this.receipts.allocate(tx, ctx, COMPANY_SCOPE, m.receiptId, [
        { invoiceId: id, amount },
      ]);
    }
  }
}
