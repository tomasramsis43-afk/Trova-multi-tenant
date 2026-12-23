import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { JournalService } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { controlAccount, nextSalesNumber } from '../sales/posting.js';

export interface PaymentInput {
  /** Chosen by the caller: sending the same one again returns the first payment. */
  requestId: string;
  supplierId: string;
  branchId: string;
  /** Cash or bank account the money went into. */
  accountId: string;
  date: Date;
  amount: string;
  reference?: string;
  memo?: string;
  allocations: { invoiceId: string; amount: string }[];
}

export const PAYMENT_DOC = 'payments.payment';

export type PaymentResult =
  { id: string; number: string } | { id: string; number: null; status: 'pending_approval' };

/** What is kept of a payment until it is approved; the date as YYYY-MM-DD. */
type Held = Omit<PaymentInput, 'date'> & { date: string };

export interface OpenInvoice {
  id: string;
  number: string;
  date: Date;
  dueDate: Date;
  total: string;
  open: string;
  /** Set on a foreign invoice, which cannot be settled yet. */
  currency: string | null;
}

/** A payment is base-currency cash; it cannot say how much of a foreign debt it settles. */
function requireBaseInvoice(invoice: OpenInvoice): void {
  if (invoice.currency) {
    throw new ConflictException({ code: 'FX_PAYMENT_REQUIRED', invoiceId: invoice.id });
  }
}

/** Money paid to suppliers, set against their invoices. */
@Injectable()
export class PaymentService implements OnModuleInit {
  constructor(
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  onModuleInit(): void {
    this.approvals.onDecided(PAYMENT_DOC, async (tx, req) => {
      // A request raised for something that is not a held payment has nothing to book.
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(req.docId)) return;
      await tx.$executeRaw`SELECT 1 FROM supplier_payment_requests WHERE id = ${req.docId}::uuid FOR UPDATE`;
      const held = await tx.supplierPaymentRequest.findUnique({ where: { id: req.docId } });
      if (!held || held.status !== 'pending') return;
      if (req.status !== 'approved') {
        if (req.status !== 'rejected' && req.status !== 'cancelled') return;
        await tx.supplierPaymentRequest.update({
          where: { id: held.id },
          data: { status: req.status },
          select: { id: true },
        });
        return;
      }
      const kept = held.payload as unknown as Held;
      const ctx = { tenantId: req.tenantId, userId: req.requestedBy };
      // Checked again: invoices may have been settled, or a period closed, while it waited.
      const input = { ...kept, date: new Date(kept.date) };
      const branchCode = await this.check(tx, ctx, input);
      const paid = await this.book(tx, ctx, input, branchCode, held.id);
      await tx.supplierPaymentRequest.update({
        where: { id: held.id },
        data: { status: 'posted', paymentId: paid.id },
        select: { id: true },
      });
    });
  }

