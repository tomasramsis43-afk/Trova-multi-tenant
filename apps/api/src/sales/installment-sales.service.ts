import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, allocate, compare, currencyDecimals, sub } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { writeAudit } from '../common/audit.js';
import { MAX_INSTALLMENTS, monthsAfter } from '../real-estate/schedule.js';
import type { StockCtx } from '../inventory/stock.service.js';
import { planStates, type PlanState } from './installment-plans.js';
import { ReceiptService, receivingAccounts } from './receipt.service.js';
import { SalesInvoiceService } from './sales-invoice.service.js';

export interface PlanInput {
  /** The plan takes it, so sending the request again finds it. */
  requestId: string;
  /** A draft sales invoice: it is posted with the plan. */
  invoiceId: string;
  downPayment: string;
  /** Where the down payment went. Required when there is one. */
  accountId?: string;
  count: number;
  frequencyMonths: number;
  firstDue?: string;
  guarantorName?: string | null;
  guarantorPhone?: string | null;
  guarantorIdNo?: string | null;
  notes?: string | null;
}

export interface CollectInput {
  requestId: string;
  accountId: string;
  amount: string;
  date?: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const desk = (branchId: string): BranchScope => ({ kind: 'branches', ids: new Set([branchId]) });

/** Whether the money is the currency's own: the ledger keeps no more decimals than that. */
const exact = (amount: string, decimals: number) =>
  !amount.includes('.') || amount.split('.')[1]!.replace(/0+$/, '').length <= decimals;

/**
 * A shop's sale by instalments: one invoice for the whole price on the day, what is paid on the
 * day, and the rest due on the plan's dates. Money goes to the earliest instalment first.
 */
@Injectable()
export class InstallmentSalesService {
  constructor(
    private readonly invoices: SalesInvoiceService,
    private readonly receipts: ReceiptService,
  ) {}

