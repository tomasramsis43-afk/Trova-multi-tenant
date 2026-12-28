import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { loginName } from '../auth/staff.js';
import { audit, expectBranch, isDuplicate, type Ctx } from './common.js';

export interface RepInput {
  name?: string;
  userId?: string | null;
  phone?: string | null;
  vehiclePlate?: string | null;
  isActive?: boolean;
}

/** The reps and their vans. Adding one opens the van's own warehouse and its salesperson. */
@Injectable()
export class RepsService {
  async list(tx: TenantTx) {
    const reps = await tx.distRep.findMany({ orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    const users = await tx.user.findMany({
      where: { id: { in: reps.flatMap((r) => r.userId ?? []) } },
      select: { id: true, email: true },
    });
    const logins = new Map(users.map((u) => [u.id, loginName(u.email)]));
    const vans = await tx.warehouse.findMany({
      where: { id: { in: reps.map((r) => r.vanWarehouseId) } },
      select: { id: true, code: true, nameAr: true },
    });
    const van = new Map(vans.map((w) => [w.id, w]));
    return reps.map((r) => ({
      id: r.id,
      name: r.name,
      userId: r.userId,
      login: r.userId ? (logins.get(r.userId) ?? null) : null,
      phone: r.phone,
      vehiclePlate: r.vehiclePlate,
      branchId: r.branchId,
      van: van.get(r.vanWarehouseId) ?? null,
      isActive: r.isActive,
    }));
  }

  /** Members a rep can be linked to, so that each sees their own round. */
  async members(tx: TenantTx) {
    const rows = await tx.membership.findMany({
      where: { status: 'active', expiresAt: null },
      select: { userId: true, user: { select: { email: true } } },
    });
    return rows.map((r) => ({ userId: r.userId, login: loginName(r.user.email) }));
  }

  private async expectMember(tx: TenantTx, userId: string): Promise<void> {
    if (!(await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } }))) {
      throw new BadRequestException({ code: 'MEMBER_NOT_FOUND' });
    }
  }

  private async vanCode(tx: TenantTx): Promise<string> {
    const taken = new Set(
      (
        await tx.warehouse.findMany({
          where: { code: { startsWith: 'VAN-' } },
          select: { code: true },
        })
      ).map((w) => w.code),
    );
    let n = taken.size + 1;
    while (taken.has(`VAN-${n}`)) n++;
    return `VAN-${n}`;
  }

  /** The same person may already sell under this name: take that salesperson over, if free. */
  private async salesperson(tx: TenantTx, ctx: Ctx, name: string) {
    const found = await tx.salesperson.findFirst({ where: { name } });
    if (!found) return tx.salesperson.create({ data: { tenantId: ctx.tenantId, name } });
    if (await tx.distRep.count({ where: { salespersonId: found.id } })) {
      throw new ConflictException({ code: 'REP_EXISTS' });
    }
    if (!found.isActive) {
      await tx.salesperson.update({ where: { id: found.id }, data: { isActive: true } });
    }
    return found;
  }

  async create(tx: TenantTx, ctx: Ctx, input: RepInput & { name: string; branchId: string }) {
    await expectBranch(tx, input.branchId);
    if (input.userId) await this.expectMember(tx, input.userId);
    if (await tx.distRep.count({ where: { name: input.name } })) {
      throw new ConflictException({ code: 'REP_EXISTS' });
    }
    if (input.userId && (await tx.distRep.count({ where: { userId: input.userId } }))) {
      throw new ConflictException({ code: 'REP_USER_TAKEN' });
    }
    const salesperson = await this.salesperson(tx, ctx, input.name);
    const van = await tx.warehouse.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        code: await this.vanCode(tx),
        nameAr: `سيارة ${input.name}`,
        nameEn: `Van ${input.name}`,
      },
    });
    const rep = await tx.distRep.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        userId: input.userId ?? null,
        salespersonId: salesperson.id,
        branchId: input.branchId,
        vanWarehouseId: van.id,
        phone: input.phone ?? null,
        vehiclePlate: input.vehiclePlate ?? null,
      },
    });
    await audit(tx, ctx, 'rep.create', 'dist_rep', rep.id);
    return { id: rep.id };
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: RepInput): Promise<void> {
    const rep = await tx.distRep.findUnique({ where: { id } });
    if (!rep) throw new NotFoundException({ code: 'REP_NOT_FOUND' });
    if (input.userId && input.userId !== rep.userId) await this.expectMember(tx, input.userId);
    const renamed = input.name && input.name !== rep.name ? input.name : null;
    if (renamed) {
      const taken =
        (await tx.distRep.count({ where: { name: renamed } })) +
        (await tx.salesperson.count({ where: { name: renamed, id: { not: rep.salespersonId } } }));
      if (taken) throw new ConflictException({ code: 'REP_EXISTS' });
      // Sales reports and stock screens show these names.
      await tx.salesperson.update({ where: { id: rep.salespersonId }, data: { name: renamed } });
      await tx.warehouse.update({
        where: { id: rep.vanWarehouseId },
        data: { nameAr: `سيارة ${renamed}`, nameEn: `Van ${renamed}` },
      });
    }
    try {
      await tx.distRep.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'REP_USER_TAKEN' });
      throw err;
    }
    await audit(tx, ctx, 'rep.update', 'dist_rep', id);
  }
}
