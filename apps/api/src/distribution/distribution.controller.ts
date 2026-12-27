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
import { companyDay, ctxOf, inTenant, may, phone, text, uuid } from './common.js';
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

const coordinate = (limit: number) => z.number().min(-limit).max(limit);
const VisitBody = z
  .strictObject({
    customerId: uuid,
    outcome: z.enum(['visited', 'no_sale', 'closed']),
    note: text(500).optional(),
    latitude: coordinate(90).optional(),
    longitude: coordinate(180).optional(),
  })
  .refine((b) => (b.latitude === undefined) === (b.longitude === undefined));

@Controller('distribution')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('distribution')
export class DistributionController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reps: RepsService,
    private readonly routes: RoutesService,
    private readonly visits: VisitsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('reps')
  @RequireAnyPermission('distribution.setup.manage', 'distribution.visits.view')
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
}