  /** `post` is where the caller may post invoices; `receive`, where they may take money. */
  async create(
    tx: TenantTx,
    ctx: StockCtx,
    post: BranchScope,
    receive: BranchScope | null,
    input: PlanInput,
  ) {
    const earlier = await tx.salesInstallmentPlan.findUnique({ where: { id: input.requestId } });
    if (earlier) {
      if (earlier.invoiceId !== input.invoiceId || !inBranchScope(post, earlier.branchId)) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    await tx.$executeRaw`SELECT 1 FROM sales_invoices WHERE id = ${input.invoiceId}::uuid FOR UPDATE`;
    const doc = await tx.salesInvoice.findUnique({
      where: { id: input.invoiceId },
      select: {
        status: true,
        branchId: true,
        customerId: true,
        date: true,
        total: true,
        currency: true,
        correctsInvoiceId: true,
      },
    });
    if (!doc || !inBranchScope(post, doc.branchId)) {
      throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    }
    if (doc.status !== 'draft') throw new ConflictException({ code: 'WRONG_STATUS' });
    if (doc.currency || doc.correctsInvoiceId) {
      throw new ConflictException({ code: 'PLAN_NOT_SUPPORTED' });
    }
    const today = toDate(await companyDay(tx, ctx.tenantId));
    // A later date would refuse the down payment taken today.
    if (doc.date > today) throw new BadRequestException({ code: 'SALE_IN_FUTURE' });

    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    const decimals = currencyDecimals(baseCurrency);
    const price = doc.total.toFixed();
    const down = input.downPayment;
    if (!exact(down, decimals) || compare(down, price) >= 0) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    if (input.count < 1 || input.count > MAX_INSTALLMENTS) {
      throw new BadRequestException({ code: 'LEASE_PERIODS_INVALID' });
    }
    const first = input.firstDue
      ? toDate(input.firstDue)
      : monthsAfter(doc.date, input.frequencyMonths);
    if (first < doc.date) throw new BadRequestException({ code: 'DUE_BEFORE_SALE' });
    const parts = allocate(sub(price, down), Array<string>(input.count).fill('1'), decimals);
    if (parts.some((p) => compare(p, '0') <= 0)) {
      throw new BadRequestException({ code: 'AMOUNT_INVALID' });
    }
    const plan = [
      ...(compare(down, '0') > 0 ? [{ dueDate: doc.date, amount: down }] : []),
      ...parts.map((amount, n) => ({
        dueDate: monthsAfter(first, n * input.frequencyMonths),
        amount,
      })),
    ];

    // Not late as a whole until the last instalment is: each one is chased on its own.
    await tx.salesInvoice.update({
      where: { id: input.invoiceId },
      data: { dueDate: plan.at(-1)!.dueDate },
      select: { id: true },
    });
    // The down payment is taken now, so it never counts against the credit limit.
    const posted = await this.invoices.postOrSubmit(
      tx,
      ctx,
      post,
      input.invoiceId,
      compare(down, '0') > 0 ? down : undefined,
    );
    if (posted.status !== 'posted') throw new ConflictException({ code: 'INVOICE_NEEDS_APPROVAL' });

    await tx.salesInstallmentPlan.create({
      data: {
        id: input.requestId,
        tenantId: ctx.tenantId,
        branchId: doc.branchId,
        customerId: doc.customerId,
        invoiceId: input.invoiceId,
        date: doc.date,
        price,
        downPayment: down,
        guarantorName: input.guarantorName ?? null,
        guarantorPhone: input.guarantorPhone ?? null,
        guarantorIdNo: input.guarantorIdNo ?? null,
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.installment.createMany({
      data: plan.map((p, n) => ({
        tenantId: ctx.tenantId,
        branchId: doc.branchId,
        source: 'invoice',
        sourceId: input.requestId,
        customerId: doc.customerId,
        seq: n + 1,
        dueDate: p.dueDate,
        amount: p.amount,
        invoiceId: input.invoiceId,
      })),
    });
    if (compare(down, '0') > 0) {
      if (!receive || !inBranchScope(receive, doc.branchId)) {
        throw new ConflictException({ code: 'CANNOT_RECEIVE' });
      }
      if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      await this.receive(tx, ctx, {
        requestId: input.requestId,
        customerId: doc.customerId,
        branchId: doc.branchId,
        invoiceId: input.invoiceId,
        accountId: input.accountId,
        amount: down,
        date: doc.date,
      });
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'sales.installment_plan.create',
      entity: 'sales_installment_plan',
      entityId: input.requestId,
      after: { invoiceId: input.invoiceId, down, count: input.count },
    });
    return { id: input.requestId };
  }

  private async receive(
    tx: TenantTx,
    ctx: StockCtx,
    r: {
      requestId: string;
      customerId: string;
      branchId: string;
      invoiceId: string;
      accountId: string;
      amount: string;
      date: Date;
    },
  ) {
    const accounts = await receivingAccounts(tx, desk(r.branchId), r.accountId);
    if (!accounts.some((a) => a.isActive)) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    return this.receipts.create(tx, ctx, desk(r.branchId), {
      requestId: r.requestId,
      customerId: r.customerId,
      branchId: r.branchId,
      accountId: r.accountId,
      date: r.date,
      amount: r.amount,
      allocations: [{ invoiceId: r.invoiceId, amount: r.amount }],
    });
  }

  private async summaries(
    tx: TenantTx,
    plans: Awaited<ReturnType<TenantTx['salesInstallmentPlan']['findMany']>>,
  ) {
    if (!plans.length) return [];
    const states = await planStates(tx, 'invoice', plans);
    const customers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: plans.map((p) => p.customerId) } },
          select: { id: true, nameAr: true, phone: true },
        })
      ).map((c) => [c.id, c]),
    );
    const numbers = new Map(
      (
        await tx.salesInvoice.findMany({
          where: { id: { in: plans.map((p) => p.invoiceId) } },
          select: { id: true, number: true },
        })
      ).map((i) => [i.id, i.number]),
    );
    const today = await companyDay(tx, plans[0]!.tenantId);
    return plans.map((p) => {
      const state: PlanState = states.get(p.id)!;
      const open = state.cancelled ? [] : state.rows.filter((r) => compare(r.paid, r.amount) < 0);
      const next = open[0];
      return {
        id: p.id,
        branchId: p.branchId,
        invoiceId: p.invoiceId,
        number: numbers.get(p.invoiceId) ?? '',
        customerId: p.customerId,
        customer: customers.get(p.customerId)?.nameAr ?? '',
        phone: customers.get(p.customerId)?.phone ?? null,
        date: iso(p.date),
        price: p.price.toFixed(),
        downPayment: p.downPayment.toFixed(),
        paid: state.received,
        credited: state.credited,
        cancelled: state.cancelled,
        open: add('0', ...open.map((r) => sub(r.amount, r.paid))),
        overdue: add(
          '0',
          ...open.filter((r) => r.dueDate < today).map((r) => sub(r.amount, r.paid)),
        ),
        nextDue: next?.dueDate ?? null,
        nextAmount: next ? sub(next.amount, next.paid) : null,
        guarantorName: p.guarantorName,
        guarantorPhone: p.guarantorPhone,
        guarantorIdNo: p.guarantorIdNo,
        notes: p.notes,
        installments: state.rows,
      };
    });
  }

  async list(tx: TenantTx, scope: BranchScope) {
    const plans = await tx.salesInstallmentPlan.findMany({
      where: branchWhere(scope),
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    return this.summaries(tx, plans);
  }

  async get(tx: TenantTx, scope: BranchScope, id: string) {
    const p = await tx.salesInstallmentPlan.findUnique({ where: { id } });
    if (!p || !inBranchScope(scope, p.branchId)) {
      throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
    }
    return (await this.summaries(tx, [p]))[0]!;
  }

  /** Instalments still owed and due by `days` from today, the oldest first. */
  async due(tx: TenantTx, ctx: StockCtx, scope: BranchScope, days: number) {
    const today = await companyDay(tx, ctx.tenantId);
    const horizon = iso(new Date(toDate(today).getTime() + days * 86_400_000));
    const ids = await tx.installment.findMany({
      where: { source: 'invoice', dueDate: { lte: toDate(horizon) }, ...branchWhere(scope) },
      select: { sourceId: true },
      distinct: ['sourceId'],
    });
    const plans = await tx.salesInstallmentPlan.findMany({
      where: { id: { in: ids.map((i) => i.sourceId) } },
    });
    return (await this.summaries(tx, plans))
      .flatMap((p) =>
        p.cancelled
          ? []
          : p.installments
              .filter((r) => r.dueDate <= horizon && compare(r.paid, r.amount) < 0)
              .map((r) => ({
                id: r.id,
                planId: p.id,
                number: p.number,
                customer: p.customer,
                phone: p.phone,
                seq: r.seq,
                dueDate: r.dueDate,
                open: sub(r.amount, r.paid),
                overdue: r.dueDate < today,
              })),
      )
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  }

  /** Money on a plan, to its oldest unpaid instalments: a receipt on the invoice. */
  async collect(tx: TenantTx, ctx: StockCtx, scope: BranchScope, id: string, input: CollectInput) {
    await tx.$executeRaw`SELECT 1 FROM sales_installment_plans WHERE id = ${id}::uuid FOR UPDATE`;
    const plan = await this.get(tx, scope, id);
    const earlier = await tx.salesReceipt.findFirst({
      where: { requestId: input.requestId },
      select: { id: true, amount: true, allocations: { select: { invoiceId: true } } },
    });
    if (earlier) {
      if (
        compare(earlier.amount.toFixed(), input.amount) !== 0 ||
        !earlier.allocations.some((a) => a.invoiceId === plan.invoiceId)
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
      return { id: earlier.id };
    }
    if (plan.cancelled) throw new ConflictException({ code: 'INSTALLMENT_CANCELLED' });
    const { baseCurrency } = await tx.tenant.findFirstOrThrow({ select: { baseCurrency: true } });
    if (
      !exact(input.amount, currencyDecimals(baseCurrency)) ||
      compare(input.amount, '0') <= 0 ||
      compare(input.amount, plan.open) > 0
    ) {
      throw new ConflictException({ code: 'AMOUNT_ABOVE_DUE', open: plan.open });
    }
    const receipt = await this.receive(tx, ctx, {
      requestId: input.requestId,
      customerId: plan.customerId,
      branchId: plan.branchId,
      invoiceId: plan.invoiceId,
      accountId: input.accountId,
      amount: input.amount,
      date: toDate(input.date ?? (await companyDay(tx, ctx.tenantId))),
    });
    return { id: receipt.id };
  }
}
