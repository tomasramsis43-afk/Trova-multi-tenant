import {
  Body,
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { round } from '@trova/money';
import { SessionGuard } from '../auth/session.guard.js';
import { warehouseIds } from '../authz/branch-docs.js';
import { BranchScoped, BranchShared, branchScope, branchWhere } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { changedItemPrice, newItemPrice, repriceLists } from './item-price.js';
import { stockAndLedger } from './stock-ledger.js';
import { assertRecipesAllow } from '../manufacturing/recipe-consumption.js';

const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z._-]{1,40}$/);
const qty = z.string().regex(/^\d{1,16}(\.\d{1,4})?$/);
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const WarehouseBody = z.strictObject({
  branchId: z.string().uuid(),
  code,
  nameAr: z.string().trim().min(1).max(160),
  nameEn: z.string().trim().min(1).max(160),
});
const WarehousePatch = z.strictObject({
  nameAr: z.string().trim().min(1).max(160).optional(),
  nameEn: z.string().trim().min(1).max(160).optional(),
  isActive: z.boolean().optional(),
});
/** Held to the end of the transaction by whoever gives an item a barcode. */
export async function lockBarcodes(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`barcode:${tenantId}`}, 0))`;
}

export const ItemBody = z.strictObject({
  sku: code,
  barcode: z.string().trim().min(1).max(64).nullable().default(null),
  nameAr: z.string().trim().min(1).max(200),
  nameEn: z.string().trim().min(1).max(200),
  baseUnit: z.string().trim().min(1).max(20),
  isStocked: z.boolean().default(true),
  tracking: z.enum(['none', 'batch', 'serial']).default('none'),
  reorderLevel: qty.nullable().default(null),
  salePrice: price.nullable().default(null),
  /** With the tax inside; `salePrice` is then worked out from it (item-price.ts). */
  salePriceGross: price.nullable().default(null),
  saleTaxCodeId: z.string().uuid().nullable().default(null),
  categoryId: z.string().uuid().nullable().default(null),
});
/** With a request id the item takes it, so sending the request again finds it. */
const NewItemBody = ItemBody.extend({ requestId: z.string().uuid().optional() });
const ItemPatch = z.strictObject({
  tracking: z.enum(['none', 'batch', 'serial']).optional(),
  barcode: z.string().trim().min(1).max(64).nullable().optional(),
  nameAr: z.string().trim().min(1).max(200).optional(),
  nameEn: z.string().trim().min(1).max(200).optional(),
  reorderLevel: qty.nullable().optional(),
  salePrice: price.nullable().optional(),
  salePriceGross: price.nullable().optional(),
  saleTaxCodeId: z.string().uuid().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().optional(),
});
const CategoryBody = z.strictObject({
  nameAr: z.string().trim().min(1).max(80),
  nameEn: z.string().trim().min(1).max(80).nullable().default(null),
});
const CategoryPatch = z.strictObject({
  nameAr: z.string().trim().min(1).max(80).optional(),
  nameEn: z.string().trim().min(1).max(80).nullable().optional(),
  isActive: z.boolean().optional(),
});
const BarcodesBody = z.strictObject({
  barcodes: z.array(z.string().trim().min(1).max(64)).max(20),
});
const UnitsBody = z.strictObject({
  units: z
    .array(
      z.strictObject({
        unit: z.string().trim().min(1).max(20),
        factor: z
          .string()
          .regex(/^\d{1,14}(\.\d{1,6})?$/)
          .refine((v) => Number(v) > 0),
      }),
    )
    .max(20),
});
const SettingsBody = z.strictObject({
  costingMethod: z.enum(['weighted_average', 'fifo']).optional(),
  negativeStockPolicy: z.enum(['block', 'allow_with_warning']).optional(),
});
const StockQuery = z.strictObject({
  itemId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
});
const MovesQuery = z.strictObject({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const LotsQuery = z.strictObject({
  itemId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
});
const SlowQuery = z.strictObject({
  days: z.coerce.number().int().min(1).max(3650).default(90),
});
const ItemsQuery = z.strictObject({
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

/** Master data, settings and read-only stock views. Moves come from documents (D3b onward). */
@Controller('inventory')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class InventoryController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  // ---------- settings ----------

  @Get('settings')
  @RequirePermission('inventory.stock.view')
  @BranchShared()
  async settings(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { costingMethod: true, costingLockedAt: true, negativeStockPolicy: true },
      }),
    );
  }

  @Patch('settings')
  @RequirePermission('inventory.settings.manage')
  async updateSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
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
        actorId: req.auth!.userId,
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

  // ---------- warehouses ----------

  @Get('warehouses')
  @RequirePermission('inventory.warehouses.view')
  @BranchScoped()
  async warehouses(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) =>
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

  @Post('warehouses')
  @HttpCode(201)
  @RequirePermission('inventory.warehouses.manage')
  async createWarehouse(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(WarehouseBody)) body: z.infer<typeof WarehouseBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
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
        actorId: req.auth!.userId,
        action: 'inventory.warehouse.create',
        entity: 'warehouse',
        entityId: w.id,
        after: { code: w.code },
      });
      return w;
    });
  }

  @Patch('warehouses/:id')
  @RequirePermission('inventory.warehouses.manage')
  async updateWarehouse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(WarehousePatch)) body: z.infer<typeof WarehousePatch>,
  ) {
    return this.inTenant(req, async (tx) => {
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

  // ---------- items ----------

  private async assertTaxCode(tx: TenantTx, id: string | null | undefined) {
    if (id && !(await tx.taxCode.findFirst({ where: { id, isActive: true } }))) {
      throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    }
  }

  @Get('items')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  async items(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      const rows = await tx.item.findMany({
        where: q.q
          ? {
              OR: [
                { sku: { contains: q.q, mode: 'insensitive' } },
                { barcode: q.q },
                { extraBarcodes: { some: { code: q.q } } },
                { nameAr: { contains: q.q, mode: 'insensitive' } },
                { nameEn: { contains: q.q, mode: 'insensitive' } },
              ],
            }
          : undefined,
        select: {
          id: true,
          sku: true,
          barcode: true,
          extraBarcodes: { select: { code: true }, orderBy: { code: 'asc' } },
          nameAr: true,
          nameEn: true,
          baseUnit: true,
          isStocked: true,
          tracking: true,
          reorderLevel: true,
          salePrice: true,
          salePriceGross: true,
          saleTaxCodeId: true,
          categoryId: true,
          styleId: true,
          size: true,
          color: true,
          isActive: true,
          units: { select: { unit: true, factor: true }, orderBy: { factor: 'asc' } },
        },
        orderBy: { sku: 'asc' },
        take: q.limit,
        skip: q.offset,
      });
      return rows.map(({ extraBarcodes, ...r }) => ({
        ...r,
        ...(extraBarcodes.length ? { barcodes: extraBarcodes.map((b) => b.code) } : {}),
        units: r.units.map((u) => ({ unit: u.unit, factor: u.factor.toFixed() })),
      }));
    });
  }

  @Post('items')
  @HttpCode(201)
  @RequirePermission('inventory.items.manage')
  async createItem(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(NewItemBody)) { requestId, ...body }: z.infer<typeof NewItemBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      if (requestId) {
        // Two sends of the same request queue here, so the second one finds the first.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`item_request:${tenantId}:${requestId}`}, 0))`;
        const earlier = await tx.item.findUnique({
          where: { id: requestId },
          select: { id: true, sku: true, nameAr: true },
        });
        if (earlier) {
          // The code may differ: whoever retries takes the next free one.
          if (earlier.nameAr !== body.nameAr) {
            throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
          }
          return { id: earlier.id, sku: earlier.sku, replayed: true };
        }
      }
      if (await tx.item.findFirst({ where: { sku: body.sku }, select: { id: true } })) {
        throw new ConflictException({ code: 'SKU_TAKEN' });
      }
      if (body.barcode) await this.barcodesFree(tx, tenantId, [body.barcode]);
      await this.assertTaxCode(tx, body.saleTaxCodeId);
      await this.assertCategory(tx, body.categoryId);
      const item = await tx.item.create({
        data: { id: requestId, tenantId, ...(await newItemPrice(tx, body)) },
        select: { id: true, sku: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.item.create',
        entity: 'item',
        entityId: item.id,
        after: { sku: item.sku },
      });
      return item;
    });
  }

  @Patch('items/:id')
  @RequirePermission('inventory.items.manage')
  async updateItem(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ItemPatch)) body: z.infer<typeof ItemPatch>,
  ) {
    return this.inTenant(req, async (tx) => {
      // Saving a recipe locks its items too, so neither can slip past the other's check.
      await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const current = await tx.item.findUnique({ where: { id }, select: { tracking: true } });
      if (!current) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      await assertRecipesAllow(tx, id, {
        deactivating: body.isActive === false,
        tracked:
          (body.tracking ?? current.tracking) !== current.tracking && body.tracking !== 'none',
      });
      await this.assertTaxCode(tx, body.saleTaxCodeId);
      await this.assertCategory(tx, body.categoryId);
      if (body.tracking !== undefined) {
        const item = await tx.item.findUniqueOrThrow({
          where: { id },
          select: { tracking: true, moves: { select: { id: true }, take: 1 } },
        });
        if (item.tracking !== body.tracking && item.moves.length > 0) {
          throw new ConflictException({ code: 'TRACKING_LOCKED' });
        }
      }
      if (body.barcode) {
        await this.barcodesFree(tx, req.auth!.tenantId!, [body.barcode], id);
        // Made the main one: it is no longer also a further one.
        await tx.itemBarcode.deleteMany({ where: { itemId: id, code: body.barcode } });
      }
      if (body.isActive === false) {
        const held = await tx.stockBalance.count({ where: { itemId: id, qty: { not: 0 } } });
        if (held > 0) throw new ConflictException({ code: 'ITEM_HAS_STOCK' });
      }
      if (body.saleTaxCodeId !== undefined) await repriceLists(tx, id, body.saleTaxCodeId);
      return tx.item.update({
        where: { id },
        data: { ...body, ...(await changedItemPrice(tx, id, body)) },
        select: { id: true, sku: true, isActive: true },
      });
    });
  }

  // ---------- units of measure ----------

  @Get('item-categories')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  async categories(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.itemCategory.findMany({
        select: { id: true, nameAr: true, nameEn: true, isActive: true },
        orderBy: { nameAr: 'asc' },
      }),
    );
  }

  @Post('item-categories')
  @HttpCode(201)
  @RequirePermission('inventory.items.manage')
  async createCategory(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CategoryBody)) body: z.infer<typeof CategoryBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.categoryNameFree(tx, body.nameAr);
      return tx.itemCategory.create({
        data: { tenantId: req.auth!.tenantId!, ...body },
        select: { id: true },
      });
    });
  }

  @Patch('item-categories/:id')
  @RequirePermission('inventory.items.manage')
  async updateCategory(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CategoryPatch)) body: z.infer<typeof CategoryPatch>,
  ) {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.itemCategory.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
      }
      if (body.nameAr) await this.categoryNameFree(tx, body.nameAr, id);
      await tx.itemCategory.update({ where: { id }, data: body, select: { id: true } });
      return { id };
    });
  }

  private async categoryNameFree(tx: TenantTx, nameAr: string, except?: string) {
    const taken = await tx.itemCategory.findFirst({
      where: { nameAr, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'CATEGORY_NAME_TAKEN' });
  }

  private async assertCategory(tx: TenantTx, id: string | null | undefined) {
    if (id && !(await tx.itemCategory.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
    }
  }

  @Get('items/:id/units')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  async units(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.item.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      }
      const rows = await tx.itemUnit.findMany({
        where: { itemId: id },
        select: { unit: true, factor: true },
        orderBy: { factor: 'asc' },
      });
      return rows.map((r) => ({ unit: r.unit, factor: r.factor.toFixed() }));
    });
  }

  /** Replaces the whole list. Posted documents already hold base quantities, so nothing moves. */
  @Put('items/:id/units')
  @RequirePermission('inventory.items.manage')
  async setUnits(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UnitsBody)) body: z.infer<typeof UnitsBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const item = await tx.item.findUnique({ where: { id }, select: { baseUnit: true } });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      const names = body.units.map((u) => u.unit);
      if (new Set(names).size !== names.length || names.includes(item.baseUnit)) {
        throw new ConflictException({ code: 'DUPLICATE_UNIT' });
      }
      await tx.itemUnit.deleteMany({ where: { itemId: id } });
      await tx.itemUnit.createMany({
        data: body.units.map((u) => ({ tenantId, itemId: id, ...u })),
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.item.units',
        entity: 'item',
        entityId: id,
        after: { units: body.units },
      });
      return body.units;
    });
  }

  @Get('items/:id/barcodes')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  async barcodes(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      if (!(await tx.item.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      }
      const rows = await tx.itemBarcode.findMany({
        where: { itemId: id },
        select: { code: true },
        orderBy: { code: 'asc' },
      });
      return rows.map((r) => r.code);
    });
  }

  /** Replaces the further barcodes; the main one is edited with the item. */
  @Put('items/:id/barcodes')
  @RequirePermission('inventory.items.manage')
  async setBarcodes(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BarcodesBody)) { barcodes }: z.infer<typeof BarcodesBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      // The item first, as when the item itself is edited.
      await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const item = await tx.item.findUnique({ where: { id }, select: { barcode: true } });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      if (new Set(barcodes).size !== barcodes.length || barcodes.includes(item.barcode ?? '')) {
        throw new ConflictException({ code: 'DUPLICATE_BARCODE' });
      }
      await this.barcodesFree(tx, tenantId, barcodes, id);
      await tx.itemBarcode.deleteMany({ where: { itemId: id } });
      await tx.itemBarcode.createMany({
        data: barcodes.map((code) => ({ tenantId, itemId: id, code })),
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.item.barcodes',
        entity: 'item',
        entityId: id,
        after: { barcodes },
      });
      return barcodes;
    });
  }

  /**
   * A scanned code names one item: none of these may be another item's, main or further. The
   * two live in different tables, so barcode writes of a company (the import too) queue here.
   */
  private async barcodesFree(tx: TenantTx, tenantId: string, codes: string[], itemId?: string) {
    await lockBarcodes(tx, tenantId);
    const main = await tx.item.findFirst({
      where: { barcode: { in: codes }, ...(itemId ? { id: { not: itemId } } : {}) },
      select: { id: true },
    });
    const further = await tx.itemBarcode.findFirst({
      where: { code: { in: codes }, ...(itemId ? { itemId: { not: itemId } } : {}) },
      select: { itemId: true },
    });
    if (main || further) throw new ConflictException({ code: 'BARCODE_TAKEN' });
  }

  // ---------- stock views ----------

  /** Quantity and value on hand, one row per item and warehouse. */
  @Get('stock')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async stock(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(StockQuery)) q: z.infer<typeof StockQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = await warehouseIds(tx, scope);
      const rows = await tx.stockBalance.findMany({
        where: {
          itemId: q.itemId,
          warehouseId: q.warehouseId,
          NOT: { qty: 0 },
          ...(own ? { AND: { warehouseId: { in: own } } } : {}),
        },
        select: { itemId: true, warehouseId: true, qty: true, value: true },
        orderBy: [{ itemId: 'asc' }, { warehouseId: 'asc' }],
      });
      return rows.map((r) => ({
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        qty: r.qty.toString(),
        value: r.value.toString(),
        avgCost: r.qty.isZero() ? '0.000000' : round(r.value.div(r.qty).toString(), 6),
      }));
    });
  }

  /** Stock value of the whole company: the figure that must equal the inventory account. */
  @Get('valuation')
  @RequirePermission('inventory.stock.view')
  async valuation(@Req() req: AuthzRequest) {
    const { total, ledger } = await this.inTenant(req, stockAndLedger);
    return { total, ledger };
  }

  /**
   * Active items whose quantity across all warehouses is at or under the reorder level. For a
   * branch user, across the warehouses of their branches.
   */
  @Get('reports/low-stock')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async lowStock(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
        { itemId: string; sku: string; name: string; qty: string; reorderLevel: string }[]
      >`
        SELECT i.id AS "itemId", i.sku, i.name_ar AS name, COALESCE(sum(b.qty), 0)::text AS qty,
               i.reorder_level::text AS "reorderLevel"
          FROM items i
          LEFT JOIN stock_balances b ON b.tenant_id = i.tenant_id AND b.item_id = i.id
           AND (${own}::uuid[] IS NULL OR b.warehouse_id = ANY (${own}::uuid[]))
         WHERE i.is_active AND i.is_stocked AND i.reorder_level IS NOT NULL
         GROUP BY i.id
        HAVING COALESCE(sum(b.qty), 0) <= i.reorder_level
         ORDER BY i.sku`;
    });
  }

  /** Stock on hand that nothing has been sold or used from in the last `days` days. */
  @Get('reports/slow-moving')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async slowMoving(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SlowQuery)) q: z.infer<typeof SlowQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
        {
          itemId: string;
          warehouseId: string;
          qty: string;
          value: string;
          lastOut: string | null;
        }[]
      >`
        SELECT b.item_id AS "itemId", b.warehouse_id AS "warehouseId", b.qty::text AS qty,
               b.value::text AS value,
               max(m.date) FILTER (WHERE m.kind IN ('sale_issue', 'internal_use', 'production_out'))::text AS "lastOut"
          FROM stock_balances b
          LEFT JOIN stock_moves m
            ON m.tenant_id = b.tenant_id AND m.item_id = b.item_id
           AND m.warehouse_id = b.warehouse_id
         WHERE b.qty > 0
           AND (${own}::uuid[] IS NULL OR b.warehouse_id = ANY (${own}::uuid[]))
         GROUP BY b.tenant_id, b.item_id, b.warehouse_id
        HAVING COALESCE(
                 max(m.date) FILTER (WHERE m.kind IN ('sale_issue', 'internal_use', 'production_out')),
                 min(m.date)
               ) < CURRENT_DATE - ${q.days}::int
         ORDER BY b.value DESC`;
    });
  }

  /** Batches and serials on hand, first expiring first (FEFO). */
  @Get('lots')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async lots(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(LotsQuery)) q: z.infer<typeof LotsQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
        {
          itemId: string;
          warehouseId: string;
          lotCode: string;
          qty: string;
          expiryDate: string | null;
        }[]
      >`
        SELECT item_id AS "itemId", warehouse_id AS "warehouseId", lot_code AS "lotCode",
               sum(qty)::text AS qty, max(expiry_date)::text AS "expiryDate"
          FROM stock_moves
         WHERE lot_code IS NOT NULL
           AND (${own}::uuid[] IS NULL OR warehouse_id = ANY (${own}::uuid[]))
           AND (${q.itemId ?? null}::uuid IS NULL OR item_id = ${q.itemId ?? null}::uuid)
           AND (${q.warehouseId ?? null}::uuid IS NULL OR warehouse_id = ${q.warehouseId ?? null}::uuid)
         GROUP BY item_id, warehouse_id, lot_code
        HAVING sum(qty) > 0
           AND (${q.expiringWithinDays ?? null}::int IS NULL
                OR max(expiry_date) <= CURRENT_DATE + ${q.expiringWithinDays ?? null}::int)
         ORDER BY max(expiry_date) NULLS LAST, lot_code`;
    });
  }

  @Get('moves')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async moves(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(MovesQuery)) q: z.infer<typeof MovesQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const own = await warehouseIds(tx, scope);
      const rows = await tx.stockMove.findMany({
        where: {
          itemId: q.itemId,
          warehouseId: q.warehouseId,
          ...(own ? { AND: { warehouseId: { in: own } } } : {}),
        },
        select: {
          id: true,
          warehouseId: true,
          kind: true,
          date: true,
          qty: true,
          unitCost: true,
          totalCost: true,
          sourceType: true,
          sourceId: true,
          memo: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      return rows.map((m) => ({
        ...m,
        date: m.date.toISOString().slice(0, 10),
        qty: m.qty.toString(),
        unitCost: m.unitCost.toString(),
        totalCost: m.totalCost.toString(),
      }));
    });
  }
}
