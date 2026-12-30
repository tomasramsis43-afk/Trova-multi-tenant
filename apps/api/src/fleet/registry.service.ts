// The company's vehicles and drivers.
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { requireExact } from '../real-estate/common.js';
import { expectBranch, isDuplicate, type Ctx } from '../restaurant/common.js';
import { audit, findVehicle, isoOrNull, requireBranch } from './common.js';
import { blockedVehicles, dueState } from './upkeep.service.js';
import { companyDay } from '../clinic/common.js';

export interface VehicleInput {
  branchId: string;
  plate: string;
  name: string;
  year?: number | null;
  odometer?: number;
  dailyRate?: string | null;
  weeklyRate?: string | null;
  monthlyRate?: string | null;
  lateHourRate?: string | null;
  registrationExpiry?: string | null;
  insuranceExpiry?: string | null;
  inspectionExpiry?: string | null;
  notes?: string | null;
}
export type VehiclePatch = Partial<Omit<VehicleInput, 'branchId'>> & {
  status?: 'active' | 'out_of_service';
};
export interface DriverInput {
  branchId: string;
  name: string;
  phone?: string | null;
  licenseNumber?: string | null;
  licenseExpiry?: string | null;
}
export type DriverPatch = Partial<Omit<DriverInput, 'branchId'>> & { isActive?: boolean };

/** Undefined leaves a date as it is; null clears it. */
const optionalDate = (v: string | null | undefined) =>
  v === undefined ? undefined : v === null ? null : toDate(v);

@Injectable()
export class FleetRegistryService {
  async vehicles(tx: TenantTx, ctx: Ctx, scope: BranchScope) {
    const rows = await tx.flVehicle.findMany({
      where: branchWhere(scope),
      orderBy: [{ status: 'asc' }, { plate: 'asc' }],
      take: 1000,
    });
    const onRoad = new Set(
      (
        await tx.flTrip.findMany({
          where: { status: 'started', vehicleId: { in: rows.map((v) => v.id) } },
          select: { vehicleId: true },
        })
      ).map((t) => t.vehicleId),
    );
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const ids = rows.map((v) => v.id);
    const plans = await tx.flServicePlan.findMany({
      where: { vehicleId: { in: ids }, isActive: true },
    });
    const inService = await blockedVehicles(tx, ids, today, new Date(today.getTime() + 86_400_000));
    return rows.map((v) => ({
      serviceDue: plans.some(
        (p) => p.vehicleId === v.id && dueState(p, v.odometer, today).due === 'due',
      ),
      inService: inService.has(v.id),
      id: v.id,
      branchId: v.branchId,
      plate: v.plate,
      name: v.name,
      year: v.year,
      odometer: v.odometer,
      dailyRate: v.dailyRate?.toFixed() ?? null,
      weeklyRate: v.weeklyRate?.toFixed() ?? null,
      monthlyRate: v.monthlyRate?.toFixed() ?? null,
      lateHourRate: v.lateHourRate?.toFixed() ?? null,
      status: v.status,
      onRoad: onRoad.has(v.id),
      registrationExpiry: isoOrNull(v.registrationExpiry),
      insuranceExpiry: isoOrNull(v.insuranceExpiry),
      inspectionExpiry: isoOrNull(v.inspectionExpiry),
      notes: v.notes,
    }));
  }

  async createVehicle(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: VehicleInput) {
    await expectBranch(tx, input.branchId);
    requireBranch(scope, input.branchId, 'BRANCH_NOT_FOUND');
    for (const v of [input.dailyRate, input.weeklyRate, input.monthlyRate, input.lateHourRate]) {
      if (v) await requireExact(tx, v);
    }
    try {
      const vehicle = await tx.flVehicle.create({
        data: {
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          plate: input.plate,
          name: input.name,
          year: input.year ?? null,
          odometer: input.odometer ?? 0,
          dailyRate: input.dailyRate ?? null,
          weeklyRate: input.weeklyRate ?? null,
          monthlyRate: input.monthlyRate ?? null,
          lateHourRate: input.lateHourRate ?? null,
          registrationExpiry: optionalDate(input.registrationExpiry),
          insuranceExpiry: optionalDate(input.insuranceExpiry),
          inspectionExpiry: optionalDate(input.inspectionExpiry),
          notes: input.notes ?? null,
        },
        select: { id: true },
      });
      await audit(tx, ctx, 'vehicle.create', 'fl_vehicle', vehicle.id, { plate: input.plate });
      return vehicle;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PLATE_EXISTS' });
      throw err;
    }
  }

