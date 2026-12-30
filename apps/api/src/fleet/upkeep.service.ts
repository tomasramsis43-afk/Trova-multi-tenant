// Service due by kilometres or months, and the days a car is in the workshop.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import type { Ctx } from '../restaurant/common.js';
import { audit, findVehicle, iso } from './common.js';

/** How far ahead a service counts as coming soon. */
const SOON_KM = 500;
const SOON_DAYS = 14;

export interface PlanInput {
  name: string;
  everyKm?: number | null;
  everyMonths?: number | null;
  lastKm?: number;
  lastDate?: string;
}
export interface BlockInput {
  fromDate: string;
  untilDate: string;
  reason: string;
}

export function addMonths(date: Date, months: number): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(date.getUTCDate(), last));
  return d;
}

export type Due = 'due' | 'soon' | 'ok';

export function dueState(
  plan: { everyKm: number | null; everyMonths: number | null; lastKm: number; lastDate: Date },
  odometer: number,
  today: Date,
): { due: Due; nextKm: number | null; nextDate: string | null } {
  const nextKm = plan.everyKm ? plan.lastKm + plan.everyKm : null;
  const nextDate = plan.everyMonths ? addMonths(plan.lastDate, plan.everyMonths) : null;
  const days = nextDate ? Math.round((nextDate.getTime() - today.getTime()) / 86_400_000) : null;
  const due: Due =
    (nextKm !== null && odometer >= nextKm) || (days !== null && days <= 0)
      ? 'due'
      : (nextKm !== null && nextKm - odometer <= SOON_KM) || (days !== null && days <= SOON_DAYS)
        ? 'soon'
        : 'ok';
  return { due, nextKm, nextDate: nextDate ? iso(nextDate) : null };
}

/** Workshop days that touch [start, end): the block's last day is still a day out of use. */
export async function blockedVehicles(
  tx: TenantTx,
  vehicleIds: string[],
  start: Date,
  end: Date,
): Promise<Set<string>> {
  const rows = await tx.flVehicleBlock.findMany({
    where: {
      vehicleId: { in: vehicleIds },
      cancelled: false,
      fromDate: { lt: end },
      untilDate: { gte: start },
    },
    select: { vehicleId: true },
  });
  return new Set(rows.map((r) => r.vehicleId));
}

export async function expectNotInService(tx: TenantTx, vehicleId: string, day: Date) {
  const next = new Date(day.getTime() + 86_400_000);
  if ((await blockedVehicles(tx, [vehicleId], day, next)).size) {
    throw new ConflictException({ code: 'VEHICLE_IN_SERVICE' });
  }
}

@Injectable()
export class FleetUpkeepService {
  private async today(tx: TenantTx, ctx: Ctx): Promise<Date> {
    return toDate(await companyDay(tx, ctx.tenantId));
  }

