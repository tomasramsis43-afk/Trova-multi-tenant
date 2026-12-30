import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { requireOwn } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { audit, ctxOf, expectBranch, inTenant, isDuplicate, text, uuid } from './common.js';
import { DeliveryService } from './delivery.service.js';

const BranchQuery = z.strictObject({ branchId: uuid });
const DriverBody = z.strictObject({ branchId: uuid, name: text(80), phone: text(40).optional() });
const DriverPatch = z
  .strictObject({ name: text(80), phone: text(40).nullable(), isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ZoneBody = z.strictObject({ branchId: uuid, name: text(80), itemId: uuid.nullable() });
const ZonePatch = z
  .strictObject({ name: text(80), itemId: uuid.nullable(), isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const MoveBody = z
  .strictObject({
    action: z.enum(['dispatch', 'delivered', 'returned', 'reset']),
    driverId: uuid.optional(),
    reason: text(300).optional(),
  })
  .refine((b) => b.action !== 'returned' || Boolean(b.reason), { path: ['reason'] });

@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class DeliveryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: DeliveryService,
  ) {}

  private requireBranch(req: AuthzRequest, branchId: string): void {
    if (!inBranchScope(branchScope(req), branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
  }

  private async write<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    try {
      return await inTenant(this.prisma, req, fn);
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'NAME_TAKEN' });
      throw err;
    }
  }

  @Get('delivery')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  board(@Req() req: AuthzRequest, @Query(new ZodPipe(BranchQuery)) q: z.infer<typeof BranchQuery>) {
    this.requireBranch(req, q.branchId);
    return inTenant(this.prisma, req, (tx) => this.delivery.board(tx, ctxOf(req), q.branchId));
  }

  @Post('orders/:id/delivery')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async move(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MoveBody)) body: z.infer<typeof MoveBody>,
  ): Promise<{ id: string }> {
    await inTenant(this.prisma, req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_orders', id, 'ORDER_NOT_FOUND');
      await this.delivery.move(tx, ctxOf(req), id, body);
    });
    return { id };
  }

  // ---------- zones ----------

  @Get('delivery-zones')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  zones(@Req() req: AuthzRequest, @Query(new ZodPipe(BranchQuery)) q: z.infer<typeof BranchQuery>) {
    this.requireBranch(req, q.branchId);
    return inTenant(this.prisma, req, (tx) => this.delivery.zones(tx, ctxOf(req), q.branchId));
  }

  @Post('delivery-zones')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  @BranchScoped()
  addZone(@Req() req: AuthzRequest, @Body(new ZodPipe(ZoneBody)) b: z.infer<typeof ZoneBody>) {
    this.requireBranch(req, b.branchId);
    return this.write(req, async (tx) => {
      const ctx = ctxOf(req);
      await expectBranch(tx, b.branchId);
      if (b.itemId) await this.delivery.checkFeeItem(tx, b.itemId);
      const row = await tx.restaurantDeliveryZone.create({
        data: { ...b, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'zone.create', 'restaurant_delivery_zone', row.id, b);
      return row;
    });
  }

  @Patch('delivery-zones/:id')
  @RequirePermission('restaurant.settings.manage')
  @BranchScoped()
  async updateZone(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ZonePatch)) b: z.infer<typeof ZonePatch>,
  ) {
    await this.write(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_delivery_zones', id, 'ZONE_NOT_FOUND');
      if (b.itemId) await this.delivery.checkFeeItem(tx, b.itemId);
      const { count } = await tx.restaurantDeliveryZone.updateMany({ where: { id }, data: b });
      if (!count) throw new NotFoundException({ code: 'ZONE_NOT_FOUND' });
      await audit(tx, ctxOf(req), 'zone.update', 'restaurant_delivery_zone', id, b);
    });
    return { id };
  }

  // ---------- drivers ----------

  @Get('drivers')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  drivers(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(BranchQuery)) q: z.infer<typeof BranchQuery>,
  ) {
    this.requireBranch(req, q.branchId);
    return inTenant(this.prisma, req, (tx) => this.delivery.drivers(tx, q.branchId));
  }

  @Post('drivers')
  @HttpCode(201)
  @RequirePermission('restaurant.settings.manage')
  @BranchScoped()
  addDriver(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DriverBody)) b: z.infer<typeof DriverBody>,
  ) {
    this.requireBranch(req, b.branchId);
    return this.write(req, async (tx) => {
      const ctx = ctxOf(req);
      await expectBranch(tx, b.branchId);
      const row = await tx.restaurantDriver.create({
        data: { ...b, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'driver.create', 'restaurant_driver', row.id, { name: b.name });
      return row;
    });
  }

  @Patch('drivers/:id')
  @RequirePermission('restaurant.settings.manage')
  @BranchScoped()
  async updateDriver(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DriverPatch)) b: z.infer<typeof DriverPatch>,
  ) {
    await this.write(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_drivers', id, 'DRIVER_NOT_FOUND');
      const { count } = await tx.restaurantDriver.updateMany({ where: { id }, data: b });
      if (!count) throw new NotFoundException({ code: 'DRIVER_NOT_FOUND' });
      await audit(tx, ctxOf(req), 'driver.update', 'restaurant_driver', id, { name: b.name });
    });
    return { id };
  }
}
