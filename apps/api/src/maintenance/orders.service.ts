import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, roundToCurrency, sub as minus } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { currencyOf } from '../manufacturing/common.js';
import { NotifyService } from '../notifications/notify.service.js';
import { expectMember, today } from '../projects/projects.service.js';
import { liveInvoices } from '../projects/billed.js';
import { nextSalesNumber } from '../sales/posting.js';
import { activeMember, audit, people, type Ctx } from './common.js';
import { coveringContract } from './coverage.js';
import { lockPlan, openOrder, PlansService, partNames, planParts } from './plans.service.js';
import { expectNoPendingQuote, quoteOf } from './quotes.service.js';
import { expectFree } from './visits.service.js';

export type OrderStatus = 'open' | 'in_progress' | 'done' | 'cancelled';

/** What the caller may do and see, from the permissions of the request. */
export interface Viewer {
  userId: string;
  view: boolean;
  manage: boolean;
  costs: boolean;
  parts: boolean;
}

export interface ReportInput {
  /** Set when the caller must be able to find the order it asked for again. */
  id?: string;
  equipmentId: string;
  title: string;
  description?: string | null;
  urgent?: boolean;
  downFrom?: string;
  dueDate?: string | null;
  assigneeId?: string | null;
}

export interface OrderPatch {
  title?: string;
  description?: string | null;
  urgent?: boolean;
  dueDate?: string | null;
  assigneeId?: string | null;
  workDone?: string | null;
  vendor?: string | null;
  labourCost?: string;
  externalCost?: string;
  downFrom?: string | null;
  downTo?: string | null;
  visitAt?: string | null;
  visitMinutes?: number;
}

export interface FinishInput {
  date: string;
  workDone?: string | null;
  vendor?: string | null;
  labourCost?: string;
  externalCost?: string;
  downTo?: string;
}

export interface ListQuery {
  status?: OrderStatus | 'active';
  equipmentId?: string;
  kind?: 'corrective' | 'preventive';
  mine: boolean;
  /** Finished for a customer and not on an invoice yet. */
  unbilled?: boolean;
  q?: string;
  limit: number;
}

const OPEN: OrderStatus[] = ['open', 'in_progress'];
const isOpen = (status: OrderStatus) => OPEN.includes(status);
const day = (d: Date | null) => (d ? fmt(d) : null);
const iso = (d: Date | null) => d?.toISOString() ?? null;

