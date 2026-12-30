import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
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
import { DateOnly } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { requireOwn } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, inBranchScope, scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, isDuplicate, text, uuid } from './common.js';
import { OrdersService } from './orders.service.js';

const Details = {
  guests: z.number().int().min(1).max(999).nullable(),
  customerName: text(200).nullable(),
  phone: text(40).nullable(),
  address: text(500).nullable(),
  notes: text(1000).nullable(),
};
const kind = z.enum(['dine_in', 'takeaway', 'delivery']);
const OrderBody = z
  .strictObject({
    id: uuid,
    branchId: uuid,
    kind,
    tableId: uuid.optional(),
    zoneId: uuid.optional(),
    guests: Details.guests.optional(),
    customerName: Details.customerName.optional(),
    phone: Details.phone.optional(),
    address: Details.address.optional(),
    notes: Details.notes.optional(),
  })
  .refine((o) => (o.kind === 'dine_in') === (o.tableId !== undefined), { path: ['tableId'] })
  .refine((o) => o.kind === 'delivery' || o.zoneId === undefined, { path: ['zoneId'] })
  .refine((o) => o.kind !== 'delivery' || Boolean(o.phone), { path: ['phone'] })
  .refine((o) => o.kind !== 'delivery' || Boolean(o.address), { path: ['address'] });
const OrderPatch = z
  .strictObject({ ...Details, tableId: uuid, zoneId: uuid.nullable() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const FloorQuery = z.strictObject({ branchId: uuid });
const ListQuery = z.strictObject({
  branchId: uuid,
  status: z.enum(['open', 'paid', 'cancelled']).optional(),
  day: DateOnly.optional(),
  kind: kind.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const qty = z.number().int().min(1).max(999);
const note = text(300).nullable();
const LinesBody = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        id: uuid,
        itemId: uuid,
        qty,
        note: note.optional(),
        optionIds: z.array(uuid).max(100).optional(),
      }),
    )
    .min(1)
    .max(100)
    .refine((lines) => new Set(lines.map((l) => l.id)).size === lines.length),
});
const LinePatch = z
  .strictObject({ qty, note })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const MergeBody = z.strictObject({ fromId: uuid });
const VoidBody = z.strictObject({ qty, reason: text(300) });
const ServedBody = z.strictObject({ lineIds: z.array(uuid).min(1).max(200) });
const CancelBody = z.strictObject({ reason: text(300) });

const FireBody = z.strictObject({ course: z.number().int().min(1).max(3) });

