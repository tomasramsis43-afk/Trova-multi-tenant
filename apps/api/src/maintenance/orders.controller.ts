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
import { scopeFor } from '../authz/branch-scope.js';
import { MaintBillingService } from './billing.service.js';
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
  may,
  money,
  need,
  needAny,
  quantity,
  text,
  usesParts,
  uuid,
} from './common.js';
import { expectVisible, lockOrder, OrdersService, type Viewer } from './orders.service.js';
import { PartsService } from './parts.service.js';
import { ReceiveService } from './receive.service.js';
import { MaintQuotesService } from './quotes.service.js';
import { VisitsService } from './visits.service.js';

const instant = z.string().datetime({ offset: true });
const note = text(2000).nullable();

const ReportBody = z.strictObject({
  equipmentId: uuid,
  title: text(200),
  description: note.optional(),
  urgent: z.boolean().optional(),
  downFrom: instant.optional(),
  dueDate: DateOnly.optional(),
  assigneeId: uuid.optional(),
});
const ReceiveBody = z
  .strictObject({
    requestId: uuid,
    customerId: uuid,
    branchId: uuid,
    // A device the customer brought before, or else what a new one is called.
    equipmentId: uuid.optional(),
    name: text(200).optional(),
    serialNo: text(200).optional(),
    title: text(200),
    urgent: z.boolean().optional(),
    dueDate: DateOnly.optional(),
  })
  .refine((b) =>
    b.equipmentId ? b.name === undefined && b.serialNo === undefined : b.name !== undefined,
  );
