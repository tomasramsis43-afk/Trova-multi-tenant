import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { expectBranch, isDuplicate, type Ctx } from '../restaurant/common.js';
import { audit, requireBranch, soldUnits } from './common.js';

export interface OwnerInput {
  name: string;
  phone?: string | null;
  notes?: string | null;
}
export interface PropertyInput {
  name: string;
  branchId: string;
  address?: string | null;
  /** Null: the company's own. */
  ownerId?: string | null;
  feePercent?: string;
}
export interface UnitInput {
  code: string;
  kind: 'residential' | 'commercial' | 'other';
  floor?: string | null;
  area?: string | null;
  defaultRent?: string | null;
}

@Injectable()
export class PropertiesService {
  async owners(tx: TenantTx) {
    return tx.reOwner.findMany({
      select: { id: true, name: true, phone: true, notes: true },
      orderBy: { name: 'asc' },
    });
  }

  async createOwner(tx: TenantTx, ctx: Ctx, input: OwnerInput) {
    const row = await tx.reOwner.create({
      data: { tenantId: ctx.tenantId, ...input },
      select: { id: true },
    });
    await audit(tx, ctx, 'owner.create', 're_owner', row.id, {});
    return row;
  }

  async updateOwner(tx: TenantTx, ctx: Ctx, id: string, input: Partial<OwnerInput>) {
    const { count } = await tx.reOwner.updateMany({ where: { id }, data: input });
    if (!count) throw new NotFoundException({ code: 'OWNER_NOT_FOUND' });
    await audit(tx, ctx, 'owner.update', 're_owner', id, {});
  }

  /** Properties with their units; a unit is taken while a contract covers today. */
  async list(tx: TenantTx, ctx: Ctx, scope: BranchScope) {
    const properties = await tx.reProperty.findMany({
      where: branchWhere(scope),
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    const ids = properties.map((p) => p.id);
    const units = await tx.reUnit.findMany({
      where: { propertyId: { in: ids } },
      orderBy: { code: 'asc' },
    });
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const leases = await tx.reLease.findMany({
      where: {
        unitId: { in: units.map((u) => u.id) },
        OR: [
          { status: 'active', endDate: { gte: today } },
          // Ended for a day still to come: the tenant is in the unit until then.
          { status: 'ended', endedOn: { gte: today } },
        ],
      },
      select: {
        id: true,
        unitId: true,
        customerId: true,
        startDate: true,
        endDate: true,
        endedOn: true,
      },
      orderBy: { startDate: 'asc' },
    });
    const sold = await soldUnits(
      tx,
      units.map((u) => u.id),
    );
    const names = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: leases.map((l) => l.customerId) } },
          select: { id: true, nameAr: true },
        })
      ).map((c) => [c.id, c.nameAr]),
    );
    const owners = new Map((await this.owners(tx)).map((o) => [o.id, o.name]));
    return properties.map((p) => ({
      id: p.id,
      name: p.name,
      branchId: p.branchId,
      address: p.address,
      ownerId: p.ownerId,
      owner: p.ownerId ? (owners.get(p.ownerId) ?? null) : null,
      feePercent: p.feePercent.toFixed(),
      isActive: p.isActive,
      units: units
        .filter((u) => u.propertyId === p.id)
        .map((u) => {
          // The first contract that has not finished: the current one, else the next.
          const lease = leases.find((l) => l.unitId === u.id);
          return {
            id: u.id,
            code: u.code,
            kind: u.kind,
            floor: u.floor,
            area: u.area?.toFixed() ?? null,
            defaultRent: u.defaultRent?.toFixed() ?? null,
            isActive: u.isActive,
            saleId: sold.get(u.id) ?? null,
            status: sold.has(u.id)
              ? ('sold' as const)
              : !lease
                ? ('vacant' as const)
                : lease.startDate <= today
                  ? ('rented' as const)
                  : ('reserved' as const),
            leaseId: lease?.id ?? null,
            tenant: lease ? (names.get(lease.customerId) ?? null) : null,
            until: (lease?.endedOn ?? lease?.endDate)?.toISOString().slice(0, 10) ?? null,
          };
        }),
    }));
  }

  async createProperty(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: PropertyInput) {
    if (!inBranchScope(scope, input.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    await expectBranch(tx, input.branchId);
    await this.checkOwner(tx, input.ownerId);
    const row = await tx.reProperty.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        branchId: input.branchId,
        address: input.address ?? null,
        ownerId: input.ownerId ?? null,
        feePercent: input.ownerId ? (input.feePercent ?? '0') : '0',
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'property.create', 're_property', row.id, {});
    return row;
  }

  /** A change of owner applies to contracts signed from now on. */
  async updateProperty(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: Partial<Omit<PropertyInput, 'branchId'>> & { isActive?: boolean },
  ) {
    const p = await this.property(tx, scope, id);
    await this.checkOwner(tx, input.ownerId);
    const ownerId = input.ownerId === undefined ? p.ownerId : input.ownerId;
    await tx.reProperty.update({
      where: { id },
      data: { ...input, ...(ownerId ? {} : { feePercent: '0' }) },
      select: { id: true },
    });
    await audit(tx, ctx, 'property.update', 're_property', id, {});
  }

  async createUnit(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    propertyId: string,
    input: UnitInput,
  ) {
    await this.property(tx, scope, propertyId);
    try {
      const row = await tx.reUnit.create({
        data: { tenantId: ctx.tenantId, propertyId, ...input },
        select: { id: true },
      });
      await audit(tx, ctx, 'unit.create', 're_unit', row.id, { code: input.code });
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'UNIT_CODE_TAKEN' });
      throw err;
    }
  }

  /** Units numbered one after the other: all are made, or none. */
  async createUnits(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    propertyId: string,
    input: Omit<UnitInput, 'code'> & { prefix: string; start: number; count: number },
  ) {
    await this.property(tx, scope, propertyId);
    const { prefix, start, count, ...rest } = input;
    const codes = Array.from({ length: count }, (_, i) => `${prefix}${start + i}`);
    const taken = await tx.reUnit.findFirst({
      where: { propertyId, code: { in: codes } },
      select: { code: true },
    });
    if (taken) throw new ConflictException({ code: 'UNIT_CODE_TAKEN', unit: taken.code });
    try {
      await tx.reUnit.createMany({
        data: codes.map((code) => ({ tenantId: ctx.tenantId, propertyId, code, ...rest })),
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'UNIT_CODE_TAKEN' });
      throw err;
    }
    await audit(tx, ctx, 'unit.bulk_create', 're_property', propertyId, { count });
    return { count };
  }

  async updateUnit(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: Partial<UnitInput> & { isActive?: boolean },
  ) {
    const u = await tx.reUnit.findUnique({ where: { id }, select: { propertyId: true } });
    if (!u) throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    await this.property(tx, scope, u.propertyId);
    try {
      await tx.reUnit.update({ where: { id }, data: input, select: { id: true } });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'UNIT_CODE_TAKEN' });
      throw err;
    }
    await audit(tx, ctx, 'unit.update', 're_unit', id, {});
  }

  private async property(tx: TenantTx, scope: BranchScope, id: string) {
    const p = await tx.reProperty.findUnique({ where: { id } });
    if (!p) throw new NotFoundException({ code: 'PROPERTY_NOT_FOUND' });
    requireBranch(scope, p.branchId, 'PROPERTY_NOT_FOUND');
    return p;
  }

  private async checkOwner(tx: TenantTx, id: string | null | undefined) {
    if (id && !(await tx.reOwner.count({ where: { id } }))) {
      throw new BadRequestException({ code: 'OWNER_NOT_FOUND' });
    }
  }
}
