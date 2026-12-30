import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { expectMember, today } from '../projects/projects.service.js';
import { expectBranch } from '../restaurant/common.js';
import { audit, people, type Ctx } from './common.js';
import { runsOnOrAfter } from './coverage.js';
import { downtimeHours, orderCosts } from './orders.service.js';
import { PlansService } from './plans.service.js';
import { loginName } from '../auth/staff.js';

export interface EquipmentInput {
  meterUnit?: 'km' | 'hour' | null;
  name?: string;
  code?: string;
  category?: string | null;
  branchId?: string;
  location?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  serialNo?: string | null;
  purchasedOn?: string | null;
  warrantyUntil?: string | null;
  assetId?: string | null;
  customerId?: string | null;
  responsibleId?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

const OPEN = { status: { in: ['open', 'in_progress'] } } satisfies Prisma.MaintOrderWhereInput;

const listInclude = {
  branch: { select: { id: true, nameAr: true } },
  orders: { where: OPEN, select: { downFrom: true, downTo: true } },
  plans: { where: { isActive: true }, select: { nextDue: true }, orderBy: { nextDue: 'asc' } },
} satisfies Prisma.MaintEquipmentInclude;

type Row = Prisma.MaintEquipmentGetPayload<{ include: typeof listInclude }>;

const isDown = (orders: { downFrom: Date | null; downTo: Date | null }[]) =>
  orders.some((o) => o.downFrom !== null && o.downTo === null);

const row = (e: Row) => ({
  id: e.id,
  code: e.code,
  name: e.name,
  category: e.category,
  location: e.location,
  branch: { id: e.branch.id, name: e.branch.nameAr },
  isActive: e.isActive,
  isDown: isDown(e.orders),
  openOrders: e.orders.length,
  nextDue: e.plans[0] ? fmt(e.plans[0].nextDue) : null,
});

const dateOrNull = (v: string | null | undefined) =>
  v === undefined ? undefined : v === null ? null : toDate(v);

const notFound = () => new NotFoundException({ code: 'EQUIPMENT_NOT_FOUND' });

/** The register of the company's own equipment. */
@Injectable()
export class EquipmentService {
  constructor(private readonly plans: PlansService) {}