const PatchBody = z
  .strictObject({
    title: text(200),
    description: note,
    urgent: z.boolean(),
    dueDate: DateOnly.nullable(),
    assigneeId: uuid.nullable(),
    workDone: note,
    vendor: text(200).nullable(),
    labourCost: money,
    externalCost: money,
    downFrom: instant.nullable(),
    downTo: instant.nullable(),
    visitAt: instant.nullable(),
    visitMinutes: z.number().int().min(15).max(1440),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
/** What whoever does the work records about it; the rest is for the manager. */
const WORK_FIELDS = ['workDone', 'vendor', 'downFrom', 'downTo', 'labourCost', 'externalCost'];

const QuoteBody = z.strictObject({
  lines: z
    .array(z.strictObject({ description: text(200), qty: quantity, unitPrice: money }))
    .min(1)
    .max(50),
  taxCodeId: uuid,
  pricesIncludeTax: z.boolean(),
  validUntil: DateOnly,
  notes: note.optional(),
});
const DecisionBody = z.strictObject({
  approved: z.boolean(),
  approverName: text(100).optional(),
  method: z.enum(['in_person', 'phone', 'message']).optional(),
  reason: text(300).optional(),
});

const DayQuery = z.strictObject({ date: DateOnly, mine: z.enum(['true', 'false']).optional() });
const SignBody = z.strictObject({
  signerName: text(100),
  image: z.string().base64().max(90_000),
});
const StartBody = z.strictObject({ date: DateOnly });
const FinishBody = z.strictObject({
  date: DateOnly,
  workDone: note.optional(),
  vendor: text(200).nullable().optional(),
  labourCost: money.optional(),
  externalCost: money.optional(),
  downTo: instant.optional(),
});
const CancelBody = z.strictObject({ reason: text(500).optional() });
const ListQuery = z.strictObject({
  status: z.enum(['open', 'in_progress', 'done', 'cancelled', 'active']).optional(),
  equipmentId: uuid.optional(),
  kind: z.enum(['corrective', 'preventive']).optional(),
  mine: z.enum(['true', 'false']).default('false'),
  unbilled: z.enum(['true', 'false']).default('false'),
  q: text(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const ProfitQuery = z.strictObject({ from: DateOnly.optional(), to: DateOnly.optional() });
const ItemsQuery = z.strictObject({ warehouseId: uuid, q: text(100).optional() });
const IssueBody = z.strictObject({
  requestId: uuid.optional(),
  warehouseId: uuid,
  date: DateOnly,
  lines: z
    .array(z.strictObject({ itemId: uuid, qty: quantity, lotCode: text(60).optional() }))
    .min(1)
    .max(100),
});
const ReturnBody = z.strictObject({
  date: DateOnly,
  reason: text(500).optional(),
  lines: z
    .array(z.strictObject({ lineNo: z.number().int().positive(), qty: quantity }))
    .min(1)
    .max(100)
    .optional(),
});
const InvoiceBody = z.strictObject({
  date: DateOnly,
  warehouseId: uuid,
  /** A service item: every line is billed as it, so no stock leaves a second time. */
  itemId: uuid,
  taxCodeId: uuid,
  parts: z
    .array(
      z.strictObject({
        itemId: uuid,
        unitPrice: money,
        priceIncludesTax: z.literal(true).optional(),
      }),
    )
    .max(100)
    .default([]),
  /** Bill what the customer approved, in place of parts and charges. */
  fromQuote: z.literal(true).optional(),
  charges: z
    .array(
      z.strictObject({
        description: text(200),
        amount: money,
        priceIncludesTax: z.literal(true).optional(),
      }),
    )
    .max(20)
    .default([]),
});

/** A hundred lines are a few hundred statements in one transaction. */
const LONG = { timeout: 60_000 };

const viewerOf = (req: AuthzRequest): Viewer => ({
  userId: req.auth!.userId,
  view: may(req, 'maintenance.orders.view') || may(req, 'maintenance.orders.manage'),
  manage: may(req, 'maintenance.orders.manage'),
  costs: canSeeCosts(req),
  parts: may(req, 'maintenance.parts.issue') && usesParts(req),
});

function needParts(req: AuthzRequest): void {
  const missing = ['inventory', 'accounting'].find((m) => !req.access!.modules.has(m));
  if (missing) throw new ConflictException({ code: 'MODULE_REQUIRED', module: missing });
}

@Controller('maintenance')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('maintenance')
export class MaintOrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly parts: PartsService,
    private readonly billing: MaintBillingService,
    private readonly intake: ReceiveService,
    private readonly visits: VisitsService,
    private readonly quotes: MaintQuotesService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(ctxOf(req), fn, LONG);
  }

  /** The order, locked, if the caller may work on it. */
  private async workable(tx: TenantTx, req: AuthzRequest, id: string) {
    const order = await lockOrder(tx, id);
    this.expectWorker(req, order);
    return order;
  }

  private expectWorker(
    req: AuthzRequest,
    order: { reportedBy: string; assigneeId: string | null },
  ): void {
    const viewer = viewerOf(req);
    expectVisible(order, viewer);
    if (order.assigneeId !== viewer.userId) need(req, 'maintenance.orders.manage');
  }

  // No permission on reading and working: an order can be given to any member, and whoever has
  // none sees and touches only what they reported or were given.
  @Get('orders')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.inTenant(req, (tx) =>
      this.orders.list(tx, ctxOf(req), viewerOf(req), {
        ...q,
        mine: q.mine === 'true',
        unbilled: q.unbilled === 'true',
      }),
    );
  }

  /** What each finished order earned: its invoice less the parts and costs recorded on it. */
  @Get('profit')
  @RequirePermission('maintenance.costs.view')
  profit(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ProfitQuery)) q: z.infer<typeof ProfitQuery>,
  ) {
    needAny(req, 'maintenance.orders.view', 'maintenance.orders.manage');
    const permission = 'sales.invoices.view';
    if (!req.access!.modules.has('sales')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'sales' });
    }
    // Maintenance is company-wide, so a branch's right to invoices is not enough.
    if (scopeFor(req.grants!, permission).kind !== 'company') {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
    }
    return this.inTenant(req, (tx) => this.billing.profit(tx, q));
  }

  /** The day of every technician; whoever may not see all orders gets only their own. */
  @Get('calendar')
  calendar(@Req() req: AuthzRequest, @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>) {
    const viewer = viewerOf(req);
    const own = !viewer.view || q.mine === 'true';
    return this.inTenant(req, async (tx) => {
      const ctx = ctxOf(req);
      const day = await this.visits.day(tx, ctx, viewer, q.date, own ? viewer.userId : undefined);
      const shown = [...day.visits, ...day.unscheduled].map((v) => v.assigneeId);
      return {
        ...day,
        technicians: viewer.view ? await this.visits.technicians(tx, ctx, viewer, shown) : [],
      };
    });
  }

  @Post('orders/:id/signature')
  @HttpCode(201)
  async sign(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SignBody)) b: z.infer<typeof SignBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.visits.sign(tx, ctxOf(req), viewerOf(req), id, b, (order) =>
        this.expectWorker(req, order),
      ),
    );
    return { ok: true };
  }

  @Delete('orders/:id/signature')
  @HttpCode(204)
  @RequirePermission('maintenance.orders.manage')
  async unsign(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.visits.unsign(tx, ctxOf(req), id));
  }

  @Post('orders/:id/quote')
  @HttpCode(201)
  @RequirePermission('maintenance.orders.manage')
  quote(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(QuoteBody)) b: z.infer<typeof QuoteBody>,
  ) {
    return this.inTenant(req, (tx) => this.quotes.create(tx, ctxOf(req), id, b));
  }

  @Post('orders/:id/quote/:quoteId/decision')
  @HttpCode(200)
  @RequirePermission('maintenance.orders.manage')
  async decide(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('quoteId', new ParseUUIDPipe()) quoteId: string,
    @Body(new ZodPipe(DecisionBody)) b: z.infer<typeof DecisionBody>,
  ) {
    await this.inTenant(req, (tx) => this.quotes.decide(tx, ctxOf(req), id, quoteId, b));
    return { ok: true };
  }

  @Delete('orders/:id/quote/:quoteId')
  @HttpCode(204)
  @RequirePermission('maintenance.orders.manage')
  async withdraw(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('quoteId', new ParseUUIDPipe()) quoteId: string,
  ) {
    await this.inTenant(req, (tx) => this.quotes.withdraw(tx, ctxOf(req), id, quoteId));
  }

  @Get('orders/:id')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.orders.get(tx, ctxOf(req), viewerOf(req), id));
  }

  @Post('orders')
  @HttpCode(201)
  report(@Req() req: AuthzRequest, @Body(new ZodPipe(ReportBody)) b: z.infer<typeof ReportBody>) {
    needAny(req, 'maintenance.orders.report', 'maintenance.orders.manage');
    if (b.assigneeId !== undefined || b.dueDate !== undefined) {
      need(req, 'maintenance.orders.manage');
    }
    return this.inTenant(req, (tx) => this.orders.report(tx, ctxOf(req), b));
  }

  /** A customer's device taken in, once however often the request is sent. */
  @Post('receive')
  @HttpCode(201)
  @RequirePermission('maintenance.equipment.manage')
  receive(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ReceiveBody)) b: z.infer<typeof ReceiveBody>,
  ) {
    needAny(req, 'maintenance.orders.report', 'maintenance.orders.manage');
    if (b.dueDate !== undefined) need(req, 'maintenance.orders.manage');
    return this.inTenant(req, (tx) => this.intake.receive(tx, ctxOf(req), b));
  }

  @Patch('orders/:id')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PatchBody)) b: z.infer<typeof PatchBody>,
  ) {
    await this.inTenant(req, async (tx) => {
      const order = await this.workable(tx, req, id);
      if (Object.keys(b).some((k) => !WORK_FIELDS.includes(k))) {
        need(req, 'maintenance.orders.manage');
      }
      checkCostInput(req, b.labourCost, b.externalCost);
      await this.orders.update(tx, ctxOf(req), order, b);
    });
    return { ok: true };
  }

  @Post('orders/:id/start')
  @HttpCode(200)
  start(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StartBody)) b: z.infer<typeof StartBody>,
  ) {
    return this.inTenant(req, async (tx) =>
      this.orders.start(tx, ctxOf(req), await this.workable(tx, req, id), b.date),
    );
  }

  @Post('orders/:id/finish')
  @HttpCode(200)
  finish(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FinishBody)) b: z.infer<typeof FinishBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.orders.finish(tx, ctxOf(req), id, b, (order) => {
        this.expectWorker(req, order);
        checkCostInput(req, b.labourCost, b.externalCost);
      }),
    );
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequirePermission('maintenance.orders.manage')
  cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) b: z.infer<typeof CancelBody>,
  ) {
    return this.inTenant(req, (tx) => this.orders.cancel(tx, ctxOf(req), id, b.reason));
  }

  @Post('orders/:id/reopen')
  @HttpCode(200)
  @RequirePermission('maintenance.orders.manage')
  reopen(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.orders.reopen(tx, ctxOf(req), id));
  }

  @Get('parts-items')
  @RequirePermission('maintenance.parts.issue')
  partsItems(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>,
  ) {
    needParts(req);
    return this.inTenant(req, (tx) => this.parts.items(tx, q.warehouseId, q.q));
  }

  @Post('orders/:id/parts')
  @HttpCode(201)
  @RequirePermission('maintenance.parts.issue')
  issue(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(IssueBody)) b: z.infer<typeof IssueBody>,
  ) {
    needParts(req);
    return this.inTenant(req, (tx) => this.parts.issue(tx, ctxOf(req), viewerOf(req), id, b));
  }

  @Post('orders/:id/parts/:issueId/return')
  @HttpCode(200)
  @RequirePermission('maintenance.parts.issue')
  async giveBack(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('issueId', new ParseUUIDPipe()) issueId: string,
    @Body(new ZodPipe(ReturnBody)) b: z.infer<typeof ReturnBody>,
  ) {
    needParts(req);
    await this.inTenant(req, (tx) =>
      this.parts.giveBack(tx, ctxOf(req), viewerOf(req), id, issueId, b),
    );
    return { ok: true };
  }

  /** A draft sales invoice to the equipment's customer. */
  @Post('orders/:id/invoice')
  @HttpCode(201)
  @RequirePermission('maintenance.orders.manage')
  invoice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(InvoiceBody)) b: z.infer<typeof InvoiceBody>,
  ) {
    const permission = 'sales.invoices.create';
    if (!req.access!.modules.has('sales')) {
      throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'sales' });
    }
    const scope = scopeFor(req.grants!, permission);
    if (scope.kind === 'branches' && !scope.ids.size) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
    }
    return this.inTenant(req, (tx) => this.billing.bill(tx, ctxOf(req), scope, id, b));
  }
}
