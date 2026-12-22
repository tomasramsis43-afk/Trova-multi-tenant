import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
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
import { ctxOf, inTenant, text, uuid } from '../website/common.js';
import { ORDER_STATUSES, ShopOrdersService } from './orders.service.js';

const ListQuery = z.strictObject({
  status: z.enum(ORDER_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.number().int().min(1).optional(),
});
const AcceptBody = z.strictObject({ customerId: uuid.nullable().optional() });
const CancelBody = z.strictObject({ reason: text(300).nullable().optional() });

@Controller('shop/orders')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('shop')
export class ShopOrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: ShopOrdersService,
  ) {}

  /** The guard checks one module per route; accepting and invoicing also make sales documents. */
  private needSales(req: AuthzRequest): void {
    if (!req.access!.modules.has('sales')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'sales' });
    }
  }

  @Get()
  @RequirePermission('shop.orders.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return inTenant(this.prisma, req, (tx) => this.orders.list(tx, q));
  }

  @Get(':id')
  @RequirePermission('shop.orders.view')
  one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const canAccept = AuthzService.allows(req.grants!, 'shop.orders.manage');
    return inTenant(this.prisma, req, (tx) => this.orders.one(tx, id, canAccept));
  }

  @Post(':id/accept')
  @HttpCode(200)
  @RequirePermission('shop.orders.manage')
  accept(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AcceptBody)) body: z.infer<typeof AcceptBody>,
  ) {
    this.needSales(req);
    return inTenant(this.prisma, req, (tx) =>
      this.orders.accept(tx, ctxOf(req), id, body.customerId),
    );
  }

  @Post(':id/ship')
  @HttpCode(200)
  @RequirePermission('shop.orders.manage')
  ship(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, (tx) => this.orders.ship(tx, ctxOf(req), id));
  }

  @Post(':id/deliver')
  @HttpCode(200)
  @RequirePermission('shop.orders.manage')
  deliver(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return inTenant(this.prisma, req, (tx) => this.orders.deliver(tx, ctxOf(req), id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('shop.orders.manage')
  cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) body: z.infer<typeof CancelBody>,
  ) {
    return inTenant(this.prisma, req, (tx) =>
      this.orders.cancel(tx, ctxOf(req), id, body.reason ?? null),
    );
  }

  @Post(':id/invoice')
  @HttpCode(201)
  @RequirePermission('shop.orders.manage')
  invoice(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    this.needSales(req);
    if (!AuthzService.allows(req.grants!, 'sales.invoices.create')) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'sales.invoices.create',
      });
    }
    return inTenant(this.prisma, req, (tx) => this.orders.invoice(tx, ctxOf(req), id));
  }
}
