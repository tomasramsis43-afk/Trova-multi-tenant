import {
  Body,
  Controller,
  ForbiddenException,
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
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { companyDay, ctxOf, inTenant, may, NO_SALE_REASONS, phone, text, uuid } from './common.js';
import { LoadsService } from './loads.service.js';
import { OpsService } from './ops.service.js';
import { PhoneService } from './phone.service.js';
import { SettlementsService } from './settlements.service.js';
import { RepsService } from './reps.service.js';
import { RoutesService } from './routes.service.js';
import { VisitsService } from './visits.service.js';

const RepFields = {
  name: text(120),
  userId: uuid.nullable(),
  phone: phone.nullable(),
  vehiclePlate: text(30).nullable(),
};
const RepBody = z
  .strictObject({ ...RepFields, branchId: uuid })
  .partial()
  .required({ name: true, branchId: true });
const RepPatch = z
  .strictObject({ ...RepFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const weekdays = z.array(z.number().int().min(0).max(6)).min(1).max(7);
const RouteFields = { name: text(120), repId: uuid, weekdays };
const RouteBody = z.strictObject(RouteFields);
const RoutePatch = z
  .strictObject({ ...RouteFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const StopsBody = z.strictObject({ customerIds: z.array(uuid).max(300) });
const CustomersQuery = z.strictObject({ q: text(100).optional() });
const DayQuery = z.strictObject({ date: DateOnly.optional(), repId: uuid.optional() });

const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const ItemsQuery = z.strictObject({ q: text(100).optional() });
const RequestBody = z.strictObject({
  lines: z
    .array(z.strictObject({ itemId: uuid, qty: qty.refine((v) => /[1-9]/.test(v)) }))
    .min(1)
    .max(200),
  note: text(500).optional(),
});
const MovedLine = z.strictObject({
  itemId: uuid,
  qty,
  lotCode: text(80).optional(),
  expiryDate: DateOnly.optional(),
});
const movedLines = z.array(MovedLine).min(1).max(300);
const ApproveBody = z.strictObject({ fromWarehouseId: uuid, lines: movedLines });
/** `id` is chosen by the client: sending the same one again moves nothing. */
const VanBody = z.strictObject({
  id: uuid,
  repId: uuid,
  direction: z.enum(['load', 'unload']),
  warehouseId: uuid,
  lines: movedLines,
});
const SwapBody = z.strictObject({
  id: uuid,
  repId: uuid,
  toRepId: uuid,
  lines: movedLines,
});
const LoadsQuery = z.strictObject({
  repId: uuid.optional(),
  status: z.enum(['requested', 'loaded', 'rejected']).optional(),
});
const LotsQuery = z.strictObject({ warehouseId: uuid, itemId: uuid });

const coordinate = (limit: number) => z.number().min(-limit).max(limit);
const VisitBody = z
  .strictObject({
    customerId: uuid,
    outcome: z.enum(['visited', 'no_sale', 'closed']),
    reason: z.enum(NO_SALE_REASONS).optional(),
    note: text(500).optional(),
    latitude: coordinate(90).optional(),
    longitude: coordinate(180).optional(),
  })
  .refine((b) => (b.latitude === undefined) === (b.longitude === undefined));

const amount = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const positive = amount.refine((v) => Number(v) > 0);
const OpBase = { id: uuid, at: z.iso.datetime(), customerId: uuid };
const Op = z.discriminatedUnion('kind', [
  z.strictObject({
    ...OpBase,
    kind: z.literal('sale'),
    lines: z
      .array(
        z.strictObject({
          itemId: uuid,
          qty: positive,
          unitPrice: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/),
          priceIncludesTax: z.literal(true).optional(),
          taxCodeId: uuid,
          lotCode: text(60).optional(),
          /** What an offer took off, in the price's own terms. */
          discount: z
            .string()
            .regex(/^\d{1,12}(\.\d{1,6})?$/)
            .optional(),
        }),
      )
      .min(1)
      .max(100),
    total: amount,
    paid: amount,
  }),
  z.strictObject({ ...OpBase, kind: z.literal('collect'), amount: positive }),
  z.strictObject({
    ...OpBase,
    kind: z.literal('return'),
    invoiceId: uuid,
    lines: z
      .array(z.strictObject({ invoiceLineNo: z.number().int().positive(), qty: positive }))
      .min(1)
      .max(100),
    reason: text(300),
    condition: z.enum(['good', 'damaged', 'expired']).optional(),
  }),
  z.strictObject({
    ...OpBase,
    kind: z.literal('visit'),
    outcome: z.enum(['visited', 'no_sale', 'closed']),
    reason: z.enum(NO_SALE_REASONS).optional(),
    note: text(500).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  }),
]);
// Each is checked on its own, so that one the server cannot read does not stop the others.
const OpsBody = z.strictObject({
  ops: z
    .array(z.looseObject({ id: uuid }))
    .min(1)
    .max(50),
});

const counted = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const SettlementBody = z.strictObject({
  id: uuid,
  repId: uuid,
  cashReceived: counted,
  date: z.iso.date().optional(),
  accountId: uuid.optional(),
  counts: z
    .array(z.strictObject({ itemId: uuid, lotCode: text(80).optional(), qty: counted }))
    .max(2000)
    .optional(),
  offsetAccountId: uuid.optional(),
  note: text(500).optional(),
});

@Controller('distribution')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('distribution')
export class DistributionController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reps: RepsService,
    private readonly routes: RoutesService,
    private readonly visits: VisitsService,
    private readonly loads: LoadsService,
    private readonly phoneData: PhoneService,
    private readonly ops: OpsService,
    private readonly settlements: SettlementsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('reps')
  @RequireAnyPermission(
    'distribution.setup.manage',
    'distribution.visits.view',
    'distribution.load.manage',
    'distribution.settle.manage',
  )
  listReps(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.reps.list(tx));
  }

  @Get('members')
  @RequirePermission('distribution.setup.manage')
  members(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.reps.members(tx));
  }

  @Post('reps')
  @HttpCode(201)
  @RequirePermission('distribution.setup.manage')
  createRep(@Req() req: AuthzRequest, @Body(new ZodPipe(RepBody)) b: z.infer<typeof RepBody>) {
    return this.inTenant(req, (tx) => this.reps.create(tx, ctxOf(req), b));
  }

  @Patch('reps/:id')
  @RequirePermission('distribution.setup.manage')
  async updateRep(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RepPatch)) b: z.infer<typeof RepPatch>,
  ) {
    await this.inTenant(req, (tx) => this.reps.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('routes')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
  listRoutes(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.routes.list(tx));
  }

  @Get('routes/:id')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
  route(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.routes.one(tx, id));
  }

  @Get('customers')
  @RequirePermission('distribution.setup.manage')
  customers(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(CustomersQuery)) q: z.infer<typeof CustomersQuery>,
  ) {
    return this.inTenant(req, (tx) => this.routes.customers(tx, q.q));
  }

  @Post('routes')
  @HttpCode(201)
  @RequirePermission('distribution.setup.manage')
  createRoute(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RouteBody)) b: z.infer<typeof RouteBody>,
  ) {
    return this.inTenant(req, (tx) => this.routes.create(tx, ctxOf(req), b));
  }

  @Patch('routes/:id')
  @RequirePermission('distribution.setup.manage')
  async updateRoute(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RoutePatch)) b: z.infer<typeof RoutePatch>,
  ) {
    await this.inTenant(req, (tx) => this.routes.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Put('routes/:id/stops')
  @RequirePermission('distribution.setup.manage')
  async stops(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StopsBody)) b: z.infer<typeof StopsBody>,
  ) {
    await this.inTenant(req, (tx) => this.routes.setStops(tx, ctxOf(req), id, b.customerIds));
    return { ok: true };
  }

  /** The rep's own day; with `repId`, someone else's, for who follows the reps. */
  @Get('round')
  @RequireAnyPermission('distribution.route.work', 'distribution.visits.view')
  round(@Req() req: AuthzRequest, @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>) {
    return this.inTenant(req, async (tx) => {
      const ctx = ctxOf(req);
      const date = q.date ?? (await companyDay(tx, ctx.tenantId));
      const own = await this.visits.own(tx, ctx.userId);
      let repId = own?.id;
      if (q.repId && q.repId !== own?.id) {
        if (!may(req, 'distribution.visits.view')) {
          throw new ForbiddenException({
            code: 'PERMISSION_DENIED',
            permission: 'distribution.visits.view',
          });
        }
        repId = q.repId;
      }
      if (!repId) return { date, rep: null, stops: [] };
      const rep = await tx.distRep.findUnique({
        where: { id: repId },
        select: { id: true, name: true },
      });
      if (!rep) throw new NotFoundException({ code: 'REP_NOT_FOUND' });
      return { date, rep, stops: await this.visits.round(tx, repId, date) };
    });
  }

  @Get('summary')
  @RequirePermission('distribution.visits.view')
  summary(@Req() req: AuthzRequest, @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>) {
    return this.inTenant(req, async (tx) => {
      const date = q.date ?? (await companyDay(tx, ctxOf(req).tenantId));
      return { date, reps: await this.visits.summary(tx, date) };
    });
  }

  @Post('visits')
  @HttpCode(201)
  @RequirePermission('distribution.route.work')
  visit(@Req() req: AuthzRequest, @Body(new ZodPipe(VisitBody)) b: z.infer<typeof VisitBody>) {
    return this.inTenant(req, async (tx) => {
      const own = await this.visits.own(tx, ctxOf(req).userId);
      if (!own) throw new ForbiddenException({ code: 'NOT_A_REP' });
      return this.visits.record(tx, ctxOf(req), own.id, b);
    });
  }

  /** The rep sees their own van and requests; who loads or follows sees any. */
  private async repFor(tx: TenantTx, req: AuthzRequest, asked?: string): Promise<string | null> {
    const own = await this.visits.own(tx, ctxOf(req).userId);
    if (!asked || asked === own?.id) return own?.id ?? null;
    if (may(req, 'distribution.load.manage') || may(req, 'distribution.visits.view')) return asked;
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: 'distribution.visits.view',
    });
  }

  @Get('van')
  @RequireAnyPermission(
    'distribution.route.work',
    'distribution.load.manage',
    'distribution.visits.view',
  )
  van(@Req() req: AuthzRequest, @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>) {
    return this.inTenant(req, async (tx) => {
      const repId = await this.repFor(tx, req, q.repId);
      if (!repId) return { repId, warehouseId: null, items: [] };
      return {
        repId,
        warehouseId: await this.loads.van(tx, repId),
        items: await this.loads.stock(tx, repId),
      };
    });
  }

  @Get('items')
  @RequireAnyPermission(
    'distribution.route.work',
    'distribution.load.manage',
    'distribution.setup.manage',
  )
  items(@Req() req: AuthzRequest, @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>) {
    return this.inTenant(req, (tx) => this.loads.items(tx, q.q));
  }

  @Get('stores')
  @RequirePermission('distribution.load.manage')
  stores(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.loads.stores(tx));
  }

  @Get('lots')
  @RequirePermission('distribution.load.manage')
  lots(@Req() req: AuthzRequest, @Query(new ZodPipe(LotsQuery)) q: z.infer<typeof LotsQuery>) {
    return this.inTenant(req, (tx) => this.loads.lots(tx, q.warehouseId, q.itemId));
  }

  @Get('loads')
  @RequireAnyPermission(
    'distribution.route.work',
    'distribution.load.manage',
    'distribution.visits.view',
  )
  listLoads(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(LoadsQuery)) q: z.infer<typeof LoadsQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      const all = may(req, 'distribution.load.manage') || may(req, 'distribution.visits.view');
      const repId = all && !q.repId ? undefined : await this.repFor(tx, req, q.repId);
      if (repId === null) return [];
      return this.loads.list(tx, repId, q.status);
    });
  }

  @Post('loads')
  @HttpCode(201)
  @RequirePermission('distribution.route.work')
  requestLoad(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RequestBody)) b: z.infer<typeof RequestBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      const own = await this.visits.own(tx, ctxOf(req).userId);
      if (!own) throw new ForbiddenException({ code: 'NOT_A_REP' });
      return this.loads.request(tx, ctxOf(req), own.id, b);
    });
  }

  @Post('loads/:id/approve')
  @HttpCode(200)
  @RequirePermission('distribution.load.manage')
  approveLoad(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ApproveBody)) b: z.infer<typeof ApproveBody>,
  ) {
    return this.inTenant(req, (tx) => this.loads.approve(tx, ctxOf(req), id, b));
  }

  @Post('loads/:id/reject')
  @HttpCode(200)
  @RequirePermission('distribution.load.manage')
  async rejectLoad(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.loads.reject(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Post('van-moves')
  @HttpCode(200)
  @RequirePermission('distribution.load.manage')
  move(@Req() req: AuthzRequest, @Body(new ZodPipe(VanBody)) b: z.infer<typeof VanBody>) {
    return this.inTenant(req, async (tx) => ({
      transferId: await this.loads.move(
        tx,
        ctxOf(req),
        b.repId,
        b.direction,
        b.warehouseId,
        b.lines,
        b.id,
      ),
    }));
  }

  @Post('van-swaps')
  @HttpCode(200)
  @RequirePermission('distribution.load.manage')
  swap(@Req() req: AuthzRequest, @Body(new ZodPipe(SwapBody)) b: z.infer<typeof SwapBody>) {
    return this.inTenant(req, async (tx) => ({
      transferId: await this.loads.swap(tx, ctxOf(req), b.repId, b.toRepId, b.lines, b.id),
    }));
  }

  /** The signed-in rep, for the routes only a rep's own phone calls. */
  private async ownRep(tx: TenantTx, userId: string) {
    // A stopped rep's phone may still hold work done before: it is taken in and held for review.
    const own = await tx.distRep.findFirst({ where: { userId } });
    if (!own) throw new ForbiddenException({ code: 'NOT_A_REP' });
    return own;
  }

  @Get('phone')
  @RequirePermission('distribution.route.work')
  snapshot(@Req() req: AuthzRequest) {
    const ctx = ctxOf(req);
    return this.prisma.forContext(
      ctx,
      async (tx) => {
        const rep = await this.ownRep(tx, ctx.userId);
        if (!rep.isActive) throw new ForbiddenException({ code: 'NOT_A_REP' });
        return this.phoneData.snapshot(tx, ctx.tenantId, rep);
      },
      { timeout: 30_000 },
    );
  }

  @Post('phone/ops')
  @HttpCode(200)
  @RequirePermission('distribution.route.work')
  async submitOps(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OpsBody)) b: z.infer<typeof OpsBody>,
  ) {
    const ctx = ctxOf(req);
    const rep = await this.inTenant(req, (tx) => this.ownRep(tx, ctx.userId));
    const read = b.ops.map((raw) => ({ id: raw.id, parsed: Op.safeParse(raw) }));
    const good = read.flatMap((r) => (r.parsed.success ? [r.parsed.data] : []));
    const done = await this.ops.submit(ctx, rep, good);
    const bad = read
      .filter((r) => !r.parsed.success)
      .map((r) => ({ id: r.id, status: 'refused', errorCode: 'VALIDATION_FAILED', number: null }));
    return { results: [...done, ...bad] };
  }

  @Get('ops')
  @RequirePermission('distribution.visits.view')
  refusedOps(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.ops.refused(tx));
  }

  @Post('ops/:id/retry')
  @HttpCode(200)
  @RequirePermission('distribution.setup.manage')
  retryOp(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.ops.retry(ctxOf(req), id);
  }

  @Post('ops/:id/void')
  @HttpCode(200)
  @RequirePermission('distribution.setup.manage')
  async voidOp(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.ops.void(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Get('settlements/:repId/day')
  @RequirePermission('distribution.settle.manage')
  settlementDay(
    @Req() req: AuthzRequest,
    @Param('repId', new ParseUUIDPipe()) repId: string,
    @Query('date') date?: string,
  ) {
    const wanted = date && z.iso.date().safeParse(date).success ? date : undefined;
    return this.inTenant(req, (tx) => this.settlements.day(tx, ctxOf(req).tenantId, repId, wanted));
  }

  @Post('settlements')
  @HttpCode(201)
  @RequirePermission('distribution.settle.manage')
  settle(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettlementBody)) b: z.infer<typeof SettlementBody>,
  ) {
    return this.inTenant(req, (tx) => this.settlements.settle(tx, ctxOf(req), b));
  }
}
