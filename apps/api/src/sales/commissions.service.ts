import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';
import { JournalService } from '../accounting/journal.service.js';
import { writeAudit } from '../common/audit.js';

type Ctx = { tenantId: string; userId: string };

export interface Figures {
  /** Before tax: invoices and debit notes of the month, less its credit notes. */
  sales: string;
  /** Money that came in against their invoices, less receipts reversed in the month. */
  collected: string;
  /** What entered an already approved month after its approval, paid with this one. */
  earlierSales?: string;
  earlierCollected?: string;
  /** The same, by the month it belongs to, so it is not paid twice. */
  carried?: Record<string, { sales: string; collected: string }>;
  salesPart: string;
  collectPart: string;
  /** The extra on sales above the target. */
  overPart: string;
  amount: string;
}

export interface Plan {
  salesPercent: string;
  collectPercent: string;
  target: string | null;
  overPercent: string;
}

/** What one plan pays on a month's figures. */
export function commission(
  plan: Plan,
  sales: string,
  collected: string,
  currency: string,
  earlier: { sales: string; collected: string } = { sales: '0', collected: '0' },
): Figures {
  // A month with more returns than sales pays nothing on them; it is not taken back.
  const positive = (v: string) => (compare(v, '0') > 0 ? v : '0');
  const share = (base: string, percent: string) =>
    roundToCurrency(mul(positive(base), div(percent, '100', 6)), currency);
  const salesPart = share(add(sales, earlier.sales), plan.salesPercent);
  const collectPart = share(add(collected, earlier.collected), plan.collectPercent);
  const overPart = plan.target ? share(sub(sales, plan.target), plan.overPercent) : '0';
  return {
    sales,
    collected,
    earlierSales: earlier.sales,
    earlierCollected: earlier.collected,
    salesPart,
    collectPart,
    overPart,
    amount: add(salesPart, collectPart, overPart),
  };
}

/** Where a commission may be booked: by hand accounts of the right kind, in company money. */
export async function commissionAccounts(tx: TenantTx, currency: string) {
  const rows = await tx.account.findMany({
    where: {
      isActive: true,
      isPostable: true,
      controlKind: null,
      type: { in: ['expense', 'liability'] },
      OR: [{ currency: null }, { currency }],
    },
    select: { id: true, code: true, nameAr: true, type: true },
    orderBy: { code: 'asc' },
  });
  const of = (type: string) =>
    rows.filter((a) => a.type === type).map((a) => ({ id: a.id, code: a.code, name: a.nameAr }));
  return { expense: of('expense'), payable: of('liability') };
}

/** `YYYY-MM` to its first day and the first day after it. */
function span(month: string): { from: Date; to: Date } {
  const from = new Date(`${month}-01T00:00:00Z`);
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1);
  return { from, to };
}

@Injectable()
export class CommissionsService {
  constructor(private readonly journal: JournalService) {}

  /** Sales and collections of the month, by salesperson. */
  private async totals(tx: TenantTx, month: string) {
    const { from, to } = span(month);
    const date = { gte: from, lt: to };
    const sales = new Map<string, string>();
    const collected = new Map<string, string>();
    const put = (map: Map<string, string>, id: string, value: string) =>
      map.set(id, add(map.get(id) ?? '0', value));

    for (const i of await tx.salesInvoice.findMany({
      // A release of retention was already counted with the claim that held it.
      where: { date, status: 'posted', salespersonId: { not: null }, retentionAccountId: null },
      select: { salespersonId: true, netTotal: true },
    })) {
      put(sales, i.salespersonId!, i.netTotal.toFixed());
    }

    const notes = await tx.salesCreditNote.findMany({
      where: { date, status: 'posted' },
      select: { invoiceId: true, netTotal: true },
    });
    const allocation = { select: { invoiceId: true, amount: true } };
    // A receipt of held retention brings in no money.
    const held = (
      await tx.projectClaim.findMany({
        where: { retentionReceiptId: { not: null } },
        select: { retentionReceiptId: true },
      })
    ).map((c) => c.retentionReceiptId!);
    const received = await tx.salesReceipt.findMany({
      where: { date, id: { notIn: held } },
      select: { allocations: allocation },
    });
    const reversed = await tx.salesReceiptReversal.findMany({
      where: { date, receiptId: { notIn: held } },
      select: { receipt: { select: { allocations: allocation } } },
    });
    const money = [
      ...received.flatMap((r) => r.allocations.map((a) => [a.invoiceId, a.amount.toFixed()])),
      ...reversed.flatMap((r) =>
        r.receipt.allocations.map((a) => [a.invoiceId, sub('0', a.amount.toFixed())]),
      ),
    ] as [string, string][];
    const who = new Map(
      (
        await tx.salesInvoice.findMany({
          where: {
            id: { in: [...notes.map((n) => n.invoiceId), ...money.map(([id]) => id)] },
            salespersonId: { not: null },
          },
          select: { id: true, salespersonId: true },
        })
      ).map((i) => [i.id, i.salespersonId!]),
    );
    for (const n of notes) {
      const person = who.get(n.invoiceId);
      if (person) put(sales, person, sub('0', n.netTotal.toFixed()));
    }
    for (const [invoiceId, amount] of money) {
      const person = who.get(invoiceId);
      if (person) put(collected, person, amount);
    }
    return { sales, collected };
  }

