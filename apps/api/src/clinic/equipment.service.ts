import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { audit, companyDay, type Ctx } from './common.js';
import { afterCheck } from './device-dates.js';
import { names } from './stay.service.js';

export type CheckKind = 'preventive' | 'calibration' | 'electrical';

export interface DeviceInput {
  name?: string;
  category?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  serial?: string | null;
  branchId?: string;
  place?: string | null;
  supplierId?: string | null;
  purchaseDate?: string | null;
  warrantyUntil?: string | null;
  assetId?: string | null;
  criticality?: 'low' | 'medium' | 'high';
}

export interface PlanInput {
  kind: CheckKind;
  intervalDays: number;
  nextDue: string;
}

const day = (d: Date | null) => (d ? fmt(d) : null);
const optionalDay = (v: string | null | undefined) =>
  v === undefined ? undefined : v === null ? null : toDate(v);

const data = (input: DeviceInput) => ({
  ...input,
  purchaseDate: optionalDay(input.purchaseDate),
  warrantyUntil: optionalDay(input.warrantyUntil),
});

const listInclude = {
  branch: { select: { nameAr: true } },
  plans: { where: { isActive: true }, orderBy: { nextDue: 'asc' } },
} satisfies Prisma.ClinicDeviceInclude;

const brief = (d: Prisma.ClinicDeviceGetPayload<{ include: typeof listInclude }>) => ({
  id: d.id,
  code: d.code,
  name: d.name,
  category: d.category,
  manufacturer: d.manufacturer,
  model: d.model,
  serial: d.serial,
  branchId: d.branchId,
  branch: d.branch.nameAr,
  place: d.place,
  criticality: d.criticality,
  status: d.status,
  plans: d.plans.map((p) => ({
    kind: p.kind,
    intervalDays: p.intervalDays,
    nextDue: fmt(p.nextDue),
    lastDone: day(p.lastDone),
  })),
});

/** The medical equipment register: the devices, their planned checks and what happened to them. */
@Injectable()
export class EquipmentService {
  async list(tx: TenantTx, tenantId: string, q: { q?: string; retired?: boolean }) {
    const contains = { contains: q.q ?? '', mode: 'insensitive' } as const;
    const rows = await tx.clinicDevice.findMany({
      where: {
        ...(q.retired ? {} : { status: { not: 'retired' } }),
        ...(q.q ? { OR: [{ name: contains }, { code: contains }, { serial: contains }] } : {}),
      },
      include: listInclude,
      orderBy: { code: 'asc' },
      take: 500,
    });
    return { today: await companyDay(tx, tenantId), devices: rows.map(brief) };
  }

  /** Checks late or due within the days asked, and the devices that are not working. */
  async due(tx: TenantTx, tenantId: string, within: number) {
    const today = await companyDay(tx, tenantId);
    const plans = await tx.clinicDevicePlan.findMany({
      where: {
        isActive: true,
        nextDue: { lte: addDays(toDate(today), within) },
        device: { status: { not: 'retired' } },
      },
      include: { device: { select: { id: true, code: true, name: true, place: true } } },
      orderBy: [{ nextDue: 'asc' }, { id: 'asc' }],
      take: 500,
    });
    const down = await tx.clinicDevice.findMany({
      where: { status: { in: ['out_of_order', 'under_repair'] } },
      select: { id: true, code: true, name: true, place: true, status: true },
      orderBy: { code: 'asc' },
    });
    return {
      today,
      checks: plans.map((p) => ({
        device: p.device,
        kind: p.kind,
        nextDue: fmt(p.nextDue),
        overdue: fmt(p.nextDue) < today,
      })),
      down,
    };
  }

