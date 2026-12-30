import {
  Body,
  Controller,
  Get,
  HttpCode,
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
import { CLINIC_STAFF, ctxOf, inTenant, text, uuid } from './common.js';
import { EquipmentService } from './equipment.service.js';

const kind = z.enum(['preventive', 'calibration', 'electrical']);
const Fields = {
  name: text(200),
  category: text(100).nullable(),
  manufacturer: text(100).nullable(),
  model: text(100).nullable(),
  serial: text(100).nullable(),
  branchId: uuid,
  place: text(200).nullable(),
  supplierId: uuid.nullable(),
  purchaseDate: DateOnly.nullable(),
  warrantyUntil: DateOnly.nullable(),
  assetId: uuid.nullable(),
  criticality: z.enum(['low', 'medium', 'high']),
};
const DeviceBody = z.strictObject(Fields).partial().required({ name: true, branchId: true });
const PatchBody = z
  .strictObject(Fields)
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ListQuery = z.strictObject({
  q: text(100).optional(),
  retired: z.enum(['true']).optional(),
});
const DueQuery = z.strictObject({ within: z.coerce.number().int().min(0).max(365).default(30) });
const PlansBody = z.strictObject({
  plans: z
    .array(
      z.strictObject({ kind, intervalDays: z.number().int().min(1).max(3650), nextDue: DateOnly }),
    )
    .max(3)
    .refine((p) => new Set(p.map((x) => x.kind)).size === p.length),
});
const CheckBody = z.strictObject({
  kind,
  date: DateOnly,
  passed: z.boolean(),
  doneBy: text(200),
  notes: text(2000).nullable().optional(),
});
const FaultBody = z.strictObject({ notes: text(2000) });
const StartBody = z.strictObject({ doneBy: text(200) });
const RepairedBody = z.strictObject({ date: DateOnly, doneBy: text(200), notes: text(2000) });
const RetireBody = z.strictObject({ reason: text(500) });

const manage = 'clinic.equipment.manage';

/** Medical equipment. The whole staff sees the list and reports faults. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class EquipmentController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly equipment: EquipmentService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('devices')
  @RequireAnyPermission(...CLINIC_STAFF)
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.inTenant(req, (tx) =>
      this.equipment.list(tx, ctxOf(req).tenantId, { q: q.q, retired: q.retired === 'true' }),
    );
  }

  @Get('devices-due')
  @RequireAnyPermission(...CLINIC_STAFF)
  due(@Req() req: AuthzRequest, @Query(new ZodPipe(DueQuery)) q: z.infer<typeof DueQuery>) {
    return this.inTenant(req, (tx) => this.equipment.due(tx, ctxOf(req).tenantId, q.within));
  }

  @Get('device-options')
  @RequirePermission(manage)
  options(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.equipment.options(tx));
  }

  @Get('devices/:id')
  @RequireAnyPermission(...CLINIC_STAFF)
  device(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.equipment.get(tx, ctxOf(req).tenantId, id));
  }

  @Post('devices')
  @HttpCode(201)
  @RequirePermission(manage)
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(DeviceBody)) b: z.infer<typeof DeviceBody>) {
    return this.inTenant(req, (tx) => this.equipment.create(tx, ctxOf(req), b));
  }

  @Patch('devices/:id')
  @RequirePermission(manage)
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PatchBody)) b: z.infer<typeof PatchBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Put('devices/:id/plans')
  @RequirePermission(manage)
  async plans(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PlansBody)) b: z.infer<typeof PlansBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.savePlans(tx, ctxOf(req), id, b.plans));
    return { ok: true };
  }

  @Post('devices/:id/checks')
  @HttpCode(201)
  @RequirePermission(manage)
  check(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CheckBody)) b: z.infer<typeof CheckBody>,
  ) {
    return this.inTenant(req, (tx) => this.equipment.check(tx, ctxOf(req), id, b));
  }

  @Post('devices/:id/faults')
  @HttpCode(201)
  @RequireAnyPermission(...CLINIC_STAFF)
  async fault(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FaultBody)) b: z.infer<typeof FaultBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.fault(tx, ctxOf(req), id, b.notes));
    return { ok: true };
  }

  @Post('devices/:id/repair-start')
  @HttpCode(200)
  @RequirePermission(manage)
  async start(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StartBody)) b: z.infer<typeof StartBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.repairStart(tx, ctxOf(req), id, b.doneBy));
    return { ok: true };
  }

  @Post('devices/:id/repaired')
  @HttpCode(200)
  @RequirePermission(manage)
  async repaired(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RepairedBody)) b: z.infer<typeof RepairedBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.repaired(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('devices/:id/retire')
  @HttpCode(200)
  @RequirePermission(manage)
  async retire(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RetireBody)) b: z.infer<typeof RetireBody>,
  ) {
    await this.inTenant(req, (tx) => this.equipment.retire(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