  /**
   * For each person, what the approved months before `month` hold now beyond what was paid on
   * them: a backdated document, or an advance applied to an invoice later.
   */
  private async carried(tx: TenantTx, month: string) {
    const runs = await tx.salesCommissionRun.findMany({
      where: { month: { lt: span(month).from } },
      orderBy: { month: 'desc' },
      take: 2000,
    });
    const seen = new Map<string, { sales: string; collected: string }>();
    for (const run of runs) {
      const figures = run.figures as unknown as Figures;
      const own = run.month.toISOString().slice(0, 7);
      for (const [m, v] of [[own, figures] as const, ...Object.entries(figures.carried ?? {})]) {
        const key = `${run.salespersonId}|${m}`;
        const before = seen.get(key) ?? { sales: '0', collected: '0' };
        seen.set(key, {
          sales: add(before.sales, v.sales),
          collected: add(before.collected, v.collected),
        });
      }
    }
    // A year back is as far as a late document is looked for.
    const months = [...new Set(runs.map((r) => r.month.toISOString().slice(0, 7)))]
      .sort()
      .slice(-12);
    const result = new Map<string, NonNullable<Figures['carried']>>();
    for (const m of months) {
      const now = await this.totals(tx, m);
      for (const [key, paid] of seen) {
        const [person, of] = key.split('|') as [string, string];
        if (of !== m) continue;
        const sales = sub(now.sales.get(person) ?? '0', paid.sales);
        const collected = sub(now.collected.get(person) ?? '0', paid.collected);
        if (compare(sales, '0') === 0 && compare(collected, '0') === 0) continue;
        result.set(person, { ...result.get(person), [m]: { sales, collected } });
      }
    }
    return result;
  }

  async report(tx: TenantTx, tenantId: string, month: string) {
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const people = await tx.salesperson.findMany({
      include: { commissionPlan: true },
      orderBy: { name: 'asc' },
    });
    const runs = new Map(
      (await tx.salesCommissionRun.findMany({ where: { month: span(month).from } })).map((r) => [
        r.salespersonId,
        r,
      ]),
    );
    const totals = await this.totals(tx, month);
    const carried = await this.carried(tx, month);
    return people
      .filter(
        (p) =>
          p.isActive ||
          runs.has(p.id) ||
          totals.sales.has(p.id) ||
          totals.collected.has(p.id) ||
          carried.has(p.id),
      )
      .map((p) => {
        const plan = p.commissionPlan && {
          salesPercent: p.commissionPlan.salesPercent.toFixed(),
          collectPercent: p.commissionPlan.collectPercent.toFixed(),
          target: p.commissionPlan.target?.toFixed() ?? null,
          overPercent: p.commissionPlan.overPercent.toFixed(),
        };
        const run = runs.get(p.id);
        const late = carried.get(p.id) ?? {};
        const lateOf = (pick: 'sales' | 'collected') =>
          add('0', ...Object.values(late).map((v) => v[pick]));
        return {
          id: p.id,
          name: p.name,
          plan,
          approved: Boolean(run),
          // An approved month shows what was approved, whatever was entered since.
          figures: run
            ? (run.figures as unknown as Figures)
            : {
                ...commission(
                  plan ?? {
                    salesPercent: '0',
                    collectPercent: '0',
                    target: null,
                    overPercent: '0',
                  },
                  totals.sales.get(p.id) ?? '0',
                  totals.collected.get(p.id) ?? '0',
                  baseCurrency,
                  { sales: lateOf('sales'), collected: lateOf('collected') },
                ),
                carried: late,
              },
        };
      });
  }

