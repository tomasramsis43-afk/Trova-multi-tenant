import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import {
  isSupportedCurrency,
  realizedAccount,
  realizedFxLine,
  settledBase,
} from '../accounting/fx.js';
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
import {
  branchWhere,
  COMPANY_SCOPE,
  inBranchScope,
  type BranchScope,
} from '../authz/branch-scope.js';
import { JournalService, type LineInput } from '../accounting/journal.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { receivingAccounts } from '../sales/receipt.service.js';
import { controlAccount, nextSalesNumber } from '../sales/posting.js';

export interface PaymentInput {
  /** Chosen by the caller: sending the same one again returns the first payment. */
  requestId: string;
  supplierId: string;
  branchId: string;
  /** Cash or bank account the money went into. */
  accountId: string;
  date: Date;
  /** Cash that left, in the base currency. */
  amount: string;
  /** Paying foreign invoices: their currency and how much of it was paid. */
  currency?: string;
  fxAmount?: string;
  reference?: string;
  memo?: string;
  /** Set: money by a post-dated cheque, which goes to the cheques account, not to `accountId`. */
  cheque?: ChequeInput;
  /** Tax held back: it settles the invoices beside the cash in `amount`. */
  withholding?: WithholdingInput;
  /** Retention set aside by the server itself: the account is not a money account, and nobody approves it. */
  held?: boolean;
  /** `amount` on a base payment, `fxAmount` on a foreign one. */
  allocations: { invoiceId: string; amount?: string; fxAmount?: string }[];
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
  /** Base value still owed: at the invoice's rate on a foreign invoice. */
  open: string;
  /** The last four are set on a foreign invoice only. */
  currency: string | null;
  fxRate: string | null;
  fxTotal: string | null;
  fxOpen: string | null;
}

/** An allocation as booked: the base value of the debt, and on a foreign invoice its terms. */
const largest = (a: string, b: string): string => (compare(a, b) >= 0 ? a : b);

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
    currency?: string | null;
    fxAmount?: string | null;
    withholding?: WithholdingInput;
  },
  input: PaymentInput,
): boolean {
  return (
    compare(kept.amount, input.amount) === 0 &&
    (kept.currency ?? null) === (input.currency ?? null) &&
    (kept.fxAmount && input.fxAmount
      ? compare(kept.fxAmount, input.fxAmount) === 0
      : !kept.fxAmount && !input.fxAmount) &&
    sameWithholding(kept.withholding, input.withholding)
  );
}

