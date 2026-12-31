import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { requireWarehouse } from '../authz/branch-docs.js';
import { BranchScoped, branchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';

const place = z.string().trim().max(20);
const WarehouseQuery = z.strictObject({ warehouseId: z.string().uuid() });
const SaveBody = z.strictObject({
  warehouseId: z.string().uuid(),
  /** An empty aisle takes the item's place away. */
  rows: z
    .array(z.strictObject({ itemId: z.string().uuid(), aisle: place, shelf: place }))
    .min(1)
    .max(500),
});

/** Aisles and shelves: where each item sits in a warehouse. */
@Controller('inventory/storage-locations')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class StorageLocationsController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private async warehouse(tx: TenantTx, req: AuthzRequest, id: string) {
    await requireWarehouse(tx, branchScope(req), id);
    if (!(await tx.warehouse.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND' });
    }
  }

  @Get()
  @RequirePermission('inventory.counts.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(WarehouseQuery)) q: z.infer<typeof WarehouseQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.warehouse(tx, req, q.warehouseId);
      const rows = await tx.itemLocation.findMany({
        where: { warehouseId: q.warehouseId },
        select: {
          itemId: true,
          aisle: true,
          shelf: true,
          item: { select: { sku: true, nameAr: true } },
        },
      });
      // Shelf 2 before shelf 10.
      return rows
        .map(({ item, ...r }) => ({ ...r, ...item }))
        .sort((a, b) =>
          `${a.aisle} / ${a.shelf} ${a.sku}`.localeCompare(
            `${b.aisle} / ${b.shelf} ${b.sku}`,
            'ar',
            { numeric: true },
          ),
        );
    });
  }

  @Put()
  @HttpCode(204)
  @RequirePermission('inventory.counts.manage')
  @BranchScoped()
  async save(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SaveBody)) body: z.infer<typeof SaveBody>,
  ): Promise<void> {
    const { warehouseId, rows } = body;
    if (rows.some((r) => r.shelf && !r.aisle)) {
      throw new BadRequestException({ code: 'AISLE_REQUIRED' });
    }
    await this.inTenant(req, async (tx) => {
      await this.warehouse(tx, req, warehouseId);
      const tenantId = req.auth!.tenantId!;
      const ids = [...new Set(rows.map((r) => r.itemId))];
      const stocked = await tx.item.count({ where: { id: { in: ids }, isStocked: true } });
      if (stocked !== ids.length) throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE' });
      for (const { itemId, aisle, shelf } of rows) {
        if (!aisle) {
          await tx.itemLocation.deleteMany({ where: { warehouseId, itemId } });
          continue;
        }
        await tx.itemLocation.upsert({
          where: { tenantId_warehouseId_itemId: { tenantId, warehouseId, itemId } },
          create: { tenantId, warehouseId, itemId, aisle, shelf },
          update: { aisle, shelf },
          select: { itemId: true },
        });
      }
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.locations.save',
        entity: 'warehouse',
        entityId: warehouseId,
        after: { rows: rows.length },
      });
    });
  }
}
