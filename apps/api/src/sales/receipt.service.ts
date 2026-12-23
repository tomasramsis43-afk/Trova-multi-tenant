import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { JournalService } from '../accounting/journal.service.js';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { controlAccount, nextSalesNumber } from './posting.js';

export interface ReceiptInput {
  /** Chosen by the caller: sending the same one again returns the first receipt. */
  requestId: string;
  customerId: string;
  branchId: string;
  /** Cash or bank account the money went into. */
  accountId: string;
  date: Date;
  amount: string;
  reference?: string;
  memo?: string;
  allocations: { invoiceId: string; amount: string }[];
}

export interface OpenInvoice {
  id: string;
  number: string;
  date: Date;
  dueDate: Date;
  total: string;
  open: string;
  /** Only on a foreign invoice. */
  currency?: string;
}

/** Money received from customers, set against their invoices (ACCOUNTING_RULES section 7). */
@Injectable()
export class ReceiptService {
  constructor(private readonly journal: JournalService) {}

  async create(
    tx: TenantTx,
    ctx: StockCtx,
    input: ReceiptInput,
  ): Promise<{ id: string; number: string }> {
    // Receipts and credit limit checks for one customer queue up on the customer row.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${input.customerId}::uuid FOR UPDATE`;
    const earlier = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, number: true, customerId: true, amount: true },
    });
    if (earlier) {
      if (
        earlier.customerId !== input.customerId ||
        compare(earlier.amount.toFixed(), input.amount) !== 0
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id, number: earlier.number };
    }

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
      throw new BadRequestException({ code: 'ALLOCATED_MORE_THAN_RECEIVED' });
    }

    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { id: true },
    });
    // An inactive customer can still pay what they owe.
    if (!customer) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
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

    // Same lock a credit note takes. Sorted, so two receipts cannot deadlock.
    const ids = input.allocations.map((a) => a.invoiceId).sort();
    for (const id of ids) {
      await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const open = new Map(
      (await this.openInvoices(tx, input.customerId, ids)).map((i) => [i.id, i]),
    );
    for (const a of input.allocations) {
      const inv = open.get(a.invoiceId);
      if (!inv) throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      // Money in the company's currency cannot settle a debt in another one.
      if (inv.currency) {
        throw new ConflictException({ code: 'FX_RECEIPT_REQUIRED', invoiceId: a.invoiceId });
      }
      if (input.date < inv.date) {
        throw new BadRequestException({ code: 'RECEIPT_BEFORE_INVOICE' });
      }
      if (compare(a.amount, inv.open) > 0) {
        throw new ConflictException({
          code: 'ALLOCATION_EXCEEDS_OPEN',
          invoiceId: a.invoiceId,
          open: inv.open,
        });
      }
    }

    const id = crypto.randomUUID();
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: input.branchId,
      sourceType: 'sales.receipt',
      sourceId: id,
      memo: input.memo,
      lines: [
        { accountId: input.accountId, debit: input.amount, description: 'Receipt' },
        {
          accountId: await controlAccount(tx, 'ar'),
          credit: input.amount,
          partyType: 'customer',
          partyId: input.customerId,
          description: 'Receipt',
        },
      ],
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      input.branchId,
      branch.code,
      'RCV',
      input.date.getUTCFullYear(),
    );
    const { allocations, ...header } = input;
    await tx.salesReceipt.create({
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
    await tx.salesReceiptAllocation.createMany({
      data: allocations.map((a) => ({ ...a, tenantId: ctx.tenantId, receiptId: id })),
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.receipt.post',
      entity: 'sales_receipt',
      entityId: id,
      after: { number, journalNumber: entry.number, amount: input.amount },
    });
    return { id, number };
  }

  /** Posted invoices with something left to pay: total, less credit notes, less receipts. */
  async openInvoices(tx: TenantTx, customerId: string, only?: string[]): Promise<OpenInvoice[]> {
    const invoices = await tx.salesInvoice.findMany({
      where: { customerId, status: 'posted', ...(only ? { id: { in: only } } : {}) },
      select: { id: true, number: true, date: true, dueDate: true, total: true, currency: true },
      orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
    });
    const ids = invoices.map((i) => i.id);
    const credited = await tx.salesCreditNote.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, status: 'posted' },
      _sum: { total: true },
    });
    const paid = await tx.salesReceiptAllocation.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, receipt: { reversal: { is: null } } },
      _sum: { amount: true },
    });
    const off = new Map(credited.map((c) => [c.invoiceId, c._sum.total?.toFixed() ?? '0']));
    const got = new Map(paid.map((p) => [p.invoiceId, p._sum.amount?.toFixed() ?? '0']));
    return invoices
      .map(({ currency, ...i }) => ({
        ...i,
        ...(currency ? { currency } : {}),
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
      throw new ConflictException({ code: 'ALLOCATED_MORE_THAN_RECEIVED', unallocated: left });
    }
    const ids = allocations.map((a) => a.invoiceId);
    if (new Set(ids).size !== ids.length || r.allocations.some((a) => ids.includes(a.invoiceId))) {
      throw new ConflictException({ code: 'ALREADY_ALLOCATED' });
    }
    for (const invoiceId of [...ids].sort()) {
      await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
    }
    const open = new Map((await this.openInvoices(tx, r.customerId, ids)).map((i) => [i.id, i]));
    for (const a of allocations) {
      const inv = open.get(a.invoiceId);
      if (!inv) {
        throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      }
      if (inv.currency) {
        throw new ConflictException({ code: 'FX_RECEIPT_REQUIRED', invoiceId: a.invoiceId });
      }
      const due = inv.open;
      if (compare(a.amount, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      if (compare(a.amount, due) > 0) {
        throw new ConflictException({ code: 'ALLOCATION_EXCEEDS_OPEN', open: due });
      }
    }
    await tx.salesReceiptAllocation.createMany({
      data: allocations.map((a) => ({ ...a, tenantId: ctx.tenantId, receiptId: id })),
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.receipt.allocate',
      entity: 'sales_receipt',
      entityId: id,
      after: { allocations },
    });
  }

  /** Bounced cheque or a mistake: the money comes off again and the invoices reopen. */
  async reverse(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    input: { date: Date; reason: string },
  ): Promise<void> {
    const r = await this.lockLive(tx, id);
    if (input.date < r.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_RECEIPT' });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: r.branchId,
      sourceType: 'sales.receipt_reversal',
      sourceId: id,
      memo: input.reason,
      lines: [
        {
          accountId: await controlAccount(tx, 'ar'),
          debit: r.amount.toFixed(),
          partyType: 'customer',
          partyId: r.customerId,
          description: 'Receipt reversal',
        },
        { accountId: r.accountId, credit: r.amount.toFixed(), description: 'Receipt reversal' },
      ],
    });
    await tx.salesReceiptReversal.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        receiptId: id,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.receipt.reverse',
      entity: 'sales_receipt',
      entityId: id,
      after: { reason: input.reason, journalNumber: entry.number },
    });
  }

  /** Locks the customer (receipts have no UPDATE right to lock them) and returns a live receipt. */
  private async lockLive(tx: TenantTx, id: string) {
    const first = await tx.salesReceipt.findUnique({
      where: { id },
      select: { customerId: true },
    });
    if (!first) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${first.customerId}::uuid FOR UPDATE`;
    const r = await tx.salesReceipt.findUniqueOrThrow({
      where: { id },
      select: {
        customerId: true,
        branchId: true,
        accountId: true,
        date: true,
        amount: true,
        allocations: { select: { invoiceId: true, amount: true } },
        reversal: { select: { id: true } },
      },
    });
    if (r.reversal) throw new ConflictException({ code: 'RECEIPT_REVERSED' });
    return r;
  }
}
