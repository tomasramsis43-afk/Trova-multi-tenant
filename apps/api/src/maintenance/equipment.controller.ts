import {
  Body,
  Controller,
  Delete,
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
  ctxOf,
  inTenant,
  may,
  needAny,
  text,
  usesParts,
  uuid,
  need,
  quantity,
} from './common.js';
import { EquipmentService } from './equipment.service.js';
import { MetersService } from './meters.service.js';
import { PlansService } from './plans.service.js';

const short = text(200).nullable();
const Fields = {
  name: text(200),
  code: text(40),
  category: short,
  branchId: uuid,
  location: short,
  manufacturer: short,
  model: short,
  serialNo: short,
  purchasedOn: DateOnly.nullable(),
  warrantyUntil: DateOnly.nullable(),
  assetId: uuid.nullable(),
  customerId: uuid.nullable(),
  responsibleId: uuid.nullable(),
  notes: text(2000).nullable(),
  meterUnit: z.enum(['km', 'hour']).nullable(),
};
/** Kilometres or hours, to one decimal. */
const reading = z.string().regex(/^\d{1,10}(\.\d)?$/);
const distance = reading.refine((v) => /[1-9]/.test(v));
const ReadingBody = z.strictObject({
  value: reading,
  correction: z.enum(['replaced', 'mistake']).optional(),
});
const CreateBody = z.strictObject(Fields).partial().required({ name: true, branchId: true });
const UpdateBody = z
  .strictObject({ ...Fields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const PlanFields = {
  title: text(200),
  instructions: text(2000).nullable(),
  every: z.number().int().min(1).max(999),
  unit: z.enum(['day', 'week', 'month', 'year']),
  startsOn: DateOnly,
  leadDays: z.number().int().min(0).max(90),
  fromCompletion: z.boolean(),
  assigneeId: uuid.nullable(),
  meterEvery: distance.nullable(),
  parts: z.array(z.strictObject({ itemId: uuid, qty: quantity })).max(30),
};
const PlanBody = z
  .strictObject({ equipmentId: uuid, ...PlanFields })
  .partial()
  .required({ equipmentId: true, title: true, every: true, unit: true, startsOn: true });
const PlanPatch = z
  .strictObject({ ...PlanFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const ListQuery = z.strictObject({
  q: text(100).optional(),
  active: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
const PartsQuery = z.strictObject({ q: text(100) });
const PlansQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

@Controller('maintenance')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('maintenance')
export class EquipmentController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly equipment: EquipmentService,
    private readonly plans: PlansService,
    private readonly meters: MetersService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('options')
  options(@Req() req: AuthzRequest) {
    needAny(
      req,
      'maintenance.orders.report',
      'maintenance.orders.view',
      'maintenance.orders.manage',
      'maintenance.parts.issue',
      'maintenance.equipment.view',
    );
    return this.inTenant(req, (tx) =>
      this.equipment.options(tx, {
        people: may(req, 'maintenance.orders.manage') || may(req, 'maintenance.equipment.manage'),
        parts: may(req, 'maintenance.parts.issue') && usesParts(req),
      }),
    );
  }

  @Get('plan-parts')
  @RequirePermission('maintenance.equipment.manage')
  partChoices(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PartsQuery)) q: z.infer<typeof PartsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.equipment.partChoices(tx, q.q));
  }

  @Get('assets-options')
  @RequirePermission('maintenance.equipment.manage')
  assetOptions(@Req() req: AuthzRequest) {
    if (!req.access!.modules.has('fixed_assets') || !may(req, 'fixed_assets.assets.view')) {
      return [];
    }
    return this.inTenant(req, (tx) => this.equipment.assetOptions(tx));
  }

  @Get('equipment')
  @RequirePermission('maintenance.equipment.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    const active = q.active === undefined ? undefined : q.active === 'true';
    return this.inTenant(req, (tx) => this.equipment.list(tx, { ...q, active }));
  }

  @Get('equipment/:id')
  @RequirePermission('maintenance.equipment.view')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.equipment.get(tx, canSeeCosts(req), id));
  }

  @Post('equipment')
  @HttpCode(201)
  @RequirePermission('maintenance.equipment.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    return this.inTenant(req, (tx) => this.equipment.create(tx, ctxOf(req), b));
  }

  @Patch('equipment/:id')
  @RequirePermission('maintenance.equipment.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(UpdateBody)) b: z.infer<typeof UpdateBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Delete('equipment/:id')
  @HttpCode(204)
  @RequirePermission('maintenance.equipment.manage')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.equipment.remove(tx, ctxOf(req), id));
  }

  /** Whoever works on a device may note what its meter says. */
  @Post('equipment/:id/readings')
  @HttpCode(201)
  readMeter(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReadingBody)) b: z.infer<typeof ReadingBody>,
  ) {
    needAny(
      req,
      'maintenance.orders.report',
      'maintenance.orders.manage',
      'maintenance.equipment.manage',
    );
    if (b.correction) need(req, 'maintenance.equipment.manage');
    return this.inTenant(req, (tx) => this.meters.read(tx, ctxOf(req), id, b));
  }

  @Get('plans')
  @RequirePermission('maintenance.equipment.view')
  listPlans(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PlansQuery)) q: z.infer<typeof PlansQuery>,
  ) {
    return this.inTenant(req, (tx) => this.plans.list(tx, {}, q.limit));
  }

  @Post('plans')
  @HttpCode(201)
  @RequirePermission('maintenance.equipment.manage')
  createPlan(@Req() req: AuthzRequest, @Body(new ZodPipe(PlanBody)) b: z.infer<typeof PlanBody>) {
    return this.inTenant(req, (tx) => this.plans.create(tx, ctxOf(req), b));
  }

  @Patch('plans/:id')
  @RequirePermission('maintenance.equipment.manage')
  async updatePlan(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PlanPatch)) b: z.infer<typeof PlanPatch>,
  ) {
    await this.inTenant(req, (tx) => this.plans.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Delete('plans/:id')
  @HttpCode(204)
  @RequirePermission('maintenance.equipment.manage')
  async removePlan(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.plans.remove(tx, ctxOf(req), id));
  }

  @Post('plans/:id/order')
  @HttpCode(201)
  @RequirePermission('maintenance.orders.manage')
  orderNow(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.plans.orderNow(tx, ctxOf(req), id));
  }
}
