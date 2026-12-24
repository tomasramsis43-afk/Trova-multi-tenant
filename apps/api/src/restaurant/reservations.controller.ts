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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchScoped, BranchShared, branchScope, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { audit, ctxOf, expectBranch, inTenant, text, uuid } from './common.js';
import { isSellable, itemsById } from './pricing.js';

/** How long a table counts as taken by one booking. */
const SITTING_MS = 2 * 60 * 60 * 1000;

const Fields = {
  tableId: uuid.nullable(),
  at: z.iso.datetime({ offset: true }),
  guests: z.number().int().min(1).max(999),
  name: text(200),
  phone: text(40).nullable(),
  notes: text(500).nullable(),
};
const CreateBody = z
  .strictObject({ ...Fields, branchId: uuid })
  .partial({ tableId: true, phone: true, notes: true });
const PatchBody = z
  .strictObject({ ...Fields, status: z.enum(['booked', 'seated', 'cancelled', 'no_show']) })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ListQuery = z.strictObject({ branchId: uuid, day: DateOnly });
const SettingsBody = z.strictObject({ serviceItemId: uuid.nullable() });

/** Table bookings without a deposit, and the service charge setting. */
@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class ReservationsController {
  constructor(private readonly prisma: PrismaService) {}

  private run<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  private requireBranch(req: AuthzRequest, branchId: string): void {
    if (!inBranchScope(branchScope(req), branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
  }

  @Get('settings')
  @RequirePermission('restaurant.orders.view')
  @BranchShared()
  settings(@Req() req: AuthzRequest) {
    return this.run(req, async (tx) => ({
      serviceItemId: (await tx.restaurantSettings.findFirst())?.serviceItemId ?? null,
    }));
  }

  @Put('settings')
  @RequirePermission('restaurant.settings.manage')
  saveSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) body: z.infer<typeof SettingsBody>,
  ) {
    const ctx = ctxOf(req);
    return this.run(req, async (tx) => {
      const { serviceItemId } = body;
      if (serviceItemId) {
        const item = (await itemsById(tx, [serviceItemId])).get(serviceItemId);
        const stocked = await tx.item.count({ where: { id: serviceItemId, isStocked: true } });
        if (!item || !isSellable(item) || stocked) {
          throw new ConflictException({ code: 'ITEM_NOT_SELLABLE', itemId: serviceItemId });
        }
      }
      await tx.restaurantSettings.upsert({
        where: { tenantId: ctx.tenantId },
        create: { tenantId: ctx.tenantId, serviceItemId },
        update: { serviceItemId },
      });
      await audit(tx, ctx, 'settings.update', 'restaurant_settings', ctx.tenantId, body);
      return body;
    });
  }

  /** The bookings of one day by the company's clock. */
  @Get('reservations')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    this.requireBranch(req, q.branchId);
    return this.run(req, async (tx) => {
      const { timezone } = await tx.tenant.findUniqueOrThrow({
        where: { id: ctxOf(req).tenantId },
        select: { timezone: true },
      });
      const ids = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM restaurant_reservations
         WHERE branch_id = ${q.branchId}::uuid
           AND (at AT TIME ZONE ${timezone})::date = ${q.day}::date`;
      return tx.restaurantReservation.findMany({
        where: { id: { in: ids.map((r) => r.id) } },
        orderBy: [{ at: 'asc' }, { id: 'asc' }],
      });
    });
  }

  @Post('reservations')
  @HttpCode(201)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CreateBody)) body: z.infer<typeof CreateBody>,
  ) {
    this.requireBranch(req, body.branchId);
    const ctx = ctxOf(req);
    return this.run(req, async (tx) => {
      await expectBranch(tx, body.branchId);
      const at = new Date(body.at);
      await this.freeAt(tx, body.branchId, body.tableId, at);
      return tx.restaurantReservation.create({
        data: { ...body, at, tenantId: ctx.tenantId, createdBy: ctx.userId },
        select: { id: true },
      });
    });
  }

  @Patch('reservations/:id')
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PatchBody)) body: z.infer<typeof PatchBody>,
  ) {
    return this.run(req, async (tx) => {
      const old = await tx.restaurantReservation.findUnique({ where: { id } });
      if (!old || !inBranchScope(branchScope(req), old.branchId)) {
        throw new NotFoundException({ code: 'RESERVATION_NOT_FOUND' });
      }
      const at = body.at ? new Date(body.at) : old.at;
      const status = body.status ?? old.status;
      if (status === 'booked' || status === 'seated') {
        const tableId = body.tableId === undefined ? old.tableId : body.tableId;
        await this.freeAt(tx, old.branchId, tableId, at, id);
      }
      await tx.restaurantReservation.update({
        where: { id },
        data: { ...body, at },
        select: { id: true },
      });
      return { id };
    });
  }

  /** A table of this branch with no other booking within a sitting of `at`. */
  private async freeAt(
    tx: TenantTx,
    branchId: string,
    tableId: string | null | undefined,
    at: Date,
    except?: string,
  ): Promise<void> {
    if (!tableId) return;
    // Two bookings of one table wait for each other here.
    await tx.$executeRaw`SELECT 1 FROM restaurant_tables WHERE id = ${tableId}::uuid FOR NO KEY UPDATE`;
    if (!(await tx.restaurantTable.count({ where: { id: tableId, area: { branchId } } }))) {
      throw new NotFoundException({ code: 'TABLE_NOT_FOUND' });
    }
    const clash = await tx.restaurantReservation.count({
      where: {
        tableId,
        status: { in: ['booked', 'seated'] },
        at: { gt: new Date(at.getTime() - SITTING_MS), lt: new Date(at.getTime() + SITTING_MS) },
        ...(except ? { id: { not: except } } : {}),
      },
    });
    if (clash) throw new ConflictException({ code: 'RESERVATION_CLASH' });
  }
}
