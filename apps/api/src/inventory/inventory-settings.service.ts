import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { type BranchScope, branchWhere } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import type { WarehouseBody, WarehousePatch, SettingsBody } from './inventory.schemas.js';

type Actor = { tenantId: string; userId: string };

/** Inventory settings and warehouses. */
@Injectable()
export class InventorySettingsService {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(actor: Actor, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(actor, fn);
  }

  settings(actor: Actor) {
    return this.inTenant(actor, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: actor.tenantId },
        select: { costingMethod: true, costingLockedAt: true, negativeStockPolicy: true },
      }),
    );
  }

  async updateSettings(actor: Actor, body: z.infer<typeof SettingsBody>) {
    const tenantId = actor.tenantId;
    return this.inTenant(actor, async (tx) => {
      const before = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { costingMethod: true, costingLockedAt: true, negativeStockPolicy: true },
      });
      if (
        body.costingMethod !== undefined &&
        body.costingMethod !== before.costingMethod &&
        before.costingLockedAt
      ) {
        throw new ConflictException({ code: 'COSTING_LOCKED' });
      }
      const after = await tx.tenant.update({
        where: { id: tenantId },
        data: body,
        select: { costingMethod: true, costingLockedAt: true, negativeStockPolicy: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: actor.userId,
        action: 'inventory.settings',
        entity: 'tenant',
        entityId: tenantId,
        before: {
          costingMethod: before.costingMethod,
          negativeStockPolicy: before.negativeStockPolicy,
        },
        after: {
          costingMethod: after.costingMethod,
          negativeStockPolicy: after.negativeStockPolicy,
        },
      });
      return after;
    });
  }

  warehouses(actor: Actor, scope: BranchScope) {
    return this.inTenant(actor, (tx) =>
      tx.warehouse.findMany({
        where: branchWhere(scope),
        select: {
          id: true,
          branchId: true,
          code: true,
          nameAr: true,
          nameEn: true,
          isActive: true,
        },
        orderBy: { code: 'asc' },
      }),
    );
  }

  async createWarehouse(actor: Actor, body: z.infer<typeof WarehouseBody>) {
    const tenantId = actor.tenantId;
    return this.inTenant(actor, async (tx) => {
      if (!(await tx.branch.findUnique({ where: { id: body.branchId }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
      }
      if (await tx.warehouse.findFirst({ where: { code: body.code }, select: { id: true } })) {
        throw new ConflictException({ code: 'WAREHOUSE_CODE_TAKEN' });
      }
      const w = await tx.warehouse.create({
        data: { tenantId, ...body },
        select: { id: true, code: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: actor.userId,
        action: 'inventory.warehouse.create',
        entity: 'warehouse',
        entityId: w.id,
        after: { code: w.code },
      });
      return w;
    });
  }

  async updateWarehouse(actor: Actor, id: string, body: z.infer<typeof WarehousePatch>) {
    return this.inTenant(actor, async (tx) => {
      if (!(await tx.warehouse.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND' });
      }
      if (body.isActive === false) {
        const held = await tx.stockBalance.count({ where: { warehouseId: id, qty: { not: 0 } } });
        if (held > 0) throw new ConflictException({ code: 'WAREHOUSE_HAS_STOCK' });
      }
      return tx.warehouse.update({
        where: { id },
        data: body,
        select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true },
      });
    });
  }
}