  async updateVehicle(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    patch: VehiclePatch,
  ): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM fl_vehicles WHERE id = ${id}::uuid FOR UPDATE`;
    const vehicle = await findVehicle(tx, scope, id);
    if (
      patch.status === 'out_of_service' &&
      (await tx.flTrip.count({ where: { vehicleId: id, status: 'started' } }))
    ) {
      throw new ConflictException({ code: 'VEHICLE_ON_ROAD' });
    }
    if (
      patch.status === 'out_of_service' &&
      (await tx.flRental.count({ where: { vehicleId: id, status: 'active' } }))
    ) {
      throw new ConflictException({ code: 'VEHICLE_RENTED' });
    }
    for (const v of [patch.dailyRate, patch.weeklyRate, patch.monthlyRate, patch.lateHourRate]) {
      if (v) await requireExact(tx, v);
    }
    try {
      await tx.flVehicle.update({
        where: { id },
        data: {
          plate: patch.plate,
          name: patch.name,
          year: patch.year,
          odometer: patch.odometer,
          dailyRate: patch.dailyRate,
          weeklyRate: patch.weeklyRate,
          monthlyRate: patch.monthlyRate,
          lateHourRate: patch.lateHourRate,
          status: patch.status,
          registrationExpiry: optionalDate(patch.registrationExpiry),
          insuranceExpiry: optionalDate(patch.insuranceExpiry),
          inspectionExpiry: optionalDate(patch.inspectionExpiry),
          notes: patch.notes,
        },
        select: { id: true },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PLATE_EXISTS' });
      throw err;
    }
    // A wrong reading is corrected here, so the old and new values are kept.
    await audit(tx, ctx, 'vehicle.update', 'fl_vehicle', id, {
      status: patch.status,
      ...(patch.odometer !== undefined && patch.odometer !== vehicle.odometer
        ? { odometer: { from: vehicle.odometer, to: patch.odometer } }
        : {}),
    });
  }

  async drivers(tx: TenantTx, scope: BranchScope) {
    const rows = await tx.flDriver.findMany({
      where: branchWhere(scope),
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      take: 1000,
    });
    return rows.map((d) => ({
      id: d.id,
      branchId: d.branchId,
      name: d.name,
      phone: d.phone,
      licenseNumber: d.licenseNumber,
      licenseExpiry: isoOrNull(d.licenseExpiry),
      isActive: d.isActive,
    }));
  }

  async createDriver(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: DriverInput) {
    await expectBranch(tx, input.branchId);
    requireBranch(scope, input.branchId, 'BRANCH_NOT_FOUND');
    const driver = await tx.flDriver.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        name: input.name,
        phone: input.phone ?? null,
        licenseNumber: input.licenseNumber ?? null,
        licenseExpiry: optionalDate(input.licenseExpiry),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'driver.create', 'fl_driver', driver.id);
    return driver;
  }

  async updateDriver(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    patch: DriverPatch,
  ): Promise<void> {
    const driver = await tx.flDriver.findUnique({ where: { id } });
    if (!driver) throw new NotFoundException({ code: 'DRIVER_NOT_FOUND' });
    requireBranch(scope, driver.branchId, 'DRIVER_NOT_FOUND');
    await tx.flDriver.update({
      where: { id },
      data: {
        name: patch.name,
        phone: patch.phone,
        licenseNumber: patch.licenseNumber,
        licenseExpiry: optionalDate(patch.licenseExpiry),
        isActive: patch.isActive,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'driver.update', 'fl_driver', id, { isActive: patch.isActive });
  }
}