/** Hours with one decimal; downtime that is not over counts until now. */
export function downtimeHours(rows: { downFrom: Date | null; downTo: Date | null }[]): string {
  const now = Date.now();
  const ms = rows.reduce(
    (total, r) => total + (r.downFrom ? (r.downTo?.getTime() ?? now) - r.downFrom.getTime() : 0),
    0,
  );
  const tenths = Math.round(ms / 360_000);
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

/** Labour, external work and the parts not given back. */
export function orderCosts(o: {
  labourCost: { toFixed(): string };
  externalCost: { toFixed(): string };
  issues: { cost: { toFixed(): string }; returnedCost: { toFixed(): string } }[];
}) {
  const parts = add('0', ...o.issues.map((i) => minus(i.cost.toFixed(), i.returnedCost.toFixed())));
  const labour = o.labourCost.toFixed();
  const external = o.externalCost.toFixed();
  return { parts, labour, external, total: add(labour, external, parts) };
}

const listInclude = {
  equipment: { select: { id: true, code: true, name: true } },
  issues: { select: { cost: true, returnedCost: true } },
} satisfies Prisma.MaintOrderInclude;

type Row = Prisma.MaintOrderGetPayload<{ include: typeof listInclude }>;

function row(o: Row, viewer: Viewer, today: Date, assignee: unknown) {
  return {
    id: o.id,
    number: o.number,
    kind: o.kind,
    status: o.status,
    title: o.title,
    urgent: o.urgent,
    equipment: o.equipment,
    assignee,
    dueDate: day(o.dueDate),
    overdue: isOpen(o.status) && o.dueDate !== null && o.dueDate < today,
    isDown: o.downFrom !== null && o.downTo === null,
    createdAt: o.createdAt.toISOString(),
    finishedOn: day(o.finishedOn),
    totalCost: viewer.costs ? orderCosts(o).total : null,
  };
}

const visibleTo = (viewer: Viewer): Prisma.MaintOrderWhereInput =>
  viewer.view ? {} : { OR: [{ reportedBy: viewer.userId }, { assigneeId: viewer.userId }] };

const notFound = () => new NotFoundException({ code: 'ORDER_NOT_FOUND' });

/** The contract that covers an order's device on its date. */
export async function contractOf(
  tx: TenantTx,
  o: { equipmentId: string; customerId: string | null; dueDate: Date | null; createdAt: Date },
) {
  if (!o.customerId) return null;
  return tx.maintContract.findFirst({
    where: coveringContract(o.equipmentId, o.customerId, o.dueDate ?? toDate(fmt(o.createdAt))),
    select: { id: true, number: true, includesParts: true },
  });
}

/** Every change of an order starts here, so two of them never work from the same picture. */
export async function lockOrder(tx: TenantTx, id: string) {
  await tx.$executeRaw`SELECT 1 FROM maint_orders WHERE id = ${id}::uuid FOR UPDATE`;
  const order = await tx.maintOrder.findUnique({ where: { id } });
  if (!order) throw notFound();
  return order;
}

export function expectVisible(
  order: { reportedBy: string; assigneeId: string | null },
  viewer: Viewer,
): void {
  if (viewer.view || order.reportedBy === viewer.userId || order.assigneeId === viewer.userId) {
    return;
  }
  throw notFound();
}

/** Breakdown reports and the life of every maintenance order. */
@Injectable()
export class OrdersService {
  constructor(
    private readonly plans: PlansService,
    private readonly notify: NotifyService,
  ) {}

  async list(tx: TenantTx, ctx: Ctx, viewer: Viewer, q: ListQuery) {
    const contains = { contains: q.q ?? '', mode: 'insensitive' } as const;
    const where: Prisma.MaintOrderWhereInput = {
      equipmentId: q.equipmentId,
      kind: q.kind,
      ...(q.unbilled ? { id: { in: await this.unbilledIds(tx) } } : {}),
      AND: [
        visibleTo(viewer),
        q.mine ? { assigneeId: viewer.userId } : {},
        q.q
          ? {
              OR: [
                { number: contains },
                { title: contains },
                { equipment: { OR: [{ code: contains }, { name: contains }] } },
              ],
            }
          : {},
      ],
    };
    const find = (
      status: OrderStatus[],
      orderBy: Prisma.MaintOrderOrderByWithRelationInput[],
      take: number,
    ) =>
      tx.maintOrder.findMany({
        where: { ...where, status: { in: status } },
        include: listInclude,
        orderBy,
        take,
      });
    const wanted: OrderStatus[] = !q.status
      ? [...OPEN, 'done', 'cancelled']
      : q.status === 'active'
        ? OPEN
        : [q.status];
    // What is still to be done comes first: urgent, then by date due and age.
    const rows = await find(
      wanted.filter(isOpen),
      [
        { urgent: 'desc' },
        { dueDate: { sort: 'asc', nulls: 'last' } },
        { createdAt: 'asc' },
        { id: 'asc' },
      ],
      q.limit,
    );
    const closed = wanted.filter((s) => !isOpen(s));
    if (closed.length && rows.length < q.limit) {
      rows.push(
        ...(await find(closed, [{ createdAt: 'desc' }, { id: 'desc' }], q.limit - rows.length)),
      );
    }
    const person = await people(
      tx,
      rows.map((r) => r.assigneeId),
    );
    const now = toDate(await today(tx, ctx.tenantId));
    return rows.map((r) => row(r, viewer, now, person(r.assigneeId)));
  }

  private async unbilledIds(tx: TenantTx): Promise<string[]> {
    const done = await tx.maintOrder.findMany({
      // A contract's visit is paid by its instalments unless it used parts left out of them.
      where: {
        status: 'done',
        customerId: { not: null },
        OR: [
          { quotes: { some: { status: 'approved' } } },
          {
            NOT: {
              plan: { contract: { isNot: null } },
              OR: [{ plan: { contract: { includesParts: true } } }, { issues: { none: {} } }],
            },
          },
        ],
      },
      select: { id: true, invoiceId: true },
    });
    const live = await liveInvoices(
      tx,
      done.map((o) => o.invoiceId),
    );
    return done.filter((o) => !o.invoiceId || !live.has(o.invoiceId)).map((o) => o.id);
  }

  async get(tx: TenantTx, ctx: Ctx, viewer: Viewer, id: string) {
    const o = await tx.maintOrder.findUnique({
      where: { id },
      include: {
        ...listInclude,
        branch: { select: { id: true, nameAr: true } },
        plan: { select: { id: true, title: true } },
        issues: {
          include: {
            warehouse: { select: { id: true, nameAr: true } },
            lines: {
              orderBy: { lineNo: 'asc' },
              include: {
                item: {
                  select: {
                    sku: true,
                    nameAr: true,
                    baseUnit: true,
                    salePrice: true,
                    salePriceGross: true,
                  },
                },
              },
            },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!o) throw notFound();
    expectVisible(o, viewer);
    const person = await people(tx, [o.assigneeId, o.reportedBy]);
    const returns = await tx.maintPartReturn.findMany({
      where: { issueId: { in: o.issues.map((i) => i.id) } },
      select: { id: true, issueId: true },
    });
    const issueOf = new Map(returns.map((r) => [r.id, r.issueId]));
    const customer = o.customerId
      ? await tx.customer.findUnique({
          where: { id: o.customerId },
          select: { id: true, nameAr: true },
        })
      : null;
    const invoice = (await liveInvoices(tx, [o.invoiceId])).size
      ? await tx.salesInvoice.findUnique({
          where: { id: o.invoiceId! },
          select: { id: true, number: true, status: true },
        })
      : null;
    const entries = await tx.journalEntry.findMany({
      where: {
        sourceType: 'maintenance.parts',
        sourceId: { in: [...o.issues.map((i) => i.id), ...issueOf.keys()] },
      },
      select: { id: true, number: true, sourceId: true },
      orderBy: { number: 'asc' },
    });
    const now = toDate(await today(tx, ctx.tenantId));
    const contract = await contractOf(tx, o);
    const signature = await tx.maintSignature.findUnique({
      where: { tenantId_orderId: { tenantId: ctx.tenantId, orderId: id } },
    });
    const quote = await quoteOf(tx, id);
    // What the plan says to replace, ready for whoever issues the parts.
    const planned = o.planId
      ? planParts(
          (
            await tx.maintPlan.findUniqueOrThrow({
              where: { id: o.planId },
              select: { parts: true },
            })
          ).parts,
        )
      : [];
    const partName = await partNames(tx, planned);
    const costs = orderCosts(o);
    const seen = (v: string) => (viewer.costs ? v : null);
    return {
      ...row(o, viewer, now, person(o.assigneeId)),
      description: o.description,
      branch: { id: o.branch.id, name: o.branch.nameAr },
      plan: o.plan,
      planParts: planned.map(partName),
      contract,
      visitAt: iso(o.visitAt),
      visitMinutes: o.visitMinutes,
      // Whoever does the work needs only to know whether to wait; the prices are the manager's.
      quote: quote && (viewer.manage || viewer.costs ? quote : { status: quote.status }),
      signature: signature
        ? {
            signerName: signature.signerName,
            signedAt: signature.signedAt.toISOString(),
            image: Buffer.from(signature.image).toString('base64'),
          }
        : null,
      planDue: day(o.planDue),
      reportedBy: person(o.reportedBy),
      customer,
      invoice,
      downFrom: iso(o.downFrom),
      downTo: iso(o.downTo),
      downtimeHours: o.downFrom ? downtimeHours([o]) : null,
      startedOn: day(o.startedOn),
      workDone: o.workDone,
      vendor: o.vendor,
      labourCost: seen(costs.labour),
      externalCost: seen(costs.external),
      partsCost: seen(costs.parts),
      totalCost: seen(costs.total),
      closeReason: o.closeReason,
      can: {
        work: viewer.manage || o.assigneeId === viewer.userId,
        manage: viewer.manage,
        parts: viewer.parts,
      },
      parts: o.issues.map((i) => ({
        id: i.id,
        date: fmt(i.date),
        warehouse: { id: i.warehouse.id, name: i.warehouse.nameAr },
        cost: seen(i.cost.toFixed()),
        returnedOn: day(i.returnedOn),
        returnReason: i.returnReason,
        lines: i.lines.map((l) => ({
          lineNo: l.lineNo,
          returnedQty: l.returnedQty.toFixed(),
          salePrice: l.item.salePrice?.toFixed() ?? null,
          salePriceGross: l.item.salePriceGross?.toFixed() ?? null,
          itemId: l.itemId,
          sku: l.item.sku,
          nameAr: l.item.nameAr,
          baseUnit: l.item.baseUnit,
          qty: l.qty.toFixed(),
          lotCode: l.lotCode,
          cost: seen(l.cost.toFixed()),
        })),
        entries: entries
          .filter((e) => e.sourceId === i.id || issueOf.get(e.sourceId!) === i.id)
          .map((e) => ({ id: e.id, number: e.number })),
      })),
    };
  }

  /** A breakdown report: who noticed it says what, and whoever answers for it hears of it. */
  async report(tx: TenantTx, ctx: Ctx, input: ReportInput): Promise<{ id: string }> {
    await tx.$executeRaw`
      SELECT 1 FROM maint_equipment WHERE id = ${input.equipmentId}::uuid FOR SHARE`;
    const equipment = await tx.maintEquipment.findUnique({
      where: { id: input.equipmentId },
      include: { branch: { select: { code: true } } },
    });
    if (!equipment) throw new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND' });
    if (!equipment.isActive) throw new ConflictException({ code: 'EQUIPMENT_INACTIVE' });
    if (input.assigneeId) await expectMember(tx, input.assigneeId);
    const assigneeId = input.assigneeId ?? (await activeMember(tx, equipment.responsibleId));
    const year = Number((await today(tx, ctx.tenantId)).slice(0, 4));
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      equipment.branchId,
      equipment.branch.code,
      'MNT',
      year,
    );
    const downFrom = input.downFrom ? this.moment(input.downFrom) : null;
    const order = await tx.maintOrder.create({
      data: {
        id: input.id,
        tenantId: ctx.tenantId,
        number,
        kind: 'corrective',
        equipmentId: equipment.id,
        customerId: equipment.customerId,
        branchId: equipment.branchId,
        title: input.title,
        description: input.description,
        urgent: input.urgent,
        downFrom,
        dueDate: input.dueDate ? toDate(input.dueDate) : null,
        assigneeId,
        reportedBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.create', 'maint_order', order.id, { number });
    if (assigneeId) {
      await this.tellAssignee(tx, ctx, order.id, input.title, assigneeId);
    } else {
      const owners = await this.notify.owners(tx, ctx.tenantId);
      await this.notify.notify(
        tx,
        ctx.tenantId,
        owners.filter((id) => id !== ctx.userId),
        {
          kind: 'maintenance.reported',
          titleAr: `بلاغ عطل: ${input.title}`,
          titleEn: `A breakdown was reported: ${input.title}`,
          bodyAr: equipment.name,
          bodyEn: equipment.name,
          link: `/maintenance/orders/${order.id}`,
        },
      );
    }
    return order;
  }

  /** Call after the permissions of the fields were checked; the order is locked by the caller. */
  async update(
    tx: TenantTx,
    ctx: Ctx,
    order: Awaited<ReturnType<typeof lockOrder>>,
    input: OrderPatch,
  ): Promise<void> {
    if (!isOpen(order.status)) throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    const newAssignee =
      input.assigneeId && input.assigneeId !== order.assigneeId ? input.assigneeId : null;
    if (newAssignee) await expectMember(tx, newAssignee);
    const {
      dueDate,
      downFrom,
      downTo,
      labourCost,
      externalCost,
      visitAt,
      visitMinutes,
      ...fields
    } = input;
    const at = visitAt === undefined ? order.visitAt : visitAt ? new Date(visitAt) : null;
    const minutes = at ? (visitMinutes ?? order.visitMinutes ?? 60) : null;
    const assignee = input.assigneeId === undefined ? order.assigneeId : input.assigneeId;
    if (visitAt !== undefined || visitMinutes !== undefined || input.assigneeId !== undefined) {
      await expectFree(tx, ctx, order.id, assignee, at, minutes);
    }
    const from = downFrom === undefined ? order.downFrom : downFrom ? this.moment(downFrom) : null;
    // Taking back the breakdown takes back its end too.
    const to =
      downTo === undefined
        ? downFrom === null
          ? null
          : order.downTo
        : downTo
          ? this.moment(downTo)
          : null;
    this.checkDowntime(from, to);
    const costs = await this.rounded(tx, ctx, { labourCost, externalCost });
    await tx.maintOrder.update({
      where: { id: order.id },
      data: {
        ...fields,
        ...costs,
        dueDate: dueDate === undefined ? undefined : dueDate ? toDate(dueDate) : null,
        downFrom: from,
        downTo: to,
        visitAt: at,
        visitMinutes: minutes,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.update', 'maint_order', order.id, {
      number: order.number,
      fields: Object.keys(input),
    });
    if (newAssignee) {
      await this.tellAssignee(tx, ctx, order.id, input.title ?? order.title, newAssignee);
    }
  }

  async start(tx: TenantTx, ctx: Ctx, order: Awaited<ReturnType<typeof lockOrder>>, date: string) {
    if (order.status !== 'open') throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    await expectNoPendingQuote(tx, order.id);
    await this.pastDay(tx, ctx, date);
    await tx.maintOrder.update({
      where: { id: order.id },
      data: { status: 'in_progress', startedOn: toDate(date) },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.start', 'maint_order', order.id, { number: order.number });
    return { status: 'in_progress' as const };
  }

  /** `viewer` is checked against the locked order by `allow`. */
  async finish(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: FinishInput,
    allow: (order: Awaited<ReturnType<typeof lockOrder>>) => void,
  ) {
    const { order, plan } = await this.lockWithPlan(tx, id);
    allow(order);
    if (!isOpen(order.status)) throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    await expectNoPendingQuote(tx, order.id);
    await this.pastDay(tx, ctx, input.date);
    const date = toDate(input.date);
    if (order.startedOn && date < order.startedOn) {
      throw new BadRequestException({ code: 'DATE_BEFORE_START' });
    }
    let { downTo } = order;
    if (input.downTo) downTo = this.moment(input.downTo);
    else if (order.downFrom) downTo ??= new Date();
    this.checkDowntime(order.downFrom, downTo);
    const costs = await this.rounded(tx, ctx, input);
    await tx.maintOrder.update({
      where: { id },
      data: {
        status: 'done',
        startedOn: order.startedOn ?? date,
        finishedOn: date,
        downTo,
        workDone: input.workDone,
        vendor: input.vendor,
        ...costs,
      },
      select: { id: true },
    });
    if (plan) await this.plans.advance(tx, plan, order, input.date, true);
    await audit(tx, ctx, 'order.finish', 'maint_order', id, { number: order.number });
    return { status: 'done' as const };
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason?: string) {
    const { order, plan } = await this.lockWithPlan(tx, id);
    if (!isOpen(order.status)) throw new ConflictException({ code: 'ORDER_NOT_OPEN' });
    if (await tx.maintPartIssue.count({ where: { orderId: id, returnedOn: null } })) {
      throw new ConflictException({ code: 'ORDER_HAS_PARTS' });
    }
    await tx.maintOrder.update({
      where: { id },
      data: {
        status: 'cancelled',
        downTo: order.downFrom ? (order.downTo ?? new Date()) : null,
        closeReason: reason ?? null,
      },
      select: { id: true },
    });
    // The occurrence is skipped.
    if (plan) await this.plans.advance(tx, plan, order, await today(tx, ctx.tenantId), false);
    await audit(tx, ctx, 'order.cancel', 'maint_order', id, { number: order.number });
    return { status: 'cancelled' as const };
  }

  async reopen(tx: TenantTx, ctx: Ctx, id: string) {
    const { order, plan } = await this.lockWithPlan(tx, id);
    if (order.status !== 'done') throw new ConflictException({ code: 'ORDER_NOT_DONE' });
    // The invoice states what was used; take it back first.
    if ((await liveInvoices(tx, [order.invoiceId])).size) {
      throw new ConflictException({ code: 'ORDER_INVOICED' });
    }
    if (plan && (await openOrder(tx, plan.id))) {
      throw new ConflictException({ code: 'PLAN_HAS_OPEN_ORDER' });
    }
    await tx.$executeRaw`
      SELECT 1 FROM maint_equipment WHERE id = ${order.equipmentId}::uuid FOR SHARE`;
    const { isActive } = await tx.maintEquipment.findUniqueOrThrow({
      where: { id: order.equipmentId },
      select: { isActive: true },
    });
    if (!isActive) throw new ConflictException({ code: 'EQUIPMENT_INACTIVE' });
    await tx.maintOrder.update({
      where: { id },
      // Its old time may have been given to someone else since.
      data: { status: 'in_progress', finishedOn: null, visitAt: null, visitMinutes: null },
      select: { id: true },
    });
    // What the customer signed for is about to change.
    await tx.maintSignature.deleteMany({ where: { orderId: id } });
    await audit(tx, ctx, 'order.reopen', 'maint_order', id, { number: order.number });
    return { status: 'in_progress' as const };
  }

  // ---------- internals ----------

  /** The plan is locked before its order, here as where orders are raised. */
  private async lockWithPlan(tx: TenantTx, id: string) {
    const found = await tx.maintOrder.findUnique({ where: { id }, select: { planId: true } });
    if (!found) throw notFound();
    const plan = found.planId ? await lockPlan(tx, found.planId) : null;
    return { order: await lockOrder(tx, id), plan };
  }

  private async pastDay(tx: TenantTx, ctx: Ctx, date: string): Promise<void> {
    toDate(date);
    if (date > (await today(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'FUTURE_DATE' });
    }
  }

  private moment(value: string): Date {
    const at = new Date(value);
    const now = Date.now();
    // A minute of grace for a browser whose clock runs ahead; it is stored as now.
    if (at.getTime() > now + 60_000) throw new BadRequestException({ code: 'FUTURE_DATE' });
    return at.getTime() > now ? new Date(now) : at;
  }

  private checkDowntime(from: Date | null, to: Date | null): void {
    if (to && (!from || to < from)) throw new BadRequestException({ code: 'DOWNTIME_INVALID' });
  }

  private async rounded(
    tx: TenantTx,
    ctx: Ctx,
    input: { labourCost?: string; externalCost?: string },
  ) {
    const currency = await currencyOf(tx, ctx.tenantId);
    const round = (v: string | undefined) =>
      v === undefined ? undefined : roundToCurrency(v, currency);
    return { labourCost: round(input.labourCost), externalCost: round(input.externalCost) };
  }

  private async tellAssignee(
    tx: TenantTx,
    ctx: Ctx,
    orderId: string,
    title: string,
    assigneeId: string,
  ): Promise<void> {
    if (assigneeId === ctx.userId) return;
    await this.notify.notify(tx, ctx.tenantId, [assigneeId], {
      kind: 'maintenance.assigned',
      titleAr: `أُسند إليك أمر صيانة: ${title}`,
      titleEn: `A maintenance order was assigned to you: ${title}`,
      link: `/maintenance/orders/${orderId}`,
    });
  }
}
