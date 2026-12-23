import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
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
import { AuthzService } from '../authz/authz.service.js';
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
    guests: Details.guests.optional(),
    customerName: Details.customerName.optional(),
    phone: Details.phone.optional(),
    address: Details.address.optional(),
    notes: Details.notes.optional(),
  })
  .refine((o) => (o.kind === 'dine_in') === (o.tableId !== undefined), { path: ['tableId'] })
  .refine((o) => o.kind !== 'delivery' || Boolean(o.phone), { path: ['phone'] })
  .refine((o) => o.kind !== 'delivery' || Boolean(o.address), { path: ['address'] });
const OrderPatch = z
  .strictObject({ ...Details, tableId: uuid })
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
const VoidBody = z.strictObject({ qty, reason: text(300) });
const ServedBody = z.strictObject({ lineIds: z.array(uuid).min(1).max(200) });
const CancelBody = z.strictObject({ reason: text(300) });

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

  @Get('floor')
  @RequirePermission('restaurant.orders.view')
  floor(@Req() req: AuthzRequest, @Query(new ZodPipe(FloorQuery)) q: z.infer<typeof FloorQuery>) {
    return this.run(req, (tx) => this.orders.floor(tx, ctxOf(req), q.branchId));
  }

  @Get('orders')
  @RequirePermission('restaurant.orders.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.run(req, (tx) => this.orders.list(tx, ctxOf(req), q));
  }

  @Get('orders/:id')
  @RequirePermission('restaurant.orders.view')
  detail(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, (tx) => this.orders.detail(tx, ctxOf(req), id));
  }

  @Post('orders')
  @HttpCode(201)
  @RequirePermission('restaurant.orders.manage')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    try {
      return await this.run(req, (tx) => this.orders.create(tx, ctxOf(req), body));
    } catch (err) {
      if (!isDuplicate(err)) throw err;
      // Lost a race: to the same request, to another order on the table, or the id is taken.
      return this.run(req, async (tx) => {
        const existing = await this.orders.created(tx, body.id);
        if (existing) return existing;
        const busy =
          body.tableId &&
          (await tx.restaurantOrder.count({ where: { tableId: body.tableId, status: 'open' } }));
        throw new ConflictException({ code: busy ? 'TABLE_BUSY' : 'ORDER_ID_REUSED' });
      });
    }
  }

  @Patch('orders/:id')
  @RequirePermission('restaurant.orders.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(OrderPatch)) body: z.infer<typeof OrderPatch>,
  ) {
    try {
      await this.run(req, (tx) => this.orders.update(tx, id, body));
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'TABLE_BUSY' });
      throw err;
    }
    return { id };
  }

  @Post('orders/:id/lines')
  @HttpCode(201)
  @RequirePermission('restaurant.orders.manage')
  async addLines(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LinesBody)) body: z.infer<typeof LinesBody>,
  ) {
    try {
      return await this.run(req, (tx) => this.orders.addLines(tx, ctxOf(req), id, body.lines));
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'LINE_ID_REUSED' });
      throw err;
    }
  }

  @Patch('orders/:id/lines/:lineId')
  @RequirePermission('restaurant.orders.manage')
  async updateLine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body(new ZodPipe(LinePatch)) body: z.infer<typeof LinePatch>,
  ) {
    await this.run(req, (tx) => this.orders.updateLine(tx, id, lineId, body));
    return { id: lineId };
  }

  @Delete('orders/:id/lines/:lineId')
  @HttpCode(204)
  @RequirePermission('restaurant.orders.manage')
  async removeLine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
  ): Promise<void> {
    await this.run(req, (tx) => this.orders.removeLine(tx, id, lineId));
  }

  @Post('orders/:id/send')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  send(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, (tx) => this.orders.send(tx, id));
  }

  @Post('orders/:id/lines/served')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  served(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ServedBody)) body: z.infer<typeof ServedBody>,
  ) {
    return this.run(req, (tx) => this.orders.served(tx, id, body.lineIds));
  }

  @Post('orders/:id/lines/:lineId/void')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.void')
  async voidLine(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('lineId', new ParseUUIDPipe()) lineId: string,
    @Body(new ZodPipe(VoidBody)) body: z.infer<typeof VoidBody>,
  ) {
    await this.run(req, (tx) =>
      this.orders.voidLine(tx, ctxOf(req), id, lineId, body.qty, body.reason),
    );
    return { id: lineId };
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('restaurant.orders.manage')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>,
  ) {
    const needVoid = () => {
      const permission = 'restaurant.orders.void';
      if (!AuthzService.allows(req.grants!, permission)) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
      }
    };
    await this.run(req, (tx) => this.orders.cancel(tx, ctxOf(req), id, body.reason, needVoid));
    return { id };
  }
}