@Controller('restaurant')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class OrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  private run<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  /** `run` on one order, which must be of a branch within reach. */
  private onOrder<T>(req: AuthzRequest, id: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.run(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_orders', id, 'ORDER_NOT_FOUND');
      return fn(tx);
    });
  }

  private requireBranch(req: AuthzRequest, branchId: string): void {
    if (!inBranchScope(branchScope(req), branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
  }

  @Get('floor')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  floor(@Req() req: AuthzRequest, @Query(new ZodPipe(FloorQuery)) q: z.infer<typeof FloorQuery>) {
    this.requireBranch(req, q.branchId);
    return this.run(req, (tx) => this.orders.floor(tx, ctxOf(req), q.branchId));
  }

  @Get('orders')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    this.requireBranch(req, q.branchId);
    return this.run(req, (tx) => this.orders.list(tx, ctxOf(req), q));
  }

  @Get('orders/:id')
  @RequirePermission('restaurant.orders.view')
  @BranchScoped()
  detail(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_orders', id, 'ORDER_NOT_FOUND', false);
      return this.orders.detail(tx, ctxOf(req), id);
    });
  }

  @Post('orders')
  @HttpCode(201)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    this.requireBranch(req, body.branchId);
    try {
      // The same id answers again: never with an order of another branch.
      return await this.run(req, async (tx) => {
        await this.ownId(tx, req, body.id);
        return this.orders.create(tx, ctxOf(req), body);
      });
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      // Lost a race: to the same request, to another order on the table, or the id is taken.
      return this.run(req, async (tx) => {
        await this.ownId(tx, req, body.id);
        const existing = await this.orders.created(tx, body.id);
        if (existing) return existing;
        const busy =
          body.tableId &&
          (await tx.restaurantOrder.count({ where: { tableId: body.tableId, status: 'open' } }));
        throw new ConflictException({ code: busy ? 'TABLE_BUSY' : 'ORDER_ID_REUSED' });
      });
    }
  }

  private async ownId(tx: TenantTx, req: AuthzRequest, id: string): Promise<void> {
    const scope = branchScope(req);
    if (scope.kind === 'company') return;
    const found = await tx.restaurantOrder.findUnique({
      where: { id },
      select: { branchId: true },
    });
    if (found && !inBranchScope(scope, found.branchId)) {
      throw new ConflictException({ code: 'ORDER_ID_REUSED' });
    }
  }

  @Patch('orders/:id')
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(OrderPatch)) body: z.infer<typeof OrderPatch>,
  ) {
    try {
      await this.onOrder(req, id, (tx) => this.orders.update(tx, id, body));
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'TABLE_BUSY' });
      throw err;
    }
    return { id };
  }

  @Post('orders/:id/lines')
  @HttpCode(201)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async addLines(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LinesBody)) body: z.infer<typeof LinesBody>,
  ) {
    try {
      return await this.onOrder(req, id, (tx) =>
        this.orders.addLines(tx, ctxOf(req), id, body.lines),
      );
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'LINE_ID_REUSED' });
      throw err;
    }
  }

  @Patch('orders/:id/lines/:lineId')
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async updateLine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body(new ZodPipe(LinePatch)) body: z.infer<typeof LinePatch>,
  ) {
    await this.onOrder(req, id, (tx) => this.orders.updateLine(tx, id, lineId, body));
    return { id: lineId };
  }

  @Delete('orders/:id/lines/:lineId')
  @HttpCode(204)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async removeLine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
  ): Promise<void> {
    await this.onOrder(req, id, (tx) => this.orders.removeLine(tx, id, lineId));
  }

  @Post('orders/:id/merge')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  merge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MergeBody)) body: z.infer<typeof MergeBody>,
  ) {
    return this.onOrder(req, id, async (tx) => {
      await requireOwn(tx, branchScope(req), 'restaurant_orders', body.fromId, 'ORDER_NOT_FOUND');
      return this.orders.merge(tx, ctxOf(req), id, body.fromId);
    });
  }

  @Post('orders/:id/send')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  send(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.onOrder(req, id, (tx) => this.orders.send(tx, id));
  }

  @Post('orders/:id/fire')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  fire(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FireBody)) body: z.infer<typeof FireBody>,
  ) {
    return this.onOrder(req, id, (tx) => this.orders.fire(tx, ctxOf(req), id, body.course));
  }

  @Post('orders/:id/lines/served')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  served(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ServedBody)) body: z.infer<typeof ServedBody>,
  ) {
    return this.onOrder(req, id, (tx) => this.orders.served(tx, id, body.lineIds));
  }

  @Post('orders/:id/lines/:lineId/void')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.void')
  @BranchScoped()
  async voidLine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body(new ZodPipe(VoidBody)) body: z.infer<typeof VoidBody>,
  ) {
    await this.onOrder(req, id, (tx) =>
      this.orders.voidLine(tx, ctxOf(req), id, lineId, body.qty, body.reason),
    );
    return { id: lineId };
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  @BranchScoped()
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>,
  ) {
    const permission = 'restaurant.orders.void';
    const voids = scopeFor(req.grants!, permission);
    await this.onOrder(req, id, async (tx) => {
      // The right to take back what was sent, in the branch of this order.
      const order = await tx.restaurantOrder.findUnique({
        where: { id },
        select: { branchId: true },
      });
      const needVoid = () => {
        if (!order || !inBranchScope(voids, order.branchId)) {
          throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
        }
      };
      await this.orders.cancel(tx, ctxOf(req), id, body.reason, needVoid);
    });
    return { id };
  }
}
