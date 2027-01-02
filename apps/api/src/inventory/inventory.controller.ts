import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { z } from 'zod';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, BranchShared, branchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { InventorySettingsService } from './inventory-settings.service.js';
import { ItemsService } from './items.service.js';
import { StockViewsService } from './stock-views.service.js';
import {
  WarehouseBody,
  WarehousePatch,
  NewItemBody,
  ItemPatch,
  CategoryBody,
  CategoryPatch,
  BarcodesBody,
  UnitsBody,
  SettingsBody,
  StockQuery,
  MovesQuery,
  LotsQuery,
  SlowQuery,
  ItemsQuery,
} from './inventory.schemas.js';

const actor = (req: AuthzRequest) => ({
  tenantId: req.auth!.tenantId!,
  userId: req.auth!.userId,
});

/** Master data, settings and read-only stock views. Moves come from documents (D3b onward). */
@Controller('inventory')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class InventoryController {
  constructor(
    private readonly settingsService: InventorySettingsService,
    private readonly itemsService: ItemsService,
    private readonly views: StockViewsService,
  ) {}

  // ---------- settings ----------

  @Get('settings')
  @RequirePermission('inventory.stock.view')
  @BranchShared()
  settings(@Req() req: AuthzRequest) {
    return this.settingsService.settings(actor(req));
  }

  @Patch('settings')
  @RequirePermission('inventory.settings.manage')
  updateSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    return this.settingsService.updateSettings(actor(req), body);
  }

  // ---------- warehouses ----------

  @Get('warehouses')
  @RequirePermission('inventory.warehouses.view')
  @BranchScoped()
  warehouses(@Req() req: AuthzRequest) {
    return this.settingsService.warehouses(actor(req), branchScope(req));
  }

  @Post('warehouses')
  @HttpCode(201)
  @RequirePermission('inventory.warehouses.manage')
  createWarehouse(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(WarehouseBody)) body: z.infer<typeof WarehouseBody>,
  ) {
    return this.settingsService.createWarehouse(actor(req), body);
  }

  @Patch('warehouses/:id')
  @RequirePermission('inventory.warehouses.manage')
  updateWarehouse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(WarehousePatch)) body: z.infer<typeof WarehousePatch>,
  ) {
    return this.settingsService.updateWarehouse(actor(req), id, body);
  }

  @Get('items')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  items(@Req() req: AuthzRequest, @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>) {
    return this.itemsService.items(actor(req), q);
  }

  @Post('items')
  @HttpCode(201)
  @RequirePermission('inventory.items.manage')
  createItem(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(NewItemBody)) body: z.infer<typeof NewItemBody>,
  ) {
    return this.itemsService.createItem(actor(req), body);
  }

  @Patch('items/:id')
  @RequirePermission('inventory.items.manage')
  updateItem(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ItemPatch)) body: z.infer<typeof ItemPatch>,
  ) {
    return this.itemsService.updateItem(actor(req), id, body);
  }

  // ---------- units of measure ----------

  @Get('item-categories')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  categories(@Req() req: AuthzRequest) {
    return this.itemsService.categories(actor(req));
  }

  @Post('item-categories')
  @HttpCode(201)
  @RequirePermission('inventory.items.manage')
  createCategory(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CategoryBody)) body: z.infer<typeof CategoryBody>,
  ) {
    return this.itemsService.createCategory(actor(req), body);
  }

  @Patch('item-categories/:id')
  @RequirePermission('inventory.items.manage')
  updateCategory(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CategoryPatch)) body: z.infer<typeof CategoryPatch>,
  ) {
    return this.itemsService.updateCategory(actor(req), id, body);
  }

  @Get('items/:id/units')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  units(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.itemsService.units(actor(req), id);
  }

  /** Replaces the whole list. Posted documents already hold base quantities, so nothing moves. */
  @Put('items/:id/units')
  @RequirePermission('inventory.items.manage')
  setUnits(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UnitsBody)) body: z.infer<typeof UnitsBody>,
  ) {
    return this.itemsService.setUnits(actor(req), id, body);
  }

  @Get('items/:id/barcodes')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  barcodes(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.itemsService.barcodes(actor(req), id);
  }

  /** Replaces the further barcodes; the main one is edited with the item. */
  @Put('items/:id/barcodes')
  @RequirePermission('inventory.items.manage')
  setBarcodes(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BarcodesBody)) body: z.infer<typeof BarcodesBody>,
  ) {
    return this.itemsService.setBarcodes(actor(req), id, body);
  }

  // ---------- stock views ----------

  /** Quantity and value on hand, one row per item and warehouse. */
  @Get('stock')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  stock(@Req() req: AuthzRequest, @Query(new ZodPipe(StockQuery)) q: z.infer<typeof StockQuery>) {
    return this.views.stock(actor(req), branchScope(req), q);
  }

  /** Stock value of the whole company: the figure that must equal the inventory account. */
  @Get('valuation')
  @RequirePermission('inventory.stock.view')
  valuation(@Req() req: AuthzRequest) {
    return this.views.valuation(actor(req));
  }

  /**
   * Active items whose quantity across all warehouses is at or under the reorder level. For a
   * branch user, across the warehouses of their branches.
   */
  @Get('reports/low-stock')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  lowStock(@Req() req: AuthzRequest) {
    return this.views.lowStock(actor(req), branchScope(req));
  }

  /** Stock on hand that nothing has been sold or used from in the last `days` days. */
  @Get('reports/slow-moving')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  slowMoving(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SlowQuery)) q: z.infer<typeof SlowQuery>,
  ) {
    return this.views.slowMoving(actor(req), branchScope(req), q);
  }

  /** Batches and serials on hand, first expiring first (FEFO). */
  @Get('lots')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  lots(@Req() req: AuthzRequest, @Query(new ZodPipe(LotsQuery)) q: z.infer<typeof LotsQuery>) {
    return this.views.lots(actor(req), branchScope(req), q);
  }

  @Get('moves')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  moves(@Req() req: AuthzRequest, @Query(new ZodPipe(MovesQuery)) q: z.infer<typeof MovesQuery>) {
    return this.views.moves(actor(req), branchScope(req), q);
  }
}
