import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { MONEY_ACCOUNT } from '../accounting/cash-reports.js';
import {
  isSupportedCurrency,
  realizedAccount,
  realizedFxLine,
  settledBase,
} from '../accounting/fx.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { reversalLines } from '../accounting/reversal-lines.js';
import {
  chequeAccount,
  keepCheque,
  refuseCleared,
  type ChequeInput,
} from '../accounting/cheques.js';
import { refundedFrom } from '../accounting/refunds.js';
import {
  refuseBaseBeyondNet,
  sameWithholding,
  withholdingOf,
  type WithholdingInput,
} from '../accounting/withholding.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { issueAdvance, settleAdvances } from './advances.js';
import { controlAccount, nextSalesNumber } from './posting.js';

export interface ReceiptInput {
  /** Chosen by the caller: sending the same one again returns the first receipt. */
  requestId: string;
  customerId: string;
  branchId: string;
  /** Cash or bank account the money went into. */
  accountId: string;
  date: Date;
  /** Cash that came in, in the base currency. */
  amount: string;
  /** Receiving against foreign invoices: their currency and how much of it was paid. */
  currency?: string;
  fxAmount?: string;
  reference?: string;
  memo?: string;
  /** Set: money by a post-dated cheque, which goes to the cheques account, not to `accountId`. */
  cheque?: ChequeInput;
  /** Tax held back: it settles the invoices beside the cash in `amount`. */
  withholding?: WithholdingInput;
  /** `amount` on a base receipt, `fxAmount` on a foreign one. */
  /** Set by the server only, never read from a request. */
  held?: boolean;
  /** Saudi: issue an advance invoice, at this tax code, for whatever stays unallocated. */
  advanceTaxCodeId?: string;
  allocations: { invoiceId: string; amount?: string; fxAmount?: string }[];
}

export interface OpenInvoice {
  id: string;
  number: string;
  date: Date;
  dueDate: Date;
  total: string;
  /** Base value still owed: at the invoice's rate on a foreign invoice. */
  open: string;
  /** The last four are set on a foreign invoice only. */
  currency?: string;
  fxRate?: string;
  fxTotal?: string;
  fxOpen?: string;
}

/** An allocation as booked: the base value of the debt, and on a foreign invoice its terms. */
interface Settled {
  invoiceId: string;
  amount: string;
  fxAmount?: string;
  fxRate?: string;
}

/** Whether a repeated request asks for the same money as the one already kept. */
function sameMoney(
  kept: {
    amount: string;
    currency: string | null;
    fxAmount?: string;
    withholding?: WithholdingInput;
  },
  input: ReceiptInput,
): boolean {
  return (
    compare(kept.amount, input.amount) === 0 &&
    kept.currency === (input.currency ?? null) &&
    (kept.fxAmount && input.fxAmount
      ? compare(kept.fxAmount, input.fxAmount) === 0
      : !kept.fxAmount && !input.fxAmount) &&
    sameWithholding(kept.withholding, input.withholding)
  );
}

/**
 * The accounts a receipt may put money into, for the form and for saving. A branch user gets cash
 * and bank accounts only, and none that is the till of a device in a branch outside the scope,
 * except the company's main cash account (1101), which branches share.
 */
