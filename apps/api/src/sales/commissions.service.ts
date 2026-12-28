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
): Figures {
  // A month with more returns than sales pays nothing on them; it is not taken back.
  const positive = (v: string) => (compare(v, '0') > 0 ? v : '0');
  const share = (base: string, percent: string) =>
    roundToCurrency(mul(positive(base), div(percent, '100', 6)), currency);
  const salesPart = share(sales, plan.salesPercent);
  const collectPart = share(collected, plan.collectPercent);
  const overPart = plan.target ? share(sub(sales, plan.target), plan.overPercent) : '0';
  return {
    sales,
    collected,
    salesPart,
    collectPart,
    overPart,
    amount: add(salesPart, collectPart, overPart),
  };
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
      where: { date, status: 'posted', salespersonId: { not: null } },
      select: { salespersonId: true, netTotal: true },
    })) {
      put(sales, i.salespersonId!, i.netTotal.toFixed());
    }

    const notes = await tx.salesCreditNote.findMany({
      where: { date, status: 'posted' },
      select: { invoiceId: true, netTotal: true },
    });
    const allocation = { select: { invoiceId: true, amount: true } };
    const received = await tx.salesReceipt.findMany({
      where: { date },
      select: { allocations: allocation },
    });
    const reversed = await tx.salesReceiptReversal.findMany({
      where: { date },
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
    return people
      .filter((p) => p.isActive || runs.has(p.id) || totals.sales.has(p.id))
      .map((p) => {
        const plan = p.commissionPlan && {
          salesPercent: p.commissionPlan.salesPercent.toFixed(),
          collectPercent: p.commissionPlan.collectPercent.toFixed(),
          target: p.commissionPlan.target?.toFixed() ?? null,
          overPercent: p.commissionPlan.overPercent.toFixed(),
        };
        const run = runs.get(p.id);
        return {
          id: p.id,
          name: p.name,
          plan,
          approved: Boolean(run),
          // An approved month shows what was approved, whatever was entered since.
          figures: run
            ? (run.figures as unknown as Figures)
            : commission(
                plan ?? { salesPercent: '0', collectPercent: '0', target: null, overPercent: '0' },
                totals.sales.get(p.id) ?? '0',
                totals.collected.get(p.id) ?? '0',
                baseCurrency,
              ),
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