  private async lockVehicle(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${id}::uuid FOR UPDATE`;
    return findVehicle(tx, scope, id);
  }

  async get(tx: TenantTx, ctx: Ctx, scope: BranchScope, vehicleId: string) {
    const vehicle = await findVehicle(tx, scope, vehicleId);
    const today = await this.today(tx, ctx);
    const [plans, blocks] = await Promise.all([
      tx.flServicePlan.findMany({
        where: { vehicleId, isActive: true },
        orderBy: { createdAt: 'asc' },
      }),
      tx.flVehicleBlock.findMany({
        where: { vehicleId, cancelled: false, untilDate: { gte: today } },
        orderBy: { fromDate: 'asc' },
      }),
    ]);
    return {
      plans: plans.map((p) => ({
        id: p.id,
        name: p.name,
        everyKm: p.everyKm,
        everyMonths: p.everyMonths,
        lastKm: p.lastKm,
        lastDate: iso(p.lastDate),
        ...dueState(p, vehicle.odometer, today),
      })),
      blocks: blocks.map((b) => ({
        id: b.id,
        fromDate: iso(b.fromDate),
        untilDate: iso(b.untilDate),
        reason: b.reason,
      })),
    };
  }

  async addPlan(tx: TenantTx, ctx: Ctx, scope: BranchScope, vehicleId: string, input: PlanInput) {
    const vehicle = await this.lockVehicle(tx, scope, vehicleId);
    if (!input.everyKm && !input.everyMonths) {
      throw new BadRequestException({ code: 'PLAN_INTERVAL_MISSING' });
    }
    const today = await this.today(tx, ctx);
    const lastDate = input.lastDate ? toDate(input.lastDate) : today;
    if (lastDate > today) throw new BadRequestException({ code: 'DATES_INVALID' });
    if ((input.lastKm ?? 0) > vehicle.odometer) {
      throw new BadRequestException({ code: 'ODOMETER_AHEAD' });
    }
    const plan = await tx.flServicePlan.create({
      data: {
        tenantId: ctx.tenantId,
        vehicleId,
        name: input.name,
        everyKm: input.everyKm ?? null,
        everyMonths: input.everyMonths ?? null,
        lastKm: input.lastKm ?? vehicle.odometer,
        lastDate,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'plan.create', 'fl_service_plan', plan.id, { name: input.name });
    return plan;
  }

  private async plan(tx: TenantTx, scope: BranchScope, id: string) {
    const found = await tx.flServicePlan.findUnique({ where: { id } });
    if (!found) throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
    await this.lockVehicle(tx, scope, found.vehicleId);
    // Read again once the car is held: another desk may have just recorded it.
    const plan = await tx.flServicePlan.findUniqueOrThrow({ where: { id } });
    if (!plan.isActive) throw new NotFoundException({ code: 'PLAN_NOT_FOUND' });
    return plan;
  }

  /** The service was done: the next one is counted from here. */
  async done(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: { date: string; odometer: number },
  ): Promise<void> {
    const plan = await this.plan(tx, scope, id);
    const date = toDate(input.date);
    if (date > (await this.today(tx, ctx)) || date < plan.lastDate) {
      throw new BadRequestException({ code: 'DATES_INVALID' });
    }
    if (input.odometer < plan.lastKm) {
      throw new BadRequestException({ code: 'ODOMETER_BACKWARDS' });
    }
    await tx.flServicePlan.update({
      where: { id },
      data: { lastDate: date, lastKm: input.odometer },
      select: { id: true },
    });
    const vehicle = await tx.flVehicle.findUniqueOrThrow({ where: { id: plan.vehicleId } });
    if (input.odometer > vehicle.odometer) {
      await tx.flVehicle.update({
        where: { id: vehicle.id },
        data: { odometer: input.odometer },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'plan.done', 'fl_service_plan', id, {
      date: input.date,
      odometer: input.odometer,
    });
  }

  async stopPlan(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string): Promise<void> {
    await this.plan(tx, scope, id);
    await tx.flServicePlan.update({
      where: { id },
      data: { isActive: false },
      select: { id: true },
    });
    await audit(tx, ctx, 'plan.stop', 'fl_service_plan', id);
  }

  /** Days out of use. Refused over a booking, a rental or a trip: those are moved first. */
  async addBlock(tx: TenantTx, ctx: Ctx, scope: BranchScope, vehicleId: string, input: BlockInput) {
    await this.lockVehicle(tx, scope, vehicleId);
    const from = toDate(input.fromDate);
    const until = toDate(input.untilDate);
    const today = await this.today(tx, ctx);
    if (until < from || until < today) throw new BadRequestException({ code: 'DATES_INVALID' });
    const rentals = await tx.flRental.findMany({
      where: { vehicleId, status: { in: ['booked', 'active'] }, startDate: { lte: until } },
      select: { status: true, endDate: true },
    });
    // A car not yet back still holds today.
    const held = rentals.some(
      (r) => r.endDate > from || (r.status === 'active' && r.endDate <= today && from <= today),
    );
    const trips = await tx.flTrip.count({
      where: {
        vehicleId,
        OR: [
          { status: 'planned', tripDate: { gte: from, lte: until } },
          // A truck on the road is not in the workshop, whenever it left.
          ...(from <= today
            ? [{ status: 'started' }]
            : [{ status: 'started', tripDate: { gte: from, lte: until } }]),
        ],
      },
    });
    if (held || trips) throw new ConflictException({ code: 'VEHICLE_TAKEN' });
    const block = await tx.flVehicleBlock.create({
      data: {
        tenantId: ctx.tenantId,
        vehicleId,
        fromDate: from,
        untilDate: until,
        reason: input.reason,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'block.create', 'fl_vehicle_block', block.id, {
      from: input.fromDate,
      until: input.untilDate,
    });
    return block;
  }

  async cancelBlock(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string): Promise<void> {
    const block = await tx.flVehicleBlock.findUnique({ where: { id } });
    if (!block || block.cancelled) throw new NotFoundException({ code: 'BLOCK_NOT_FOUND' });
    await this.lockVehicle(tx, scope, block.vehicleId);
    await tx.flVehicleBlock.update({
      where: { id },
      data: { cancelled: true },
      select: { id: true },
    });
    await audit(tx, ctx, 'block.cancel', 'fl_vehicle_block', id);
  }
}
