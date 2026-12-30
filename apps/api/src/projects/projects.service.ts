import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { add, div, mul, roundToCurrency, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { invoicedByLine } from '../sales/order-remaining.js';
import { writeAudit } from '../common/audit.js';
import { liveInvoices } from './billed.js';
import { isClosed } from './project-link.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

export type ProjectStatus = 'active' | 'on_hold' | 'done' | 'cancelled';

export interface ProjectInput {
  name: string;
  code?: string;
  customerId?: string | null;
  managerId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
  contractValue?: string | null;
  budget?: string | null;
  hourlyCost?: string | null;
  notes?: string | null;
}

export interface Finance {
  revenue: string;
  cost: string;
  profit: string;
}

export interface FinanceAccount {
  id: string;
  code: string;
  nameAr: string;
  type: 'revenue' | 'expense';
  /** Positive in the account's natural direction. */
  amount: string;
}

interface Balance {
  centre: string;
  id: string;
  code: string;
  name_ar: string;
  type: 'revenue' | 'expense';
  balance: string;
}

export const day = (d: Date | null): string | null => (d ? fmt(d) : null);
const dateOrNull = (s: string | null | undefined) =>
  s === undefined ? undefined : s === null ? null : toDate(s);

/** Today by the company's clock, which decides what is overdue and what is in the future. */
export async function today(tx: TenantTx, tenantId: string): Promise<string> {
  const { timezone } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  const [row] = await tx.$queryRaw<{ day: string }[]>`
    SELECT to_char(now() AT TIME ZONE ${timezone}, 'YYYY-MM-DD') AS day`;
  return row!.day;
}

export async function expectMember(tx: TenantTx, userId: string): Promise<void> {
  if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } }))) {
    throw new BadRequestException({ code: 'PERSON_NOT_FOUND' });
  }
}

/**
 * Locks a project row. Writers of its tasks, time and documents share the lock; a change of
 * its status, customer or existence takes it alone.
 */
export async function lockProject(tx: TenantTx, id: string, mode: 'share' | 'update') {
  if (mode === 'share') {
    await tx.$executeRaw`SELECT 1 FROM projects WHERE id = ${id}::uuid FOR SHARE`;
  } else {
    await tx.$executeRaw`SELECT 1 FROM projects WHERE id = ${id}::uuid FOR UPDATE`;
  }
  const project = await tx.project.findUnique({ where: { id } });
  if (!project) throw new NotFoundException({ code: 'PROJECT_NOT_FOUND' });
  return project;
}

/** Tasks, milestones and time stop changing once a project is done or cancelled. */
export async function lockOpen(tx: TenantTx, id: string) {
  const project = await lockProject(tx, id, 'share');
  if (isClosed(project.status)) throw new ConflictException({ code: 'PROJECT_CLOSED' });
  return project;
}

/**
 * Revenue and cost as the journal has them: every posted line on the cost centre, whether it
 * came from a document, a manual entry or payroll. The one definition of a project's profit:
 * its page, the profit report and the home page all read it here.
 */
export async function projectFinance(
  tx: TenantTx,
  centres: string[],
  range: { from?: string; to?: string } = {},
) {
  const result = new Map<string, Finance & { accounts: FinanceAccount[] }>(
    centres.map((c) => [c, { revenue: '0', cost: '0', profit: '0', accounts: [] }]),
  );
  if (centres.length === 0) return result;
  const rows = await tx.$queryRaw<Balance[]>`
    SELECT l.cost_center_id AS centre, a.id, a.code, a.name_ar, a.type::text AS type,
           sum(l.debit_base - l.credit_base)::text AS balance
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
     WHERE l.cost_center_id IN (${Prisma.join(centres.map((c) => Prisma.sql`${c}::uuid`))})
       AND e.status IN ('posted', 'reversed')
       AND a.type IN ('revenue', 'expense')
       ${range.from ? Prisma.sql`AND e.date >= ${range.from}::date` : Prisma.empty}
       ${range.to ? Prisma.sql`AND e.date <= ${range.to}::date` : Prisma.empty}
     GROUP BY l.cost_center_id, a.id, a.code, a.name_ar, a.type
    HAVING sum(l.debit_base - l.credit_base) <> 0
     ORDER BY a.code`;
  for (const r of rows) {
    const f = result.get(r.centre)!;
    const amount = r.type === 'revenue' ? sub('0', r.balance) : add(r.balance);
    if (r.type === 'revenue') f.revenue = add(f.revenue, amount);
    else f.cost = add(f.cost, amount);
    f.profit = sub(f.revenue, f.cost);
    f.accounts.push({ id: r.id, code: r.code, nameAr: r.name_ar, type: r.type, amount });
  }
  return result;
}