  /** What the device form chooses from, without asking for accounting or purchasing rights. */
  async options(tx: TenantTx) {
    const [branches, suppliers, assets] = await Promise.all([
      tx.branch.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true },
        orderBy: { createdAt: 'asc' },
      }),
      tx.supplier.findMany({
        where: { isActive: true },
        select: { id: true, nameAr: true },
        orderBy: { nameAr: 'asc' },
      }),
      tx.asset.findMany({
        where: { status: 'active' },
        select: { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      }),
    ]);
    return { branches, suppliers, assets };
  }

  async get(tx: TenantTx, tenantId: string, id: string) {
    const d = await tx.clinicDevice.findUnique({
      where: { id },
      include: {
        ...listInclude,
        supplier: { select: { nameAr: true } },
        asset: { select: { code: true, name: true } },
        events: { orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 200 },
      },
    });
    if (!d) throw new NotFoundException({ code: 'DEVICE_NOT_FOUND' });
    const name = await names(
      tx,
      d.events.map((e) => e.createdBy),
    );
    return {
      ...brief(d),
      today: await companyDay(tx, tenantId),
      supplierId: d.supplierId,
      supplier: d.supplier?.nameAr ?? null,
      assetId: d.assetId,
      asset: d.asset ? `${d.asset.code} · ${d.asset.name}` : null,
      purchaseDate: day(d.purchaseDate),
      warrantyUntil: day(d.warrantyUntil),
      events: d.events.map((e) => ({
        id: e.id,
        kind: e.kind,
        checkKind: e.checkKind,
        passed: e.passed,
        date: fmt(e.date),
        doneBy: e.doneBy,
        notes: e.notes,
        recordedBy: name(e.createdBy),
      })),
    };
  }

  private async expectLinks(tx: TenantTx, input: DeviceInput): Promise<void> {
    if (input.branchId && !(await tx.branch.count({ where: { id: input.branchId } }))) {
      throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
    if (input.supplierId && !(await tx.supplier.count({ where: { id: input.supplierId } }))) {
      throw new BadRequestException({ code: 'SUPPLIER_NOT_FOUND' });
    }
    if (input.assetId && !(await tx.asset.count({ where: { id: input.assetId } }))) {
      throw new BadRequestException({ code: 'ASSET_NOT_FOUND' });
    }
  }

  async create(tx: TenantTx, ctx: Ctx, input: DeviceInput & { name: string; branchId: string }) {
    await this.expectLinks(tx, input);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_devices:${ctx.tenantId}`}, 0))`;
    const next = (await tx.clinicDevice.count()) + 1;
    const row = await tx.clinicDevice.create({
      data: {
        ...data(input),
        name: input.name,
        branchId: input.branchId,
        tenantId: ctx.tenantId,
        code: `MD-${String(next).padStart(5, '0')}`,
        createdBy: ctx.userId,
      },
      select: { id: true, code: true },
    });
    await audit(tx, ctx, 'device.create', 'clinic_device', row.id, { code: row.code });
    return row;
  }

  /** The device, locked: two records of it are taken one after the other. */
  private async locked(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_devices WHERE id = ${id}::uuid FOR UPDATE`;
    const d = await tx.clinicDevice.findUnique({ where: { id }, include: { plans: true } });
    if (!d) throw new NotFoundException({ code: 'DEVICE_NOT_FOUND' });
    return d;
  }

  private async inService(tx: TenantTx, id: string) {
    const d = await this.locked(tx, id);
    if (d.status === 'retired') throw new ConflictException({ code: 'DEVICE_RETIRED' });
    return d;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: DeviceInput): Promise<void> {
    await this.inService(tx, id);
    await this.expectLinks(tx, input);
    await tx.clinicDevice.update({ where: { id }, data: data(input) });
    await audit(tx, ctx, 'device.update', 'clinic_device', id);
  }

  /** The planned checks as given: one left out is switched off, its records stay. */
  async savePlans(tx: TenantTx, ctx: Ctx, id: string, plans: PlanInput[]): Promise<void> {
    const d = await this.inService(tx, id);
    for (const p of plans) {
      const values = { intervalDays: p.intervalDays, nextDue: toDate(p.nextDue), isActive: true };
      await tx.clinicDevicePlan.upsert({
        where: { tenantId_deviceId_kind: { tenantId: ctx.tenantId, deviceId: id, kind: p.kind } },
        create: { ...values, tenantId: ctx.tenantId, deviceId: id, kind: p.kind },
        update: values,
      });
    }
    const gone = d.plans.filter((old) => !plans.some((p) => p.kind === old.kind));
    await tx.clinicDevicePlan.updateMany({
      where: { id: { in: gone.map((p) => p.id) } },
      data: { isActive: false },
    });
    await audit(tx, ctx, 'device.plans', 'clinic_device', id);
  }

  private async expectPast(tx: TenantTx, ctx: Ctx, date: string): Promise<void> {
    if (date > (await companyDay(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    }
  }

  private event(
    tx: TenantTx,
    ctx: Ctx,
    deviceId: string,
    values: Omit<
      Prisma.ClinicDeviceEventUncheckedCreateInput,
      'tenantId' | 'deviceId' | 'createdBy'
    >,
  ) {
    return tx.clinicDeviceEvent.create({
      data: { ...values, tenantId: ctx.tenantId, deviceId, createdBy: ctx.userId },
      select: { id: true },
    });
  }

  async check(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: {
      kind: CheckKind;
      date: string;
      passed: boolean;
      doneBy: string;
      notes?: string | null;
    },
  ) {
    const d = await this.inService(tx, id);
    const plan = d.plans.find((p) => p.kind === input.kind && p.isActive);
    if (!plan) throw new BadRequestException({ code: 'DEVICE_NO_PLAN' });
    await this.expectPast(tx, ctx, input.date);
    const row = await this.event(tx, ctx, id, {
      kind: 'check',
      checkKind: input.kind,
      passed: input.passed,
      date: toDate(input.date),
      doneBy: input.doneBy,
      notes: input.notes ?? null,
    });
    const next = afterCheck(
      { nextDue: fmt(plan.nextDue), lastDone: day(plan.lastDone), intervalDays: plan.intervalDays },
      input.date,
      input.passed,
    );
    await tx.clinicDevicePlan.update({
      where: { id: plan.id },
      data: { nextDue: toDate(next.nextDue), lastDone: optionalDay(next.lastDone) },
    });
    if (!input.passed && d.status === 'working' && !(await this.answered(tx, plan, input.date))) {
      await tx.clinicDevice.update({ where: { id }, data: { status: 'out_of_order' } });
    }
    await audit(tx, ctx, 'device.check', 'clinic_device', id, { passed: input.passed });
    return { id: row.id };
  }

  /** A failure entered late that a later pass of the same check or a repair already answered. */
  private async answered(
    tx: TenantTx,
    plan: { deviceId: string; lastDone: Date | null },
    date: string,
  ): Promise<boolean> {
    if (plan.lastDone && date < fmt(plan.lastDone)) return true;
    const repair = await tx.clinicDeviceEvent.findFirst({
      where: { deviceId: plan.deviceId, kind: 'repaired' },
      orderBy: { date: 'desc' },
      select: { date: true },
    });
    return !!repair && date < fmt(repair.date);
  }

  /** Anyone on the staff: the device is out of order until its repair is recorded. */
  async fault(tx: TenantTx, ctx: Ctx, id: string, notes: string): Promise<void> {
    const d = await this.inService(tx, id);
    await this.event(tx, ctx, id, {
      kind: 'fault',
      date: toDate(await companyDay(tx, ctx.tenantId)),
      notes,
    });
    if (d.status === 'working') {
      await tx.clinicDevice.update({ where: { id }, data: { status: 'out_of_order' } });
    }
    await audit(tx, ctx, 'device.fault', 'clinic_device', id);
  }

  async repairStart(tx: TenantTx, ctx: Ctx, id: string, doneBy: string): Promise<void> {
    const d = await this.inService(tx, id);
    if (d.status !== 'out_of_order') {
      throw new ConflictException({ code: 'DEVICE_STATUS', status: d.status });
    }
    await this.event(tx, ctx, id, {
      kind: 'repair_start',
      date: toDate(await companyDay(tx, ctx.tenantId)),
      doneBy,
    });
    await tx.clinicDevice.update({ where: { id }, data: { status: 'under_repair' } });
    await audit(tx, ctx, 'device.repair_start', 'clinic_device', id);
  }

  async repaired(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { date: string; doneBy: string; notes: string },
  ): Promise<void> {
    const d = await this.inService(tx, id);
    if (d.status === 'working') {
      throw new ConflictException({ code: 'DEVICE_STATUS', status: d.status });
    }
    await this.expectPast(tx, ctx, input.date);
    await this.event(tx, ctx, id, {
      kind: 'repaired',
      date: toDate(input.date),
      doneBy: input.doneBy,
      notes: input.notes,
    });
    await tx.clinicDevice.update({ where: { id }, data: { status: 'working' } });
    await audit(tx, ctx, 'device.repaired', 'clinic_device', id);
  }

  async retire(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.inService(tx, id);
    await this.event(tx, ctx, id, {
      kind: 'retired',
      date: toDate(await companyDay(tx, ctx.tenantId)),
      notes: reason,
    });
    await tx.clinicDevice.update({ where: { id }, data: { status: 'retired' } });
    await audit(tx, ctx, 'device.retire', 'clinic_device', id);
  }
}
