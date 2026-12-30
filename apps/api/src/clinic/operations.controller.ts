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
import { BranchScoped, branchScope, scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { STAGES } from './checklist.js';
import { ctxOf, inTenant, need, text, uuid } from './common.js';
import { OperationsService } from './operations.service.js';

const minute = z.number().int().min(0).max(1439);
const RoomFields = {
  name: text(100),
  turnoverMinutes: z.number().int().min(0).max(240),
  outOfServiceNote: text(300).nullable(),
};
const RoomBody = z
  .strictObject({ ...RoomFields, branchId: uuid })
  .partial()
  .required({ branchId: true, name: true });
const RoomPatch = z
  .strictObject({ ...RoomFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const role = z.enum([
  'assistant',
  'anesthetist',
  'scrub_nurse',
  'circulating_nurse',
  'technician',
  'other',
]);
const Team = z
  .array(
    z
      .strictObject({ role, providerId: uuid.optional(), name: text(160).optional() })
      .refine((m) => (m.providerId === undefined) !== (m.name === undefined)),
  )
  .max(20);
const PlanFields = {
  procedureId: uuid,
  surgeonId: uuid,
  date: DateOnly,
  startMinute: minute.nullable(),
  durationMinutes: z.number().int().min(5).max(1440).nullable(),
  roomId: uuid.nullable(),
  anesthesia: z
    .enum(['general', 'spinal', 'epidural', 'regional', 'local', 'sedation', 'none'])
    .nullable(),
  side: z.enum(['left', 'right', 'both', 'na']).nullable(),
  urgent: z.boolean(),
  team: Team,
  ack: z.boolean(),
};
const PlanBody = z
  .strictObject(PlanFields)
  .partial()
  .required({ procedureId: true, surgeonId: true, date: true });
const PlanPatch = z
  .strictObject(PlanFields)
  .partial()
  .refine((b) => Object.keys(b).some((k) => k !== 'ack'));
const TeamBody = z.strictObject({ team: Team });
const CheckBody = z.strictObject({
  stage: z.enum(STAGES),
  answers: z.record(z.string().max(40), z.enum(['done', 'na'])),
  note: text(1000).optional(),
});
const at = z.string().datetime();
const Override = z.strictObject({
  doctorIds: z.tuple([uuid, uuid]).refine(([a, b]) => a !== b),
  reason: text(1000),
});
const StartBody = z.strictObject({ override: Override.optional() });
const DoneBody = z.strictObject({
  report: text(4000).optional(),
  startedAt: at.optional(),
  endedAt: at.optional(),
  override: Override.optional(),
});
const CancelBody = z.strictObject({ reason: text(500) });
const ReportBody = z.strictObject({
  report: text(4000).nullable().optional(),
  findings: text(4000).nullable().optional(),
  complications: text(2000).nullable().optional(),
  bloodLossMl: z.number().int().min(0).max(100_000).nullable().optional(),
  specimens: text(2000).nullable().optional(),
  postop: text(4000).nullable().optional(),
  startedAt: at.optional(),
  endedAt: at.optional(),
});
const BoardQuery = z.strictObject({ date: DateOnly, branchId: uuid.optional() });

/** Whoever sees who is admitted. */
const SEES_STAYS = [
  'clinic.inpatient.manage',
  'clinic.records.view',
  'clinic.billing.collect',
] as const;

/** Operating rooms and operations. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class OperationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly operations: OperationsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('operating-rooms')
  @RequireAnyPermission(...SEES_STAYS, 'clinic.setup.manage')
  rooms(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.operations.rooms(tx));
  }

  @Post('operating-rooms')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createRoom(@Req() req: AuthzRequest, @Body(new ZodPipe(RoomBody)) b: z.infer<typeof RoomBody>) {
    return this.inTenant(req, (tx) => this.operations.createRoom(tx, ctxOf(req), b));
  }

  @Patch('operating-rooms/:id')
  @RequirePermission('clinic.setup.manage')
  async updateRoom(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RoomPatch)) b: z.infer<typeof RoomPatch>,
  ) {
    await this.inTenant(req, (tx) => this.operations.updateRoom(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('operations')
  @BranchScoped()
  @RequireAnyPermission(...SEES_STAYS)
  board(@Req() req: AuthzRequest, @Query(new ZodPipe(BoardQuery)) q: z.infer<typeof BoardQuery>) {
    const records = scopeFor(req.grants!, 'clinic.records.view');
    return this.inTenant(req, (tx) =>
      this.operations.board(tx, ctxOf(req), q, branchScope(req), records),
    );
  }

  @Get('operations/:id')
  @RequirePermission('clinic.records.view')
  operation(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.operations.get(tx, ctxOf(req), id));
  }

  @Post('admissions/:id/operations')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  async schedule(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PlanBody)) b: z.infer<typeof PlanBody>,
  ) {
    need(req, 'clinic.records.view');
    const made = await this.inTenant(req, (tx) => this.operations.schedule(tx, ctxOf(req), id, b));
    return { ok: true, ...made };
  }

  @Patch('operations/:id')
  @RequirePermission('clinic.records.write')
  async reschedule(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PlanPatch)) b: z.infer<typeof PlanPatch>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.operations.reschedule(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Put('operations/:id/team')
  @RequirePermission('clinic.records.write')
  async team(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TeamBody)) b: z.infer<typeof TeamBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.operations.setTeam(tx, ctxOf(req), id, b.team));
    return { ok: true };
  }

  @Post('operations/:id/checks')
  @HttpCode(201)
  @RequireAnyPermission('clinic.records.write', 'clinic.nursing.write')
  async check(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CheckBody)) b: z.infer<typeof CheckBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.operations.check(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('operations/:id/start')
  @HttpCode(200)
  @RequireAnyPermission('clinic.records.write', 'clinic.nursing.write')
  async start(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StartBody)) b: z.infer<typeof StartBody>,
  ) {
    need(req, 'clinic.records.view');
    // Going on without the consents is the doctor's to write.
    if (b.override) need(req, 'clinic.records.write');
    await this.inTenant(req, (tx) => this.operations.start(tx, ctxOf(req), id, b.override));
    return { ok: true };
  }

  @Post('operations/:id/done')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async done(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoneBody)) b: z.infer<typeof DoneBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.operations.done(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('operations/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) b: z.infer<typeof CancelBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.operations.cancel(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Put('operations/:id/report')
  @RequirePermission('clinic.records.write')
  async report(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReportBody)) b: z.infer<typeof ReportBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.operations.report(tx, ctxOf(req), id, b));
    return { ok: true };
  }
}
