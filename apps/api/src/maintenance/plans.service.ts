import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { NotifyService } from '../notifications/notify.service.js';
import { expectMember, today } from '../projects/projects.service.js';
import { nextSalesNumber } from '../sales/posting.js';
import { activeMember, audit, people, type Ctx } from './common.js';
import { nextDue, type Unit } from './plan-dates.js';

export interface PlanInput {
  title?: string;
  instructions?: string | null;
  every?: number;
  unit?: Unit;
  startsOn?: string;
  leadDays?: number;
  fromCompletion?: boolean;
  assigneeId?: string | null;
  isActive?: boolean;
}

type Plan = Prisma.MaintPlanGetPayload<object>;

const rule = (p: Plan) => ({
  startsOn: fmt(p.startsOn),
  every: p.every,
  unit: p.unit,
  fromCompletion: p.fromCompletion,
});

export async function lockPlan(tx: TenantTx, id: string): Promise<Plan> {
  await tx.$executeRaw`SELECT 1 FROM maint_plans WHERE id = ${id}::uuid FOR UPDATE`;
  const plan = await tx.maintPlan.findUnique({ where: { id } });
  if (!plan) throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
  return plan;
}

export const openOrder = (tx: TenantTx, planId: string) =>
  tx.maintOrder.findFirst({
    where: { planId, status: { in: ['open', 'in_progress'] } },
    select: { id: true },
  });

/** Periodic plans and the preventive orders they turn into. */
@Injectable()
export class PlansService {
  constructor(private readonly notify: NotifyService) {}