  /** Posted at once, or held for approval when a company policy covers it. */
  async create(tx: TenantTx, ctx: StockCtx, input: PaymentInput): Promise<PaymentResult> {
    // Payments and credit limit checks for one supplier queue up on the supplier row.
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${input.supplierId}::uuid FOR UPDATE`;
    const earlier = await tx.supplierPayment.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, number: true, supplierId: true, amount: true },
    });
    if (earlier) {
      if (
        earlier.supplierId !== input.supplierId ||
        compare(earlier.amount.toFixed(), input.amount) !== 0
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id, number: earlier.number };
    }
    const waiting = await tx.supplierPaymentRequest.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, supplierId: true, amount: true, status: true },
    });
    if (waiting) {
      if (
        waiting.supplierId !== input.supplierId ||
        compare(waiting.amount.toFixed(), input.amount) !== 0 ||
        waiting.status === 'posted'
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      if (waiting.status !== 'pending') {
        throw new ConflictException({ code: 'PAYMENT_REQUEST_CLOSED' });
      }
      return { id: waiting.id, number: null, status: 'pending_approval' };
    }

    const branchCode = await this.check(tx, ctx, input);
    // Refused now, not to the last approver: a closed period or a chart with no payables.
    await this.journal.checkOpenDate(tx, input.date);
    await controlAccount(tx, 'ap');
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const id = crypto.randomUUID();
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: PAYMENT_DOC,
      docId: id,
      facts: { amount: input.amount, currency: baseCurrency, branchId: input.branchId },
      requestedBy: ctx.userId,
    });
    if (res.status === 'approved') return this.book(tx, ctx, input, branchCode);
    await tx.supplierPaymentRequest.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        requestId: input.requestId,
        supplierId: input.supplierId,
        amount: input.amount,
        payload: {
          ...input,
          date: input.date.toISOString().slice(0, 10),
        } as unknown as Prisma.InputJsonValue,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    return { id, number: null, status: 'pending_approval' };
  }

  /** Everything that must hold before money is booked. Returns the branch's code. */
  private async check(tx: TenantTx, ctx: StockCtx, input: PaymentInput): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${input.supplierId}::uuid FOR UPDATE`;
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const exact = (v: string) => {
      if (compare(v, '0') <= 0 || compare(v, roundToCurrency(v, tenant.baseCurrency)) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
    };
    exact(input.amount);
    input.allocations.forEach((a) => exact(a.amount));
    if (new Set(input.allocations.map((a) => a.invoiceId)).size !== input.allocations.length) {
      throw new BadRequestException({ code: 'DUPLICATE_INVOICE' });
    }
    if (compare(add('0', ...input.allocations.map((a) => a.amount)), input.amount) > 0) {
      throw new BadRequestException({ code: 'ALLOCATED_MORE_THAN_PAID' });
    }

    const supplier = await tx.supplier.findUnique({
      where: { id: input.supplierId },
      select: { id: true },
    });
    // An inactive supplier can still be paid what is owed.
    if (!supplier) throw new BadRequestException({ code: 'SUPPLIER_NOT_FOUND' });
    const branch = await tx.branch.findUnique({
      where: { id: input.branchId },
      select: { code: true, isActive: true },
    });
    if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    const account = await tx.account.findUnique({
      where: { id: input.accountId },
      select: { type: true, isActive: true, isPostable: true, controlKind: true, currency: true },
    });
    if (
      !account?.isActive ||
      !account.isPostable ||
      account.controlKind ||
      account.type !== 'asset'
    ) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    // Money in another currency is not booked yet: refused here, not as an unbalanced entry.
    if (account.currency && account.currency !== tenant.baseCurrency) {
      throw new BadRequestException({ code: 'ACCOUNT_CURRENCY_UNSUPPORTED' });
    }

    // Same lock a purchase return takes. Sorted, so two payments cannot deadlock.
    const ids = input.allocations.map((a) => a.invoiceId).sort();
    for (const id of ids) {
      await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const open = new Map(
      (await this.openInvoices(tx, input.supplierId, ids)).map((i) => [i.id, i]),
    );
    for (const a of input.allocations) {
      const inv = open.get(a.invoiceId);
      if (!inv) throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      requireBaseInvoice(inv);
      if (input.date < inv.date) {
        throw new BadRequestException({ code: 'PAYMENT_BEFORE_INVOICE' });
      }
      if (compare(a.amount, inv.open) > 0) {
        throw new ConflictException({
          code: 'ALLOCATION_EXCEEDS_OPEN',
          invoiceId: a.invoiceId,
          open: inv.open,
        });
      }
    }

    return branch.code;
  }

  private async book(
    tx: TenantTx,
    ctx: StockCtx,
    input: PaymentInput,
    branchCode: string,
    heldId?: string,
  ): Promise<{ id: string; number: string }> {
    const id = crypto.randomUUID();
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: input.branchId,
      sourceType: 'purchases.payment',
      sourceId: id,
      memo: input.memo,
      lines: [
        { accountId: input.accountId, credit: input.amount, description: 'Payment' },
        {
          accountId: await controlAccount(tx, 'ap'),
          debit: input.amount,
          partyType: 'supplier',
          partyId: input.supplierId,
          description: 'Payment',
        },
      ],
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      input.branchId,
      branchCode,
      'PAY',
      input.date.getUTCFullYear(),
    );
    const { allocations, ...header } = input;
    await tx.supplierPayment.create({
      data: {
        ...header,
        id,
        tenantId: ctx.tenantId,
        number,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.supplierPaymentAllocation.createMany({
      data: allocations.map((a) => ({ ...a, tenantId: ctx.tenantId, paymentId: id })),
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'purchases.payment.post',
      entity: 'supplier_payment',
      entityId: id,
      after: {
        number,
        journalNumber: entry.number,
        amount: input.amount,
        ...(heldId ? { heldRequestId: heldId } : {}),
      },
    });
    return { id, number };
  }

  /** Posted invoices with something left to pay: total, less returns, less payments. */
  async openInvoices(tx: TenantTx, supplierId: string, only?: string[]): Promise<OpenInvoice[]> {
    const invoices = await tx.purchaseInvoice.findMany({
      where: { supplierId, status: 'posted', ...(only ? { id: { in: only } } : {}) },
      select: { id: true, number: true, date: true, dueDate: true, total: true, currency: true },
      orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
    });
    const ids = invoices.map((i) => i.id);
    const returned = await tx.purchaseReturn.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, status: 'posted' },
      _sum: { total: true },
    });
    const paid = await tx.supplierPaymentAllocation.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, payment: { reversal: { is: null } } },
      _sum: { amount: true },
    });
    const off = new Map(returned.map((r) => [r.invoiceId, r._sum.total?.toFixed() ?? '0']));
    const got = new Map(paid.map((p) => [p.invoiceId, p._sum.amount?.toFixed() ?? '0']));
    return invoices
      .map((i) => ({
        ...i,
        number: i.number!,
        total: i.total.toFixed(),
        open: sub(sub(i.total.toFixed(), off.get(i.id) ?? '0'), got.get(i.id) ?? '0'),
      }))
      .filter((i) => compare(i.open, '0') > 0);
  }

  /** Set more of an earlier advance against invoices. The ledger does not change. */
  async allocate(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    allocations: { invoiceId: string; amount: string }[],
  ): Promise<void> {
    const r = await this.lockLive(tx, id);
    const used = add('0', ...r.allocations.map((a) => a.amount.toFixed()));
    const left = sub(r.amount.toFixed(), used);
    const asked = add('0', ...allocations.map((a) => a.amount));
    if (compare(asked, left) > 0) {
      throw new ConflictException({ code: 'ALLOCATED_MORE_THAN_PAID', unallocated: left });
    }
    const ids = allocations.map((a) => a.invoiceId);
    if (new Set(ids).size !== ids.length || r.allocations.some((a) => ids.includes(a.invoiceId))) {
      throw new ConflictException({ code: 'ALREADY_ALLOCATED' });
    }
    for (const invoiceId of [...ids].sort()) {
      await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
    }
    const open = new Map((await this.openInvoices(tx, r.supplierId, ids)).map((i) => [i.id, i]));
    for (const a of allocations) {
      const inv = open.get(a.invoiceId);
      if (!inv) {
        throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      }
      requireBaseInvoice(inv);
      const due = inv.open;
      if (compare(a.amount, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      if (compare(a.amount, due) > 0) {
        throw new ConflictException({ code: 'ALLOCATION_EXCEEDS_OPEN', open: due });
      }
    }
    await tx.supplierPaymentAllocation.createMany({
      data: allocations.map((a) => ({ ...a, tenantId: ctx.tenantId, paymentId: id })),
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'purchases.payment.allocate',
      entity: 'supplier_payment',
      entityId: id,
      after: { allocations },
    });
  }

  /** Bounced cheque or a mistake: the money comes back and the invoices reopen. */
  async reverse(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: { date: Date; reason: string },
  ): Promise<void> {
    const r = await this.lockLive(tx, id);
    if (input.date < r.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_PAYMENT' });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: r.branchId,
      sourceType: 'purchases.payment_reversal',
      sourceId: id,
      memo: input.reason,
      lines: [
        {
          accountId: await controlAccount(tx, 'ap'),
          credit: r.amount.toFixed(),
          partyType: 'supplier',
          partyId: r.supplierId,
          description: 'Payment reversal',
        },
        { accountId: r.accountId, debit: r.amount.toFixed(), description: 'Payment reversal' },
      ],
    });
    await tx.supplierPaymentReversal.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        paymentId: id,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'purchases.payment.reverse',
      entity: 'supplier_payment',
      entityId: id,
      after: { reason: input.reason, journalNumber: entry.number },
    });
  }

  /** Locks the supplier (payments have no UPDATE right to lock them) and returns a live payment. */
  private async lockLive(tx: TenantTx, id: string) {
    const first = await tx.supplierPayment.findUnique({
      where: { id },
      select: { supplierId: true },
    });
    if (!first) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${first.supplierId}::uuid FOR UPDATE`;
    const r = await tx.supplierPayment.findUniqueOrThrow({
      where: { id },
      select: {
        supplierId: true,
        branchId: true,
        accountId: true,
        date: true,
        amount: true,
        allocations: { select: { invoiceId: true, amount: true } },
        reversal: { select: { id: true } },
      },
    });
    if (r.reversal) throw new ConflictException({ code: 'PAYMENT_REVERSED' });
    return r;
  }
}