  /** What the forms choose from. People and warehouses are for those who may use them. */
  async options(tx: TenantTx, may: { people: boolean; parts: boolean }) {
    const equipment = await tx.maintEquipment.findMany({
      where: { isActive: true },
      select: {
        id: true,
        code: true,
        name: true,
        location: true,
        branchId: true,
        isActive: true,
        serialNo: true,
        customerId: true,
        meterUnit: true,
        orders: { where: OPEN, select: { downFrom: true, downTo: true } },
      },
      orderBy: { code: 'asc' },
    });
    const members = may.people
      ? await tx.membership.findMany({
          where: { status: 'active', expiresAt: null },
          select: { user: { select: { id: true, email: true } } },
          orderBy: { user: { email: 'asc' } },
        })
      : [];
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    const warehouses = may.parts
      ? await tx.warehouse.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true },
          orderBy: { code: 'asc' },
        })
      : [];
    const customers = may.people
      ? await tx.customer.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true },
          orderBy: { code: 'asc' },
          take: 2000,
        })
      : [];
    const categories = await tx.maintEquipment.findMany({
      where: { category: { not: null } },
      select: { category: true },
      distinct: ['category'],
      orderBy: { category: 'asc' },
    });
    return {
      equipment: equipment.map(({ orders, customerId, ...e }) => ({
        ...e,
        isDown: isDown(orders),
        hasOpenOrder: orders.length > 0,
        serialNo: may.people ? e.serialNo : null,
        // Whose it is matters only to those who take devices in or plan the work.
        customerId: may.people ? customerId : null,
      })),
      people: members.map((m) => ({ userId: m.user.id, email: loginName(m.user.email) })),
      branches: branches.map((b) => ({ id: b.id, name: b.nameAr })),
      warehouses: warehouses.map((w) => ({ id: w.id, name: w.nameAr })),
      canUseParts: may.parts,
      customers,
      categories: categories.map((c) => c.category!),
    };
  }

  /** Stock items a plan may name as the parts it replaces. */
  partChoices(tx: TenantTx, q: string) {
    const contains = { contains: q, mode: 'insensitive' } as const;
    return tx.item.findMany({
      where: { isStocked: true, isActive: true, OR: [{ sku: contains }, { nameAr: contains }] },
      select: { id: true, sku: true, nameAr: true, baseUnit: true },
      orderBy: { sku: 'asc' },
      take: 20,
    });
  }

  assetOptions(tx: TenantTx) {
    return tx.asset.findMany({
      where: { status: 'active' },
      select: { id: true, code: true, name: true },
      orderBy: { code: 'asc' },
    });
  }

  async list(tx: TenantTx, q: { q?: string; active?: boolean; limit: number }) {
    const contains = { contains: q.q ?? '', mode: 'insensitive' } as const;
    const rows = await tx.maintEquipment.findMany({
      where: {
        isActive: q.active,
        ...(q.q
          ? {
              OR: [
                { code: contains },
                { name: contains },
                { serialNo: contains },
                { location: contains },
              ],
            }
          : {}),
      },
      include: listInclude,
      orderBy: { code: 'asc' },
      take: q.limit,
    });
    return rows.map(row);
  }

  async get(tx: TenantTx, seeCosts: boolean, id: string) {
    const e = await tx.maintEquipment.findUnique({ where: { id }, include: listInclude });
    if (!e) throw notFound();
    const asset = e.assetId
      ? await tx.asset.findUnique({
          where: { id: e.assetId },
          select: { id: true, code: true, name: true },
        })
      : null;
    const person = await people(tx, [e.responsibleId]);
    const customer = e.customerId
      ? await tx.customer.findUnique({
          where: { id: e.customerId },
          select: { id: true, nameAr: true },
        })
      : null;
    const orders = await tx.maintOrder.findMany({
      where: { equipmentId: id, status: { not: 'cancelled' } },
      select: {
        kind: true,
        status: true,
        downFrom: true,
        downTo: true,
        labourCost: true,
        externalCost: true,
        issues: { select: { cost: true, returnedCost: true } },
      },
    });
    const costs = orders.map(orderCosts);
    const sum = (key: 'parts' | 'labour' | 'external' | 'total') =>
      seeCosts ? add('0', ...costs.map((c) => c[key])) : null;
    const day = (d: Date | null) => (d ? fmt(d) : null);
    return {
      ...row(e),
      manufacturer: e.manufacturer,
      model: e.model,
      serialNo: e.serialNo,
      purchasedOn: day(e.purchasedOn),
      warrantyUntil: day(e.warrantyUntil),
      asset,
      customer,
      responsible: person(e.responsibleId),
      notes: e.notes,
      meter: e.meterUnit
        ? {
            unit: e.meterUnit,
            value: e.meterValue?.toFixed() ?? null,
            on: day(e.meterOn),
          }
        : null,
      plans: await this.plans.list(tx, { equipmentId: id }),
      totals: {
        orders: orders.filter((o) => o.status === 'done').length,
        breakdowns: orders.filter((o) => o.kind === 'corrective').length,
        downtimeHours: downtimeHours(orders),
        partsCost: sum('parts'),
        labourCost: sum('labour'),
        externalCost: sum('external'),
        totalCost: sum('total'),
      },
    };
  }

  async create(
    tx: TenantTx,
    ctx: Ctx,
    input: EquipmentInput & { name: string; branchId: string },
  ): Promise<{ id: string }> {
    await expectBranch(tx, input.branchId);
    if (input.assetId) await this.expectAsset(tx, input.assetId);
    if (input.customerId) await this.expectCustomer(tx, input.customerId);
    if (input.responsibleId) await expectMember(tx, input.responsibleId);
    await this.lockCodes(tx, ctx.tenantId);
    if (input.code) await this.expectFreeCode(tx, input.code);
    const { code = await this.nextCode(tx), purchasedOn, warrantyUntil, ...fields } = input;
    const created = await tx.maintEquipment.create({
      data: {
        ...fields,
        code,
        purchasedOn: dateOrNull(purchasedOn),
        warrantyUntil: dateOrNull(warrantyUntil),
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'equipment.create', 'maint_equipment', created.id, { code });
    return created;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: EquipmentInput): Promise<void> {
    if (input.code !== undefined) await this.lockCodes(tx, ctx.tenantId);
    const plans = await this.lockPlans(tx, id);
    // Plans first, as where orders are raised from them.
    await tx.$executeRaw`SELECT 1 FROM maint_equipment WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    const old = await tx.maintEquipment.findUnique({ where: { id } });
    if (!old) throw notFound();
    if (input.branchId && input.branchId !== old.branchId) await expectBranch(tx, input.branchId);
    if (input.assetId && input.assetId !== old.assetId) await this.expectAsset(tx, input.assetId);
    if (input.customerId && input.customerId !== old.customerId) {
      await this.expectCustomer(tx, input.customerId);
    }
    if (input.responsibleId && input.responsibleId !== old.responsibleId) {
      await expectMember(tx, input.responsibleId);
    }
    if (input.code && input.code !== old.code) await this.expectFreeCode(tx, input.code);
    // A plan counting kilometres cannot be left counting hours, or nothing.
    if (
      input.meterUnit !== undefined &&
      input.meterUnit !== old.meterUnit &&
      (await tx.maintPlan.count({ where: { equipmentId: id, meterEvery: { not: null } } }))
    ) {
      throw new ConflictException({ code: 'METER_IN_USE' });
    }
    // Asked after the device is locked, so a contract being written now is seen.
    if (
      input.customerId !== undefined &&
      input.customerId !== old.customerId &&
      (await tx.maintContract.count({
        where: {
          plans: { some: { equipmentId: id } },
          ...runsOnOrAfter(toDate(await today(tx, ctx.tenantId))),
        },
      }))
    ) {
      throw new ConflictException({ code: 'EQUIPMENT_UNDER_CONTRACT' });
    }
    if (
      input.isActive === false &&
      (await tx.maintOrder.count({ where: { equipmentId: id, ...OPEN } }))
    ) {
      throw new ConflictException({ code: 'EQUIPMENT_HAS_OPEN_ORDERS' });
    }
    const { purchasedOn, warrantyUntil, ...fields } = input;
    // Another unit, another count.
    const reset =
      input.meterUnit !== undefined && input.meterUnit !== old.meterUnit
        ? { meterValue: null, meterOn: null }
        : {};
    await tx.maintEquipment.update({
      where: { id },
      data: {
        ...fields,
        ...reset,
        purchasedOn: dateOrNull(purchasedOn),
        warrantyUntil: dateOrNull(warrantyUntil),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'equipment.update', 'maint_equipment', id, {
      fields: Object.keys(input),
    });
    if (input.isActive && !old.isActive) {
      for (const plan of plans) await this.plans.createDue(tx, ctx.tenantId, plan);
    }
  }

  /** Only equipment nothing was ever done to goes away, and its plans with it. */
  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.lockPlans(tx, id);
    await tx.$executeRaw`SELECT 1 FROM maint_equipment WHERE id = ${id}::uuid FOR UPDATE`;
    const old = await tx.maintEquipment.findUnique({ where: { id }, select: { code: true } });
    if (!old) throw notFound();
    if (await tx.maintOrder.count({ where: { equipmentId: id } })) {
      throw new ConflictException({ code: 'EQUIPMENT_IN_USE' });
    }
    if (await tx.maintPlan.count({ where: { equipmentId: id, contractId: { not: null } } })) {
      throw new ConflictException({ code: 'EQUIPMENT_UNDER_CONTRACT' });
    }
    if (await tx.mfgWorkCentre.count({ where: { equipmentId: id } })) {
      throw new ConflictException({ code: 'EQUIPMENT_AT_WORK_CENTRE' });
    }
    await tx.maintPlan.deleteMany({ where: { equipmentId: id } });
    await tx.maintEquipment.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'equipment.delete', 'maint_equipment', id, { code: old.code });
  }

  // ---------- internals ----------

  private async lockPlans(tx: TenantTx, equipmentId: string) {
    await tx.$executeRaw`
      SELECT 1 FROM maint_plans WHERE equipment_id = ${equipmentId}::uuid ORDER BY id FOR UPDATE`;
    return tx.maintPlan.findMany({ where: { equipmentId }, orderBy: { id: 'asc' } });
  }

  private async expectAsset(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.asset.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'ASSET_NOT_FOUND' });
    }
  }

  /** Holds a device still, its plans first, in the order every change of it takes them. */
  async lock(tx: TenantTx, id: string): Promise<void> {
    await this.lockPlans(tx, id);
    await tx.$executeRaw`SELECT 1 FROM maint_equipment WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  }

  async expectCustomer(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.customer.count({ where: { id, isActive: true } }))) {
      throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
    }
  }

  private async lockCodes(tx: TenantTx, tenantId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`maint_code:${tenantId}`}, 0))`;
  }

  private async nextCode(tx: TenantTx): Promise<string> {
    const taken = new Set(
      (
        await tx.maintEquipment.findMany({
          where: { code: { startsWith: 'EQ-' } },
          select: { code: true },
        })
      ).map((r) => r.code),
    );
    for (let n = 1; ; n += 1) {
      const code = `EQ-${String(n).padStart(4, '0')}`;
      if (!taken.has(code)) return code;
    }
  }

  private async expectFreeCode(tx: TenantTx, code: string): Promise<void> {
    if (await tx.maintEquipment.count({ where: { code } })) {
      throw new ConflictException({ code: 'EQUIPMENT_CODE_TAKEN' });
    }
  }
}