type Wht = Awaited<ReturnType<typeof withholdingOf>>;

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
      // What the requester may reach was checked when they asked.
      const checked = await this.check(tx, ctx, COMPANY_SCOPE, input);
      const paid = await this.book(tx, ctx, input, checked, held.id);
      await tx.supplierPaymentRequest.update({
        where: { id: held.id },
        data: { status: 'posted', paymentId: paid.id },
        select: { id: true },
      });
    });
  }

  /** Posted at once, or held for approval when a company policy covers it. */
  async create(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    input: PaymentInput,
  ): Promise<PaymentResult> {
    // Payments and credit limit checks for one supplier queue up on the supplier row.
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${input.supplierId}::uuid FOR UPDATE`;
    const earlier = await tx.supplierPayment.findFirst({
      where: { requestId: input.requestId },
      select: {
        id: true,
        number: true,
        supplierId: true,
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
      // A payment of a branch outside the scope is not handed back.
      if (
        earlier.supplierId !== input.supplierId ||
        !sameMoney(kept, input) ||
        !inBranchScope(scope, earlier.branchId)
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id, number: earlier.number };
    }
    const waiting = await tx.supplierPaymentRequest.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, supplierId: true, amount: true, status: true, payload: true },
    });
    if (waiting) {
      const { currency, fxAmount, branchId, withholding } = waiting.payload as unknown as Held;
      if (
        waiting.supplierId !== input.supplierId ||
        !sameMoney({ amount: waiting.amount.toFixed(), currency, fxAmount, withholding }, input) ||
        waiting.status === 'posted' ||
        !inBranchScope(scope, branchId)
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      if (waiting.status !== 'pending') {
        throw new ConflictException({ code: 'PAYMENT_REQUEST_CLOSED' });
      }
      return { id: waiting.id, number: null, status: 'pending_approval' };
    }

    if (input.cheque) {
      if (input.currency) throw new BadRequestException({ code: 'FX_CHEQUE_UNSUPPORTED' });
      input = { ...input, accountId: await chequeAccount(tx, ctx.tenantId, 'out') };
    }
    const checked = await this.check(tx, ctx, scope, input);
    // Refused now, not to the last approver: a closed period or a chart with no payables.
    await this.journal.checkOpenDate(tx, input.date);
    await controlAccount(tx, 'ap');
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const id = crypto.randomUUID();
    if (input.held) return this.book(tx, ctx, input, checked);
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: PAYMENT_DOC,
      docId: id,
      // In another currency the cash typed says nothing of the debt it closes: the larger one.
      facts: {
        amount: input.currency
          ? largest(input.amount, add('0', ...checked.settled.map((s) => s.amount)))
          : add(input.amount, checked.wht?.amount ?? '0'),
        currency: baseCurrency,
        branchId: input.branchId,
      },
      requestedBy: ctx.userId,
    });
    if (res.status === 'approved') return this.book(tx, ctx, input, checked);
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

  /**
   * Everything that must hold before money is booked. Returns the branch's code and each
   * allocation's base value, worked out under the invoice locks.
   */
  private async check(
    tx: TenantTx,
    ctx: StockCtx,
    scope: BranchScope,
    input: PaymentInput,
  ): Promise<{ branchCode: string; settled: Settled[]; wht: Wht | null }> {
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${input.supplierId}::uuid FOR UPDATE`;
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
    const { currency } = input;
    if (currency) {
      await this.checkForeign(tx, ctx.tenantId, tenant.baseCurrency, input);
      input.allocations.forEach((a) => exact(a.fxAmount, currency));
      const asked = add('0', ...input.allocations.map((a) => a.fxAmount!));
      const over = compare(asked, input.fxAmount!);
      if (over > 0) throw new BadRequestException({ code: 'ALLOCATED_MORE_THAN_PAID' });
      // Money beyond the invoices would be a foreign advance, which is not built.
      if (over < 0) throw new BadRequestException({ code: 'FX_ADVANCE_UNSUPPORTED' });
    } else {
      if (input.fxAmount || input.allocations.some((a) => a.fxAmount)) {
        throw new BadRequestException({ code: 'FX_CURRENCY_REQUIRED' });
      }
      input.allocations.forEach((a) => exact(a.amount));
    }
    let wht: Wht | null = null;
    if (input.withholding) {
      // A cheque or another currency would need their own treatment: refused until built.
      if (currency || input.cheque) {
        throw new BadRequestException({ code: 'WITHHOLDING_UNSUPPORTED' });
      }
      wht = await withholdingOf(
        tx,
        ctx.tenantId,
        'payable',
        input.withholding,
        tenant.baseCurrency,
      );
    }
    if (!currency) {
      const asked = add('0', ...input.allocations.map((a) => a.amount!));
      const gross = add(input.amount, wht?.amount ?? '0');
      if (compare(asked, gross) > 0) {
        throw new BadRequestException({ code: 'ALLOCATED_MORE_THAN_PAID' });
      }
      // Tax is held from what is owed, never from an advance.
      if (wht && compare(asked, gross) !== 0) {
        throw new BadRequestException({ code: 'WITHHOLDING_NEEDS_FULL_ALLOCATION' });
      }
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
    if (!branch?.isActive || !inBranchScope(scope, input.branchId)) {
      throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
    // Money leaves by the same rule as it arrives (receipt.service.ts).
    if (!input.cheque && !input.held) {
      const [account] = await receivingAccounts(tx, scope, input.accountId);
      if (!account?.isActive) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      // Money in another currency is not booked yet: refused here, not as an unbalanced entry.
      if (account.currency && account.currency !== tenant.baseCurrency) {
        throw new BadRequestException({ code: 'ACCOUNT_CURRENCY_UNSUPPORTED' });
      }
    }

    // Same lock a purchase return takes. Sorted, so two payments cannot deadlock.
    const ids = input.allocations.map((a) => a.invoiceId).sort();
    for (const id of ids) {
      await tx.$executeRaw`SELECT 1 FROM purchase_invoices WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const open = new Map(
      (await this.openInvoices(tx, scope, input.supplierId, ids)).map((i) => [i.id, i]),
    );
    const invoices = input.allocations.map((a) => {
      const inv = open.get(a.invoiceId);
      if (!inv) throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      return inv;
    });
    // One payment, one currency: foreign invoices are not mixed with base or other foreign ones.
    if (new Set(invoices.map((i) => i.currency)).size > 1) {
      throw new BadRequestException({ code: 'FX_MIXED_CURRENCIES' });
    }
    const settled = input.allocations.map((a, n): Settled => {
      const inv = invoices[n]!;
      if (inv.currency !== (currency ?? null)) {
        if (!currency) {
          throw new ConflictException({ code: 'FX_PAYMENT_REQUIRED', invoiceId: inv.id });
        }
        throw new BadRequestException({ code: 'FX_MIXED_CURRENCIES' });
      }
      if (input.date < inv.date) {
        throw new BadRequestException({ code: 'PAYMENT_BEFORE_INVOICE' });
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
      const nets = await tx.purchaseInvoice.findMany({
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

    return { branchCode: branch.code, settled, wht };
  }

  /** The terms of a foreign payment, before any invoice is looked at. */
  private async checkForeign(
    tx: TenantTx,
    tenantId: string,
    baseCurrency: string,
    input: PaymentInput,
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

  private async book(
    tx: TenantTx,
    ctx: StockCtx,
    input: PaymentInput,
    checked: { branchCode: string; settled: Settled[]; wht: Wht | null },
    heldId?: string,
  ): Promise<{ id: string; number: string }> {
    const id = crypto.randomUUID();
    const ap = await controlAccount(tx, 'ap');
    const payable = (amounts: Omit<LineInput, 'accountId'>): LineInput => ({
      accountId: ap,
      ...amounts,
      partyType: 'supplier',
      partyId: input.supplierId,
      description: 'Payment',
    });
    const lines: LineInput[] = [
      { accountId: input.accountId, credit: input.amount, description: 'Payment' },
    ];
    if (input.currency) {
      // Each debt leaves at its own invoice's rate; the gap to the cash is the FX result.
      for (const s of checked.settled) {
        lines.push(
          payable({
            debit: s.fxAmount!,
            currency: input.currency,
            fxRate: s.fxRate!,
            baseAmount: s.amount,
          }),
        );
      }
      const diff = realizedFxLine(
        await realizedAccount(tx, ctx.tenantId),
        'payable',
        input.amount,
        add('0', ...checked.settled.map((s) => s.amount)),
      );
      if (diff) lines.push(diff);
    } else {
      const { wht } = checked;
      lines.push(payable({ debit: add(input.amount, wht?.amount ?? '0') }));
      if (wht) {
        lines.push({ accountId: wht.accountId, credit: wht.amount, description: 'Withholding' });
      }
    }
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: input.branchId,
      sourceType: 'purchases.payment',
      sourceId: id,
      memo: input.memo,
      lines,
    });
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      input.branchId,
      checked.branchCode,
      'PAY',
      input.date.getUTCFullYear(),
    );
    await tx.supplierPayment.create({
      data: {
        requestId: input.requestId,
        supplierId: input.supplierId,
        branchId: input.branchId,
        accountId: input.accountId,
        date: input.date,
        amount: input.amount,
        withheld: checked.wht?.amount,
        withholdingBase: checked.wht?.base,
        withholdingRateId: checked.wht?.rateId,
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
    if (input.cheque) await keepCheque(tx, ctx.tenantId, { paymentId: id }, input.cheque);
    await tx.supplierPaymentAllocation.createMany({
      data: checked.settled.map(({ fxRate: _rate, ...a }) => ({
        ...a,
        tenantId: ctx.tenantId,
        paymentId: id,
      })),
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
        ...(input.currency ? { currency: input.currency, fxAmount: input.fxAmount } : {}),
        ...(heldId ? { heldRequestId: heldId } : {}),
      },
    });
    return { id, number };
  }

  /**
   * Posted invoices with something left to pay: total, less returns, less payments. A foreign
   * invoice is open while any of its currency is, whatever base value is left on it.
   */
  async openInvoices(
    tx: TenantTx,
    scope: BranchScope,
    supplierId: string,
    only?: string[],
  ): Promise<OpenInvoice[]> {
    const invoices = await tx.purchaseInvoice.findMany({
      where: {
        supplierId,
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
    const returned = await tx.purchaseReturn.findMany({
      where: { invoiceId: { in: ids }, status: 'posted' },
      select: { invoiceId: true, total: true, settledBase: true, fxTotal: true },
    });
    const paid = await tx.supplierPaymentAllocation.groupBy({
      by: ['invoiceId'],
      where: { invoiceId: { in: ids }, payment: { reversal: { is: null } } },
      _sum: { amount: true, fxAmount: true },
    });
    const off = new Map<string, { base: string; fx: string }>();
    for (const r of returned) {
      const was = off.get(r.invoiceId) ?? { base: '0', fx: '0' };
      off.set(r.invoiceId, {
        base: add(was.base, (r.settledBase ?? r.total).toFixed()),
        fx: add(was.fx, r.fxTotal?.toFixed() ?? '0'),
      });
    }
    const got = new Map(paid.map((p) => [p.invoiceId, p._sum]));
    return invoices
      .map((i) => ({
        ...i,
        number: i.number!,
        total: i.total.toFixed(),
        open: sub(
          sub(i.total.toFixed(), off.get(i.id)?.base ?? '0'),
          got.get(i.id)?.amount?.toFixed() ?? '0',
        ),
        fxRate: i.fxRate?.toFixed() ?? null,
        fxTotal: i.fxTotal?.toFixed() ?? null,
        fxOpen: i.fxTotal
          ? sub(
              sub(i.fxTotal.toFixed(), off.get(i.id)?.fx ?? '0'),
              got.get(i.id)?.fxAmount?.toFixed() ?? '0',
            )
          : null,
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
    // A foreign payment is fully set against its invoices: its cash is not their base value.
    if (r.currency) throw new ConflictException({ code: 'FX_ALLOCATE_UNSUPPORTED' });
    const used = add('0', ...r.allocations.map((a) => a.amount.toFixed()));
    const left = sub(
      sub(add(r.amount.toFixed(), r.withheld.toFixed()), used),
      await refundedFrom(tx, { paymentId: id }),
    );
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
    const open = new Map(
      (await this.openInvoices(tx, scope, r.supplierId, ids)).map((i) => [i.id, i]),
    );
    for (const a of allocations) {
      const inv = open.get(a.invoiceId);
      if (!inv) {
        throw new ConflictException({ code: 'INVOICE_NOT_OPEN', invoiceId: a.invoiceId });
      }
      if (inv.currency) {
        throw new ConflictException({ code: 'FX_PAYMENT_REQUIRED', invoiceId: inv.id });
      }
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
    scope: BranchScope,
    id: string,
    input: { date: Date; reason: string },
    /** Set by the server only, to take a retention back with its claim. */
    held = false,
  ): Promise<void> {
    const r = await this.lockLive(tx, scope, id);
    if (!held && (await tx.projectSubClaim.count({ where: { retentionPaymentId: id } }))) {
      throw new ConflictException({ code: 'PAYMENT_IS_RETENTION' });
    }
    // Reversing reopens every invoice on the payment, so all of them must be within reach.
    if (scope.kind === 'branches') {
      const beyond = await tx.purchaseInvoice.count({
        where: {
          id: { in: r.allocations.map((a) => a.invoiceId) },
          branchId: { notIn: [...scope.ids] },
        },
      });
      if (beyond) throw new ForbiddenException({ code: 'PAYMENT_HAS_OTHER_BRANCH' });
    }
    await refuseCleared(tx, { paymentId: id });
    // Money already given back cannot be taken back a second time.
    if (compare(await refundedFrom(tx, { paymentId: id }), '0') > 0) {
      throw new ConflictException({ code: 'PAYMENT_REFUNDED' });
    }
    if (input.date < r.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_PAYMENT' });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: input.date,
      branchId: r.branchId,
      sourceType: 'purchases.payment_reversal',
      sourceId: id,
      memo: input.reason,
      lines: await reversalLines(tx, ctx.tenantId, r.journalEntryId, 'Payment reversal'),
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
  private async lockLive(tx: TenantTx, scope: BranchScope, id: string) {
    const first = await tx.supplierPayment.findUnique({
      where: { id },
      select: { supplierId: true, branchId: true },
    });
    if (!first || !inBranchScope(scope, first.branchId)) {
      throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
    }
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = ${first.supplierId}::uuid FOR UPDATE`;
    const r = await tx.supplierPayment.findUniqueOrThrow({
      where: { id },
      select: {
        supplierId: true,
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
    if (r.reversal) throw new ConflictException({ code: 'PAYMENT_REVERSED' });
    return r;
  }
}
