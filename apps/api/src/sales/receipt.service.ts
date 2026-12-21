import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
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
      select: { type: true, isActive: true, isPostable: true, controlKind: true },
    });
    if (
      !account?.isActive ||
      !account.isPostable ||
      account.controlKind ||
      account.type !== 'asset'
    ) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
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
      select: { id: true, number: true, date: true, dueDate: true, total: true },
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
      where: { invoiceId: { in: ids } },
      _sum: { amount: true },
    });
    const off = new Map(credited.map((c) => [c.invoiceId, c._sum.total?.toFixed() ?? '0']));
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
}