  async setPlan(tx: TenantTx, ctx: Ctx, salespersonId: string, plan: Plan) {
    if (!(await tx.salesperson.findUnique({ where: { id: salespersonId } }))) {
      throw new NotFoundException({ code: 'SALESPERSON_NOT_FOUND' });
    }
    await tx.salesCommissionPlan.upsert({
      where: { tenantId_salespersonId: { tenantId: ctx.tenantId, salespersonId } },
      create: { tenantId: ctx.tenantId, salespersonId, ...plan },
      update: plan,
    });
    await this.audit(tx, ctx, 'sales.commission.plan', salespersonId, plan);
    return { id: salespersonId };
  }

  /** Books a finished month's commission as an expense owed to the salesperson. */
  async approve(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      salespersonId: string;
      month: string;
      /** What the screen showed; a figure that moved since is not approved unseen. */
      amount: string;
      expenseAccountId: string;
      payableAccountId: string;
    },
    today: string,
  ) {
    const { from, to } = span(input.month);
    if (to.toISOString().slice(0, 10) > today) {
      throw new ConflictException({ code: 'MONTH_NOT_ENDED' });
    }
    // Two approvals of one month take turns.
    const lock = `commission:${ctx.tenantId}:${input.salespersonId}:${input.month}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const row = (await this.report(tx, ctx.tenantId, input.month)).find(
      (r) => r.id === input.salespersonId,
    );
    if (!row) throw new NotFoundException({ code: 'SALESPERSON_NOT_FOUND' });
    if (row.approved) throw new ConflictException({ code: 'COMMISSION_APPROVED' });
    if (compare(row.figures.amount, input.amount) !== 0) {
      throw new ConflictException({ code: 'COMMISSION_CHANGED' });
    }
    if (compare(row.figures.amount, '0') <= 0) {
      throw new BadRequestException({ code: 'NOTHING_TO_APPROVE' });
    }
    // The screen only offers right accounts; the request is checked again here.
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const accounts = await commissionAccounts(tx, baseCurrency);
    if (
      !accounts.expense.some((a) => a.id === input.expenseAccountId) ||
      !accounts.payable.some((a) => a.id === input.payableAccountId)
    ) {
      throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
    }
    const id = randomUUID();
    const last = new Date(to);
    last.setUTCDate(0);
    // Company-wide, so it sits on the first branch.
    const branch = await tx.branch.findFirstOrThrow({
      where: { isActive: true },
      orderBy: [{ createdAt: 'asc' }, { code: 'asc' }],
      select: { id: true },
    });
    const entry = await this.journal.postSystemEntry(tx, ctx, {
      date: last,
      branchId: branch.id,
      memo: `عمولة ${row.name} عن ${input.month}`,
      sourceType: 'sales.commission',
      sourceId: id,
      lines: [
        { accountId: input.expenseAccountId, debit: row.figures.amount },
        { accountId: input.payableAccountId, credit: row.figures.amount },
      ],
    });
    await tx.salesCommissionRun.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        salespersonId: row.id,
        month: from,
        figures: row.figures as unknown as object,
        amount: row.figures.amount,
        journalEntryId: entry.id,
        createdBy: ctx.userId,
      },
    });
    await this.audit(tx, ctx, 'sales.commission.approve', row.id, {
      month: input.month,
      amount: row.figures.amount,
    });
    return { id };
  }

  private audit(tx: TenantTx, ctx: Ctx, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'salesperson',
      entityId,
      after,
    });
  }
}