export async function receivingAccounts(tx: TenantTx, scope: BranchScope, id?: string) {
  let reach: string[] | null = null;
  if (scope.kind === 'branches') {
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT a.id FROM accounts a
       WHERE ${MONEY_ACCOUNT}
         AND (a.code = '1101' OR NOT EXISTS (
               SELECT 1 FROM pos_devices d
                WHERE d.cash_account_id = a.id
                  AND d.branch_id <> ALL (${[...scope.ids]}::uuid[])))`);
    reach = rows.map((r) => r.id);
  }
  const cheques = await tx.chequeSettings.findFirst();
  const retention = await tx.retentionSettings.findFirst();
  const withholding = await tx.withholdingSettings.findFirst();
  const held = [
    withholding?.receivableAccountId,
    cheques?.collectionAccountId,
    cheques?.payableAccountId,
    retention?.accountId,
  ].flatMap((a) => a ?? []);
  return tx.account.findMany({
    where: {
      type: 'asset',
      isPostable: true,
      controlKind: null,
      AND: [reach ? { id: { in: reach } } : {}, id ? { id } : {}, { id: { notIn: held } }],
    },
    select: {
      id: true,
      code: true,
      nameAr: true,
      nameEn: true,
      type: true,
      isActive: true,
      isPostable: true,
      controlKind: true,
      currency: true,
    },
    orderBy: { code: 'asc' },
  });
}

/** Money received from customers, set against their invoices (ACCOUNTING_RULES section 7). */
@Injectable()
export class ReceiptService {
  constructor(private readonly journal: JournalService) {}

  async create(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    input: ReceiptInput,
  ): Promise<{ id: string; number: string }> {
    // Receipts and credit limit checks for one customer queue up on the customer row.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${input.customerId}::uuid FOR UPDATE`;
    const earlier = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: {
        id: true,
        number: true,
        customerId: true,
        amount: true,
        currency: true,
        fxAmount: true,
        branchId: true,
        withholdingRateId: true,
        withholdingBase: true,
      },
    });
    if (earlier) {
      const kept = {
        amount: earlier.amount.toFixed(),
        currency: earlier.currency,
        fxAmount: earlier.fxAmount?.toFixed(),
        withholding: earlier.withholdingRateId
          ? { rateId: earlier.withholdingRateId, base: earlier.withholdingBase!.toFixed() }
          : undefined,
      };
      // A receipt of a branch outside the scope is not handed back.
      if (
        earlier.customerId !== input.customerId ||
        !sameMoney(kept, input) ||
        !inBranchScope(scope, earlier.branchId)
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id, number: earlier.number };
    }

    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const exact = (v: string | undefined, currency = tenant.baseCurrency) => {
      if (!v || compare(v, '0') <= 0 || compare(v, roundToCurrency(v, currency)) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
    };
    exact(input.amount);
    if (new Set(input.allocations.map((a) => a.invoiceId)).size !== input.allocations.length) {
      throw new BadRequestException({ code: 'DUPLICATE_INVOICE' });
    }
    const { currency, cheque } = input;
    if (cheque && currency) throw new BadRequestException({ code: 'FX_CHEQUE_UNSUPPORTED' });
    if (cheque) input = { ...input, accountId: await chequeAccount(tx, ctx.tenantId, 'in') };
    if (currency) {
      await this.checkForeign(tx, ctx.tenantId, tenant.baseCurrency, input);
      input.allocations.forEach((a) => exact(a.fxAmount, currency));
      const asked = add('0', ...input.allocations.map((a) => a.fxAmount!));
      const over = compare(asked, input.fxAmount!);
      if (over > 0) throw new BadRequestException({ code: 'ALLOCATED_MORE_THAN_RECEIVED' });
      // Money beyond the invoices would be a foreign advance, which is not built.
      if (over < 0) throw new BadRequestException({ code: 'FX_ADVANCE_UNSUPPORTED' });
    } else {
      if (input.fxAmount || input.allocations.some((a) => a.fxAmount)) {
        throw new BadRequestException({ code: 'FX_CURRENCY_REQUIRED' });
      }
      input.allocations.forEach((a) => exact(a.amount));
    }
    let wht: Awaited<ReturnType<typeof withholdingOf>> | null = null;
    if (input.withholding) {
      // A cheque or another currency would need their own treatment: refused until built.
      if (currency || cheque || input.held) {
        throw new BadRequestException({ code: 'WITHHOLDING_UNSUPPORTED' });
      }
      wht = await withholdingOf(
        tx,
        ctx.tenantId,
        'receivable',
        input.withholding,
        tenant.baseCurrency,
      );
    }
    if (!currency) {
      // What is left over is an advance, even from a customer who also owes another currency.
      const asked = add('0', ...input.allocations.map((a) => a.amount!));
      const gross = add(input.amount, wht?.amount ?? '0');
      if (compare(asked, gross) > 0) {
        throw new BadRequestException({ code: 'ALLOCATED_MORE_THAN_RECEIVED' });
      }
      // Tax is held from what is owed, never from an advance.
      if (wht && compare(asked, gross) !== 0) {
        throw new BadRequestException({ code: 'WITHHOLDING_NEEDS_FULL_ALLOCATION' });
      }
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
    if (!branch?.isActive || !inBranchScope(scope, input.branchId)) {
      throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
    // `held` is retention set aside by the server itself, on an account nobody picks.
    if (!cheque && !input.held) {
      const [account] = await receivingAccounts(tx, scope, input.accountId);
      if (!account?.isActive) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      // Money in another currency is not booked yet: refused here, not as an unbalanced entry.
      if (account.currency && account.currency !== tenant.baseCurrency) {
        throw new BadRequestException({ code: 'ACCOUNT_CURRENCY_UNSUPPORTED' });
      }
    }

    // Same lock a credit note takes. Sorted, so two receipts cannot deadlock.
    const ids = input.allocations.map((a) => a.invoiceId).sort();
    for (const id of ids) {
      await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const open = new Map(
      (await this.openInvoices(tx, scope, input.customerId, ids)).map((i) => [i.id, i]),
    );
    const invoices = input.allocations.map((a) => {
      const inv = open.get(a.invoiceId);
      if (!inv) throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      return inv;
    });
    // One receipt, one currency: foreign invoices are not mixed with base or other foreign ones.
    if (new Set(invoices.map((i) => i.currency)).size > 1) {
      throw new BadRequestException({ code: 'FX_MIXED_CURRENCIES' });
    }
    const settled = input.allocations.map((a, n): Settled => {
      const inv = invoices[n]!;
      if (inv.currency !== currency) {
        // Money in the company's currency cannot settle a debt in another one.
        if (!currency) {
          throw new ConflictException({ code: 'FX_RECEIPT_REQUIRED', invoiceId: inv.id });
        }
        throw new BadRequestException({ code: 'FX_MIXED_CURRENCIES' });
      }
      if (input.date < inv.date) {
        throw new BadRequestException({ code: 'RECEIPT_BEFORE_INVOICE' });
      }
      const due = currency ? inv.fxOpen! : inv.open;
      if (compare(currency ? a.fxAmount! : a.amount!, due) > 0) {
        throw new ConflictException({
          code: 'ALLOCATION_EXCEEDS_OPEN',
          invoiceId: a.invoiceId,
          open: due,
        });
      }
      if (!currency) return { invoiceId: a.invoiceId, amount: a.amount! };
      return {
        invoiceId: a.invoiceId,
        amount: settledBase(inv.open, a.fxAmount!, due, tenant.baseCurrency),
        fxAmount: a.fxAmount,
        fxRate: inv.fxRate!,
      };
    });

    if (wht) {
      const nets = await tx.salesInvoice.findMany({
        where: { id: { in: ids } },
        select: { id: true, netTotal: true, total: true },
      });
      refuseBaseBeyondNet(
        wht.base,
        settled.map((s) => {
          const n = nets.find((x) => x.id === s.invoiceId)!;
          return { settled: s.amount, net: n.netTotal.toFixed(), total: n.total.toFixed() };
        }),
        tenant.baseCurrency,
      );
    }

    const id = crypto.randomUUID();
    const ar = await controlAccount(tx, 'ar');
    const receivable = (amounts: Omit<LineInput, 'accountId'>): LineInput => ({
      accountId: ar,
      ...amounts,
      partyType: 'customer',
      partyId: input.customerId,
      description: 'Receipt',
    });
    const lines: LineInput[] = [
      { accountId: input.accountId, debit: input.amount, description: 'Receipt' },
    ];
    if (currency) {
      // Each debt leaves at its own invoice's rate; the gap to the cash is the FX result.
      for (const s of settled) {
        lines.push(
          receivable({
            credit: s.fxAmount!,
            currency,
            fxRate: s.fxRate!,
            baseAmount: s.amount,
          }),
        );
      }
      const diff = realizedFxLine(
        await realizedAccount(tx, ctx.tenantId),
        'receivable',
        input.amount,
        add('0', ...settled.map((s) => s.amount)),
      );
      if (diff) lines.push(diff);
    } else {
      lines.push(receivable({ credit: add(input.amount, wht?.amount ?? '0') }));
      if (wht) {
        lines.push({ accountId: wht.accountId, debit: wht.amount, description: 'Withholding' });
      }
    }
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: input.branchId,
      sourceType: 'sales.receipt',
      sourceId: id,
      memo: input.memo,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      input.branchId,
      branch.code,
      'RCV',
      input.date.getUTCFullYear(),
    );
    await tx.salesReceipt.create({
      data: {
        requestId: input.requestId,
        customerId: input.customerId,
        branchId: input.branchId,
        accountId: input.accountId,
        date: input.date,
        amount: input.amount,
        withheld: wht?.amount,
        withholdingBase: wht?.base,
        withholdingRateId: wht?.rateId,
        currency: input.currency,
        fxAmount: input.fxAmount,
        reference: input.reference,
        memo: input.memo,
        id,
        tenantId: ctx.tenantId,
        number,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (cheque) await keepCheque(tx, ctx.tenantId, { receiptId: id }, cheque);
    await tx.salesReceiptAllocation.createMany({
      data: settled.map(({ fxRate: _rate, ...a }) => ({
        ...a,
        tenantId: ctx.tenantId,
        receiptId: id,
      })),
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.receipt.post',
      entity: 'sales_receipt',
      entityId: id,
      after: {
        number,
        journalNumber: entry.number,
        amount: input.amount,
        ...(currency ? { currency, fxAmount: input.fxAmount } : {}),
      },
    });
    const unallocated = sub(
      add(input.amount, wht?.amount ?? '0'),
      add('0', ...settled.map((s) => s.amount)),
    );
    if (input.advanceTaxCodeId && !currency && compare(unallocated, '0') > 0) {
      await issueAdvance(tx, this.journal, ctx, id, input.advanceTaxCodeId);
    }
    return { id, number };
  }

  /** The advance invoice of money already received and not yet taxed. */
  async advanceInvoice(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    taxCodeId: string,
  ): Promise<{ id: string; number: string }> {
    await this.lockLive(tx, scope, id);
    return issueAdvance(tx, this.journal, ctx, id, taxCodeId);
  }

  /** The terms of a foreign receipt, before any invoice is looked at. */
  private async checkForeign(
    tx: TenantTx,
    tenantId: string,
    baseCurrency: string,
    input: ReceiptInput,
  ): Promise<void> {
    if (input.currency === baseCurrency) {
      throw new BadRequestException({ code: 'BASE_CURRENCY_HAS_NO_RATE' });
    }
    if (!isSupportedCurrency(input.currency!)) {
      throw new BadRequestException({ code: 'CURRENCY_UNSUPPORTED' });
    }
    // The user states foreign amounts only; the base value of each is worked out here.
    if (!input.fxAmount || input.allocations.some((a) => a.amount !== undefined || !a.fxAmount)) {
      throw new BadRequestException({ code: 'FX_AMOUNT_REQUIRED' });
    }
    if (
      compare(input.fxAmount, '0') <= 0 ||
      compare(input.fxAmount, roundToCurrency(input.fxAmount, input.currency!)) !== 0
    ) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    await realizedAccount(tx, tenantId);
  }

  /**
   * Posted invoices with something left to pay: total, less credit notes, less receipts. A
   * foreign invoice is open while any of its currency is, whatever base value is left on it.
   * A null customer takes `only`, the invoices of any customer.
   */
  async openInvoices(
    tx: TenantTx,
    scope: BranchScope,
    customerId: string | null,
    only: string[] | undefined = customerId ? undefined : [],
  ): Promise<OpenInvoice[]> {
    const invoices = await tx.salesInvoice.findMany({
      where: {
        ...(customerId ? { customerId } : {}),
        status: 'posted',
        ...(only ? { id: { in: only } } : {}),
        ...branchWhere(scope),
      },
      select: {
        id: true,
        number: true,
        date: true,
        dueDate: true,
        total: true,
        currency: true,
        fxRate: true,
        fxTotal: true,
      },
      orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
    });
    const ids = invoices.map((i) => i.id);
    const credited = await tx.salesCreditNote.findMany({
      where: { invoiceId: { in: ids }, status: 'posted' },
      select: { invoiceId: true, total: true, settledBase: true, fxTotal: true },
    });
    const paid = await tx.salesReceiptAllocation.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, receipt: { reversal: { is: null } } },
      _sum: { amount: true, fxAmount: true },
    });
    const off = new Map<string, { base: string; fx: string }>();
    for (const n of credited) {
      const was = off.get(n.invoiceId) ?? { base: '0', fx: '0' };
      off.set(n.invoiceId, {
        base: add(was.base, (n.settledBase ?? n.total).toFixed()),
        fx: add(was.fx, n.fxTotal?.toFixed() ?? '0'),
      });
    }
    const got = new Map(paid.map((p) => [p.invoiceId, p._sum]));
    return invoices
      .map(({ currency, fxRate, fxTotal, ...i }) => ({
        ...i,
        number: i.number!,
        total: i.total.toFixed(),
        open: sub(
          sub(i.total.toFixed(), off.get(i.id)?.base ?? '0'),
          got.get(i.id)?.amount?.toFixed() ?? '0',
        ),
        ...(currency
          ? {
              currency,
              fxRate: fxRate!.toFixed(),
              fxTotal: fxTotal!.toFixed(),
              fxOpen: sub(
                sub(fxTotal!.toFixed(), off.get(i.id)?.fx ?? '0'),
                got.get(i.id)?.fxAmount?.toFixed() ?? '0',
              ),
            }
          : {}),
      }))
      .filter((i) => compare(i.fxOpen ?? i.open, '0') > 0);
  }

  /** Set more of an earlier advance against invoices. The ledger does not change. */
  async allocate(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    id: string,
    allocations: { invoiceId: string; amount: string }[],
  ): Promise<void> {
    const r = await this.lockLive(tx, scope, id);
    // A foreign receipt is fully set against its invoices: its cash is not their base value.
    if (r.currency) throw new ConflictException({ code: 'FX_ALLOCATE_UNSUPPORTED' });
    const used = add('0', ...r.allocations.map((a) => a.amount.toFixed()));
    const left = sub(
      sub(add(r.amount.toFixed(), r.withheld.toFixed()), used),
      await refundedFrom(tx, { receiptId: id }),
    );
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
    const open = new Map(
      (await this.openInvoices(tx, scope, r.customerId, ids)).map((i) => [i.id, i]),
    );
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
    // One at a time, so that each invoice gets its own release of the taxed advance.
    for (const a of allocations) {
      await tx.salesReceiptAllocation.create({
        data: { ...a, tenantId: ctx.tenantId, receiptId: id },
        select: { id: true },
      });
      await settleAdvances(tx, this.journal, ctx, id, {
        date: open.get(a.invoiceId)!.date,
        reason: 'allocation',
        invoiceId: a.invoiceId,
      });
    }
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
    scope: BranchScope,
    id: string,
    input: { date: Date; reason: string },
    held = false,
  ): Promise<void> {
    const r = await this.lockLive(tx, scope, id);
    // Retention comes back by a release invoice, or with a credit note on the claim.
    if (!held && (await tx.projectClaim.count({ where: { retentionReceiptId: id } }))) {
      throw new ConflictException({ code: 'RECEIPT_IS_RETENTION' });
    }
    // The money behind a management fee left the owner's funds with it: a credit note undoes it.
    const invoiceIds = r.allocations.map((a) => a.invoiceId);
    if (await tx.reOwnerMove.count({ where: { kind: 'fee', invoiceId: { in: invoiceIds } } })) {
      throw new ConflictException({ code: 'RECEIPT_IS_OWNER_FEE' });
    }
    // Reversing reopens every invoice on the receipt, so all of them must be within reach.
    if (scope.kind === 'branches') {
      const beyond = await tx.salesInvoice.count({
        where: {
          id: { in: r.allocations.map((a) => a.invoiceId) },
          branchId: { notIn: [...scope.ids] },
        },
      });
      if (beyond) throw new ForbiddenException({ code: 'RECEIPT_HAS_OTHER_BRANCH' });
    }
    await refuseCleared(tx, { receiptId: id });
    // Money already given back cannot be taken back a second time.
    if (compare(await refundedFrom(tx, { receiptId: id }), '0') > 0) {
      throw new ConflictException({ code: 'RECEIPT_REFUNDED' });
    }
    if (input.date < r.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_RECEIPT' });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: r.branchId,
      sourceType: 'sales.receipt_reversal',
      sourceId: id,
      memo: input.reason,
      lines: await reversalLines(tx, ctx.tenantId, r.journalEntryId, 'Receipt reversal'),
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
    await settleAdvances(tx, this.journal, ctx, id, { date: input.date, reason: 'reversal' });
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
  private async lockLive(tx: TenantTx, scope: BranchScope, id: string) {
    const first = await tx.salesReceipt.findUnique({
      where: { id },
      select: { customerId: true, branchId: true },
    });
    if (!first || !inBranchScope(scope, first.branchId)) {
      throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    }
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${first.customerId}::uuid FOR UPDATE`;
    const r = await tx.salesReceipt.findUniqueOrThrow({
      where: { id },
      select: {
        customerId: true,
        branchId: true,
        accountId: true,
        date: true,
        amount: true,
        withheld: true,
        currency: true,
        journalEntryId: true,
        allocations: { select: { invoiceId: true, amount: true } },
        reversal: { select: { id: true } },
      },
    });
    if (r.reversal) throw new ConflictException({ code: 'RECEIPT_REVERSED' });
    return r;
  }
}