@Injectable()
export class ProjectsService {
  async create(
    tx: TenantTx,
    ctx: Ctx,
    input: ProjectInput & { orderId?: string },
  ): Promise<{ id: string }> {
    const { orderId, code: wanted, managerId = ctx.userId, ...fields } = input;
    let customerId = fields.customerId ?? null;
    let contractValue = fields.contractValue;

    if (orderId) {
      await tx.$executeRaw`SELECT 1 FROM sales_orders WHERE id = ${orderId}::uuid FOR UPDATE`;
      const order = await tx.salesOrder.findUnique({
        where: { id: orderId },
        select: {
          kind: true,
          status: true,
          projectId: true,
          customerId: true,
          netTotal: true,
          invoiceId: true,
          lines: {
            select: {
              lineNo: true,
              itemId: true,
              qty: true,
              unitPrice: true,
              discount: true,
              grossUnitPrice: true,
              grossDiscount: true,
              packFactor: true,
            },
          },
        },
      });
      if (order?.kind !== 'order' || order.status !== 'confirmed') {
        throw new ConflictException({ code: 'ORDER_NOT_CONFIRMED' });
      }
      if (order.projectId) throw new ConflictException({ code: 'ORDER_HAS_PROJECT' });
      // Invoices already made would stay outside the project.
      if ((await invoicedByLine(tx, { ...order, id: orderId })).invoiceIds.length) {
        throw new ConflictException({ code: 'ORDER_ALREADY_INVOICED' });
      }
      if (customerId && customerId !== order.customerId) {
        throw new ConflictException({ code: 'PROJECT_CUSTOMER_MISMATCH' });
      }
      customerId = order.customerId;
      if (contractValue === undefined) contractValue = order.netTotal.toFixed();
    } else if (customerId) {
      await this.expectCustomer(tx, customerId);
    }
    if (managerId && managerId !== ctx.userId) await expectMember(tx, managerId);
    this.checkDates(fields.startDate, fields.dueDate);

    await this.lockCodes(tx, ctx.tenantId);
    const code = wanted ?? (await this.nextCode(tx));
    if (wanted) await this.expectFreeCode(tx, wanted);

    const centre = await tx.costCenter.create({
      data: { tenantId: ctx.tenantId, code, nameAr: input.name, nameEn: input.name },
      select: { id: true },
    });
    const project = await tx.project.create({
      data: {
        tenantId: ctx.tenantId,
        code,
        name: input.name,
        customerId,
        managerId,
        startDate: dateOrNull(fields.startDate),
        dueDate: dateOrNull(fields.dueDate),
        contractValue,
        budget: fields.budget,
        hourlyCost: fields.hourlyCost,
        notes: fields.notes,
        costCenterId: centre.id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (orderId) {
      await tx.salesOrder.update({
        where: { id: orderId },
        data: { projectId: project.id },
        select: { id: true },
      });
    }
    await this.audit(tx, ctx, 'projects.project.create', project.id, {
      code,
      ...(orderId ? { orderId } : {}),
    });
    return project;
  }

  /** Only what the body names changes, so hidden amounts are never wiped by a partial edit. */
  async update(tx: TenantTx, ctx: Ctx, id: string, input: Partial<ProjectInput>): Promise<void> {
    if (input.code !== undefined) await this.lockCodes(tx, ctx.tenantId);
    const old = await lockProject(tx, id, 'update');
    const { code, customerId, managerId, startDate, dueDate, ...fields } = input;

    if (customerId !== undefined && customerId !== old.customerId) {
      if (customerId) {
        // Its sales documents were written to somebody; only that customer can be named.
        const others = { projectId: id, customerId: { not: customerId } };
        const named =
          (await tx.salesOrder.count({ where: others })) +
          (await tx.salesInvoice.count({ where: others }));
        if (named > 0) throw new ConflictException({ code: 'PROJECT_HAS_DOCUMENTS' });
        await this.expectCustomer(tx, customerId);
      }
    }
    if (managerId && managerId !== old.managerId && managerId !== ctx.userId) {
      await expectMember(tx, managerId);
    }
    this.checkDates(
      startDate === undefined ? day(old.startDate) : startDate,
      dueDate === undefined ? day(old.dueDate) : dueDate,
    );
    if (code !== undefined && code !== old.code) {
      await this.expectFreeCode(tx, code, old.costCenterId);
    }
    await tx.project.update({
      where: { id },
      data: {
        ...fields,
        code,
        customerId,
        managerId,
        startDate: dateOrNull(startDate),
        dueDate: dateOrNull(dueDate),
      },
      select: { id: true },
    });
    const name = input.name ?? old.name;
    await tx.costCenter.update({
      where: { id: old.costCenterId },
      data: { code: code ?? old.code, nameAr: name, nameEn: name },
      select: { id: true },
    });
    // Which fields, never their values: notes and amounts stay out of the log.
    await this.audit(tx, ctx, 'projects.project.update', id, {
      code: code ?? old.code,
      fields: Object.keys(input),
    });
  }

  async setStatus(tx: TenantTx, ctx: Ctx, id: string, status: ProjectStatus): Promise<void> {
    const old = await lockProject(tx, id, 'update');
    await tx.project.update({
      where: { id },
      data: { status, closedAt: isClosed(status) ? (old.closedAt ?? new Date()) : null },
      select: { id: true },
    });
    await this.audit(tx, ctx, 'projects.project.status', id, { code: old.code, status });
  }

  /** Only a project nothing ever used goes away, and its cost centre with it. */
  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const project = await lockProject(tx, id, 'update');
    const where = { projectId: id };
    const centre = { costCenterId: project.costCenterId };
    const uses = [
      () => tx.salesOrder.count({ where }),
      () => tx.salesInvoice.count({ where }),
      () => tx.purchaseOrder.count({ where }),
      () => tx.purchaseInvoice.count({ where }),
      () => tx.stockAdjustment.count({ where }),
      () => tx.projectTime.count({ where }),
      () => tx.journalLine.count({ where: centre }),
      () => tx.employee.count({ where: centre }),
      () => tx.payrollSlip.count({ where: centre }),
      // Records of the site and of the bank; their files hang on them.
      () => tx.projectSiteLog.count({ where }),
      () => tx.projectGuarantee.count({ where }),
    ];
    for (const count of uses) {
      if ((await count()) > 0) throw new ConflictException({ code: 'PROJECT_IN_USE' });
    }
    // Tasks first: they hold on to their milestones.
    await tx.projectTask.deleteMany({ where });
    await tx.projectMilestone.deleteMany({ where });
    if (
      (await tx.projectClaim.count({ where })) ||
      (await tx.projectSubcontract.count({ where }))
    ) {
      throw new ConflictException({ code: 'PROJECT_IN_USE' });
    }
    // An estimate that became this project can become another one.
    await tx.projectEstimate.updateMany({ where, data: { status: 'open', projectId: null } });
    await tx.project.delete({ where: { id }, select: { id: true } });
    await tx.costCenter.delete({ where: { id: project.costCenterId }, select: { id: true } });
    await this.audit(tx, ctx, 'projects.project.delete', id, { code: project.code });
  }

  // ---------- figures ----------

  /** Task counts and logged minutes of many projects, one query per figure. */
  async progress(tx: TenantTx, tenantId: string, ids: string[]) {
    const where = { projectId: { in: ids } };
    const byStatus = await tx.projectTask.groupBy({
      by: ['projectId', 'status'],
      where,
      _count: true,
    });
    const overdue = await tx.projectTask.groupBy({
      by: ['projectId'],
      where: {
        ...where,
        status: { not: 'done' },
        dueDate: { lt: toDate(await today(tx, tenantId)) },
      },
      _count: true,
    });
    const time = await tx.projectTime.groupBy({
      by: ['projectId'],
      where,
      _sum: { minutes: true },
    });
    const tasks = new Map(ids.map((id) => [id, { total: 0, done: 0, overdue: 0 }]));
    for (const row of byStatus) {
      const t = tasks.get(row.projectId)!;
      t.total += row._count;
      if (row.status === 'done') t.done += row._count;
    }
    for (const row of overdue) tasks.get(row.projectId)!.overdue = row._count;
    const minutes = new Map(time.map((t) => [t.projectId, t._sum.minutes ?? 0]));
    return { tasks, minutes };
  }

  finance(tx: TenantTx, centres: string[]) {
    return projectFinance(tx, centres);
  }

  /** What the hours would cost at the project's rate. An estimate: it is never posted. */
  async timeCost(
    tx: TenantTx,
    tenantId: string,
    minutes: number,
    hourlyCost: string | null,
  ): Promise<string> {
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return roundToCurrency(div(mul(String(minutes), hourlyCost ?? '0'), '60', 10), baseCurrency);
  }

  // ---------- milestones ----------

  async addMilestone(
    tx: TenantTx,
    ctx: Ctx,
    projectId: string,
    input: { name: string; dueDate?: string | null; amount?: string | null },
  ): Promise<{ id: string }> {
    await lockOpen(tx, projectId);
    return tx.projectMilestone.create({
      data: {
        tenantId: ctx.tenantId,
        projectId,
        name: input.name,
        dueDate: dateOrNull(input.dueDate),
        amount: input.amount,
      },
      select: { id: true },
    });
  }

  async updateMilestone(
    tx: TenantTx,
    id: string,
    input: { name?: string; dueDate?: string | null; amount?: string | null; reached?: boolean },
  ): Promise<void> {
    const old = await this.milestone(tx, id);
    const { reached, dueDate, ...fields } = input;
    if (fields.amount !== undefined) await this.expectUnbilled(tx, old.invoiceId);
    await tx.projectMilestone.update({
      where: { id },
      data: {
        ...fields,
        dueDate: dateOrNull(dueDate),
        // Ticking it twice keeps the first time.
        ...(reached === undefined
          ? {}
          : { reachedAt: reached ? (old.reachedAt ?? new Date()) : null }),
      },
      select: { id: true },
    });
  }

  /** Its tasks stay, without a milestone. */
  async removeMilestone(tx: TenantTx, id: string): Promise<void> {
    const old = await this.milestone(tx, id);
    await this.expectUnbilled(tx, old.invoiceId);
    await tx.projectTask.updateMany({ where: { milestoneId: id }, data: { milestoneId: null } });
    await tx.projectMilestone.delete({ where: { id }, select: { id: true } });
  }

  private async expectUnbilled(tx: TenantTx, invoiceId: string | null): Promise<void> {
    if (invoiceId && (await liveInvoices(tx, [invoiceId])).has(invoiceId)) {
      throw new ConflictException({ code: 'MILESTONE_BILLED' });
    }
  }

  private async milestone(tx: TenantTx, id: string) {
    const find = async () => {
      const found = await tx.projectMilestone.findUnique({ where: { id } });
      if (!found) throw new NotFoundException({ code: 'MILESTONE_NOT_FOUND' });
      return found;
    };
    await lockOpen(tx, (await find()).projectId);
    // Read again: it may have been billed or removed while waiting for the lock.
    return find();
  }

  // ---------- internals ----------

  private checkDates(start: string | null | undefined, due: string | null | undefined): void {
    if (start && due && toDate(due) < toDate(start)) {
      throw new BadRequestException({ code: 'PROJECT_DATES_INVALID' });
    }
  }

  private async expectCustomer(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.customer.count({ where: { id, isActive: true } }))) {
      throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    }
  }