  async list(tx: TenantTx, where: Prisma.MaintPlanWhereInput, limit?: number) {
    const plans = await tx.maintPlan.findMany({
      where,
      include: {
        equipment: { select: { id: true, code: true, name: true } },
        orders: { where: { status: { in: ['open', 'in_progress'] } }, select: { id: true } },
      },
      orderBy: [{ isActive: 'desc' }, { nextDue: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    const person = await people(
      tx,
      plans.map((p) => p.assigneeId),
    );
    return plans.map((p) => ({
      id: p.id,
      equipment: p.equipment,
      title: p.title,
      instructions: p.instructions,
      every: p.every,
      unit: p.unit,
      startsOn: fmt(p.startsOn),
      nextDue: fmt(p.nextDue),
      leadDays: p.leadDays,
      fromCompletion: p.fromCompletion,
      contractId: p.contractId,
      assignee: person(p.assigneeId),
      isActive: p.isActive,
      lastDoneOn: p.lastDoneOn ? fmt(p.lastDoneOn) : null,
      openOrderId: p.orders[0]?.id ?? null,
    }));
  }

  async create(
    tx: TenantTx,
    ctx: Ctx,
    input: PlanInput & {
      equipmentId: string;
      title: string;
      every: number;
      unit: Unit;
      startsOn: string;
    },
  ): Promise<{ id: string }> {
    if (!(await tx.maintEquipment.count({ where: { id: input.equipmentId } }))) {
      throw new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND' });
    }
    if (input.assigneeId) await expectMember(tx, input.assigneeId);
    const startsOn = toDate(input.startsOn);
    const plan = await tx.maintPlan.create({
      data: {
        ...input,
        startsOn,
        nextDue: startsOn,
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
      },
    });
    await audit(tx, ctx, 'plan.create', 'maint_plan', plan.id, { title: plan.title });
    await this.createDue(tx, ctx.tenantId, plan);
    return { id: plan.id };
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: PlanInput): Promise<void> {
    const old = await lockPlan(tx, id);
    // What a contract promised is changed by the contract; who goes and how early are not.
    if (
      old.contractId &&
      Object.keys(input).some((k) => !['assigneeId', 'instructions', 'leadDays'].includes(k))
    ) {
      throw new ConflictException({ code: 'PLAN_UNDER_CONTRACT' });
    }
    if (input.assigneeId && input.assigneeId !== old.assigneeId) {
      await expectMember(tx, input.assigneeId);
    }
    const { startsOn, ...fields } = input;
    const moved = startsOn !== undefined && startsOn !== fmt(old.startsOn);
    const respaced =
      (input.every !== undefined && input.every !== old.every) ||
      (input.unit !== undefined && input.unit !== old.unit);
    let next: Date | undefined;
    if (moved) {
      next = toDate(startsOn);
    } else if (respaced && old.lastDoneOn) {
      const done = fmt(old.lastDoneOn);
      const changed = { ...old, ...fields };
      next = toDate(nextDue(rule(changed), done, done));
    }
    const plan = await tx.maintPlan.update({
      where: { id },
      data: { ...fields, startsOn: moved ? toDate(startsOn) : undefined, nextDue: next },
    });
    await audit(tx, ctx, 'plan.update', 'maint_plan', id, { fields: Object.keys(input) });
    await this.createDue(tx, ctx.tenantId, plan);
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const plan = await lockPlan(tx, id);
    if (plan.contractId) throw new ConflictException({ code: 'PLAN_UNDER_CONTRACT' });
    if (await tx.maintOrder.count({ where: { planId: id } })) {
      throw new ConflictException({ code: 'PLAN_IN_USE' });
    }
    await tx.maintPlan.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'plan.delete', 'maint_plan', id, { title: plan.title });
  }

  /** The order for the coming date, whether or not it is near. */
  async orderNow(tx: TenantTx, ctx: Ctx, id: string): Promise<{ id: string }> {
    const plan = await lockPlan(tx, id);
    if (plan.endsOn && plan.nextDue > plan.endsOn) {
      throw new ConflictException({ code: 'CONTRACT_ENDED' });
    }
    if (!plan.isActive) throw new ConflictException({ code: 'PLAN_INACTIVE' });
    if (await openOrder(tx, id)) throw new ConflictException({ code: 'PLAN_HAS_OPEN_ORDER' });
    const equipment = await this.lockEquipment(tx, plan.equipmentId);
    if (!equipment.isActive) throw new ConflictException({ code: 'EQUIPMENT_INACTIVE' });
    if (!equipment.branch.isActive) throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    return this.generate(tx, ctx.tenantId, plan, equipment, ctx.userId);
  }

  /** The preventive order of a plan that has come due. Call with the plan locked or just written. */
  async createDue(tx: TenantTx, tenantId: string, plan: Plan): Promise<boolean> {
    if (!plan.isActive) return false;
    if (plan.endsOn && plan.nextDue > plan.endsOn) return false;
    const day = toDate(await today(tx, tenantId));
    if (addDays(plan.nextDue, -plan.leadDays) > day) return false;
    if (await openOrder(tx, plan.id)) return false;
    const equipment = await this.lockEquipment(tx, plan.equipmentId);
    if (!equipment.isActive || !equipment.branch.isActive) return false;
    // The plan's author answers for what it raises.
    await this.generate(tx, tenantId, plan, equipment, plan.createdBy);
    return true;
  }

  /**
   * Moves the plan on after an order of it closed. Says nothing when a later order of the plan
   * exists: closing an old one again must not move the calendar.
   */
  async advance(
    tx: TenantTx,
    plan: Plan,
    order: { createdAt: Date; planDue: Date | null },
    doneOn: string,
    done: boolean,
  ): Promise<void> {
    const later = { planId: plan.id, createdAt: { gt: order.createdAt } };
    if (await tx.maintOrder.count({ where: later })) return;
    const due = fmt(order.planDue!);
    // A skipped occurrence counts from the later of its date and today.
    // A contract owes every visit, so a late one does not swallow the next.
    const reference = plan.contractId ? due : done || doneOn > due ? doneOn : due;
    const next = toDate(nextDue(rule(plan), due, reference));
    await tx.maintPlan.update({
      where: { id: plan.id },
      data: {
        nextDue: next,
        lastDoneOn: done ? toDate(doneOn) : undefined,
        // A contract's visits stop with the contract.
        isActive: plan.endsOn && next > plan.endsOn ? false : undefined,
      },
      select: { id: true },
    });
  }

  private async lockEquipment(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM maint_equipment WHERE id = ${id}::uuid FOR SHARE`;
    return tx.maintEquipment.findUniqueOrThrow({
      where: { id },
      include: { branch: { select: { code: true, isActive: true } } },
    });
  }

  private async generate(
    tx: TenantTx,
    tenantId: string,
    plan: Plan,
    equipment: Awaited<ReturnType<PlansService['lockEquipment']>>,
    userId: string,
  ): Promise<{ id: string }> {
    const year = Number((await today(tx, tenantId)).slice(0, 4));
    const number = await nextSalesNumber(
      tx,
      tenantId,
      equipment.branchId,
      equipment.branch.code,
      'MNT',
      year,
    );
    const assigneeId = await activeMember(tx, plan.assigneeId, equipment.responsibleId);
    const order = await tx.maintOrder.create({
      data: {
        tenantId,
        number,
        kind: 'preventive',
        equipmentId: equipment.id,
        customerId: equipment.customerId,
        branchId: equipment.branchId,
        planId: plan.id,
        planDue: plan.nextDue,
        dueDate: plan.nextDue,
        title: plan.title,
        description: plan.instructions,
        assigneeId,
        reportedBy: plan.createdBy,
      },
      select: { id: true },
    });
    await audit(tx, { tenantId, userId }, 'order.create', 'maint_order', order.id, { number });
    await this.notify.notify(
      tx,
      tenantId,
      assigneeId ? [assigneeId] : await this.notify.owners(tx, tenantId),
      {
        kind: 'maintenance.plan_due',
        titleAr: `صيانة دورية مستحقة: ${plan.title}`,
        titleEn: `Periodic maintenance is due: ${plan.title}`,
        bodyAr: equipment.name,
        bodyEn: equipment.name,
        link: `/maintenance/orders/${order.id}`,
      },
    );
    return order;
  }
}
