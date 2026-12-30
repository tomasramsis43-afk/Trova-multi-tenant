import {
  Body,
  Controller,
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
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  canSeeCosts,
  checkCostInput,
  ctxOf,
  money,
  positive,
  quantity,
  text,
  uuid,
} from './common.js';
import { ManufacturingOrderService } from './order.service.js';
import { PlanningService } from './planning.service.js';
import { ScheduleService } from './schedule.service.js';
import { SubcontractService } from './subcontract.service.js';

const planned = z.strictObject({ itemId: uuid, qty: positive(quantity) });
const PlanFields = {
  plannedQty: positive(quantity),
  warehouseId: uuid,
  outputWarehouseId: uuid.optional(),
  plannedDate: DateOnly,
  notes: text(1000).nullable().optional(),
  materials: z.array(planned).max(200).optional(),
  subcontractorId: uuid.nullable().optional(),
  subcontractFee: money.optional(),
};
const CreateBody = z.strictObject({ itemId: uuid, salesOrderId: uuid.optional(), ...PlanFields });
const UpdateBody = z
  .strictObject(PlanFields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const used = z
  .array(z.strictObject({ itemId: uuid, qty: quantity, lotCode: text(60).optional() }))
  .max(500);
const StartBody = z.strictObject({ date: DateOnly, materials: used });
const lastNo = z.number().int().min(0);
const FinishBody = z
  .strictObject({
    date: DateOnly,
    materials: used,
    outputs: z
      .array(
        z.strictObject({
          qty: positive(quantity),
          lotCode: text(60).optional(),
          expiryDate: DateOnly.optional(),
        }),
      )
      .min(1)
      .max(500),
    scrapQty: quantity.optional(),
    labourCost: money.optional(),
    overheadCost: money.optional(),
    partial: z.boolean().optional(),
    steps: z
      .array(
        z.strictObject({
          no: z.number().int().min(1).max(100),
          minutes: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/),
        }),
      )
      .max(100)
      .optional(),
    byProducts: z
      .array(z.strictObject({ itemId: uuid, qty: quantity }))
      .max(50)
      .optional(),
    expectedNo: lastNo.optional(),
  })
  .refine((b) => !b.partial || b.expectedNo !== undefined, { path: ['expectedNo'] });
const InvoiceBody = z.strictObject({
  itemId: uuid,
  taxCodeId: uuid,
  supplierRef: text(60),
  date: DateOnly,
  amount: positive(money),
});
const CancelBody = z.strictObject({ reason: text(500).optional() });
const ReverseBody = z.strictObject({ date: DateOnly, reason: text(500), expectedNo: lastNo });
const ListQuery = z.strictObject({
  status: z.enum(['planned', 'in_progress', 'done', 'cancelled', 'reversed']).optional(),
  q: text(100).optional(),
  from: DateOnly.optional(),
  to: DateOnly.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const RequirementsQuery = z.strictObject({ warehouseId: uuid.optional() });

/** A finish with hundreds of serial numbers writes thousands of rows in one transaction. */
const LONG = { timeout: 60_000 };

@Controller('manufacturing')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('manufacturing')
export class OrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly planning: PlanningService,
    private readonly orders: ManufacturingOrderService,
    private readonly subcontracts: SubcontractService,
    private readonly schedules: ScheduleService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(ctxOf(req), fn, LONG);
  }

  @Get('schedule')
  @RequirePermission('manufacturing.orders.view')
  schedule(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.schedules.view(tx, req.auth!.tenantId!, 14));
  }

  @Get('options')
  @RequirePermission('manufacturing.orders.view')
  options(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.planning.options(tx));
  }

  @Get('subcontract-options')
  @RequirePermission('purchases.invoices.create')
  subcontractOptions(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.subcontracts.options(tx));
  }

  @Post('orders/:id/subcontract-invoice')
  @HttpCode(201)
  @RequirePermission('purchases.invoices.create')
  subcontractInvoice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(InvoiceBody)) b: z.infer<typeof InvoiceBody>,
  ) {
    return this.inTenant(req, (tx) => this.subcontracts.bill(tx, ctxOf(req), id, b));
  }

  @Get('requirements')
  @RequirePermission('manufacturing.orders.view')
  requirements(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RequirementsQuery)) q: z.infer<typeof RequirementsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.planning.requirements(tx, q.warehouseId));
  }

  @Get('sales-orders/:id/shortages')
  @RequirePermission('manufacturing.orders.manage')
  shortages(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.planning.shortages(tx, id));
  }

  @Get('orders')
  @RequirePermission('manufacturing.orders.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.inTenant(req, (tx) => this.planning.list(tx, canSeeCosts(req), q));
  }

  @Get('orders/:id')
  @RequirePermission('manufacturing.orders.view')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.planning.get(tx, canSeeCosts(req), id));
  }

  @Post('orders')
  @HttpCode(201)
  @RequirePermission('manufacturing.orders.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    checkCostInput(req, b.subcontractFee);
    return this.inTenant(req, (tx) => this.planning.create(tx, ctxOf(req), b));
  }

  @Patch('orders/:id')
  @RequirePermission('manufacturing.orders.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UpdateBody)) b: z.infer<typeof UpdateBody>,
  ) {
    checkCostInput(req, b.subcontractFee);
    return this.inTenant(req, (tx) => this.planning.update(tx, ctxOf(req), id, b));
  }

  @Post('orders/:id/start')
  @HttpCode(200)
  @RequirePermission('manufacturing.orders.manage')
  start(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StartBody)) b: z.infer<typeof StartBody>,
  ) {
    return this.inTenant(req, (tx) => this.orders.start(tx, ctxOf(req), id, b));
  }

  @Post('orders/:id/finish')
  @HttpCode(200)
  @RequirePermission('manufacturing.orders.manage')
  finish(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FinishBody)) b: z.infer<typeof FinishBody>,
  ) {
    checkCostInput(req, b.labourCost, b.overheadCost);
    return this.inTenant(req, (tx) => this.orders.finish(tx, ctxOf(req), id, b));
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('manufacturing.orders.manage')
  cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) b: z.infer<typeof CancelBody>,
  ) {
    return this.inTenant(req, (tx) => this.orders.cancel(tx, ctxOf(req), id, b.reason));
  }

  @Post('orders/:id/reverse')
  @HttpCode(200)
  @RequirePermission('manufacturing.orders.reverse')
  reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) b: z.infer<typeof ReverseBody>,
  ) {
    return this.inTenant(req, (tx) => this.orders.reverse(tx, ctxOf(req), id, b));
  }
}