  private async lockCodes(tx: TenantTx, tenantId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`project_code:${tenantId}`}, 0))`;
  }

  /** The first PRJ- number that neither a project nor a cost centre holds. */
  private async nextCode(tx: TenantTx): Promise<string> {
    const args = { where: { code: { startsWith: 'PRJ-' } }, select: { code: true } } as const;
    const taken = new Set(
      [...(await tx.project.findMany(args)), ...(await tx.costCenter.findMany(args))].map(
        (r) => r.code,
      ),
    );
    for (let n = 1; ; n += 1) {
      const code = `PRJ-${String(n).padStart(4, '0')}`;
      if (!taken.has(code)) return code;
    }
  }

  /** Every project has a cost centre of the same code, so the cost centres cover both. */
  private async expectFreeCode(tx: TenantTx, code: string, ownCentre?: string): Promise<void> {
    const found = await tx.costCenter.findFirst({
      where: { code, ...(ownCentre ? { id: { not: ownCentre } } : {}) },
      select: { id: true },
    });
    if (found) throw new ConflictException({ code: 'PROJECT_CODE_TAKEN' });
  }

  private audit(
    tx: TenantTx,
    ctx: Ctx,
    action: string,
    entityId: string,
    after: Prisma.InputJsonObject,
  ) {
    return writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action,
      entity: 'project',
      entityId,
      after,
    });
  }
}
