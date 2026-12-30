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
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { CLINIC_STAFF, ctxOf, inTenant, may, need, text, uuid } from './common.js';
import { QualityService, type Viewer } from './quality.service.js';

const type = z.enum([
  'medication',
  'fall',
  'infection',
  'equipment',
  'transfusion',
  'identification',
  'violence',
  'other',
]);
const severity = z.enum(['near_miss', 'no_harm', 'minor', 'moderate', 'severe', 'sentinel']);
const ReportBody = z.strictObject({
  branchId: uuid,
  date: DateOnly,
  minute: z.number().int().min(0).max(1439),
  place: text(200),
  type,
  severity,
  patientId: uuid.nullable().optional(),
  description: text(4000),
  immediateAction: text(2000).nullable().optional(),
  hideReporter: z.boolean().optional(),
});
const ListQuery = z.strictObject({ status: z.enum(['new', 'under_review', 'closed']).optional() });
const ReviewBody = z
  .strictObject({
    type,
    severity,
    assigneeId: uuid.nullable(),
    rootCause: text(4000).nullable(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ActionBody = z.strictObject({ text: text(1000), ownerId: uuid, dueDate: DateOnly });
const DoneBody = z.strictObject({ note: text(2000).nullable().optional() });
const Reason = z.strictObject({ reason: text(500) });

const manage = 'clinic.quality.manage';
const viewer = (req: AuthzRequest): Viewer => ({
  quality: may(req, manage),
  patients: may(req, 'clinic.patients.view'),
});

/**
 * Incident reports. Reading is decided per record (the writer, the reviewer, quality), and so
 * is finishing a corrective action (its owner), so those routes ask for no permission.
 */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class QualityController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly quality: QualityService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('incident-options')
  @RequireAnyPermission(...CLINIC_STAFF)
  options(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.quality.options(tx, ctxOf(req)));
  }

  @Get('quality-members')
  @RequirePermission(manage)
  members(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.quality.members(tx));
  }

  @Post('incidents')
  @HttpCode(201)
  @RequireAnyPermission(...CLINIC_STAFF)
  report(@Req() req: AuthzRequest, @Body(new ZodPipe(ReportBody)) b: z.infer<typeof ReportBody>) {
    if (b.patientId) need(req, 'clinic.patients.view');
    return this.inTenant(req, (tx) => this.quality.report(tx, ctxOf(req), b));
  }

  @Get('incidents')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.inTenant(req, (tx) => this.quality.list(tx, ctxOf(req), viewer(req), q));
  }

  @Get('incidents/:id')
  incident(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.quality.get(tx, ctxOf(req), viewer(req), id));
  }

  @Patch('incidents/:id')
  @RequirePermission(manage)
  async review(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReviewBody)) b: z.infer<typeof ReviewBody>,
  ) {
    await this.inTenant(req, (tx) => this.quality.review(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('incidents/:id/actions')
  @HttpCode(201)
  @RequirePermission(manage)
  async addAction(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ActionBody)) b: z.infer<typeof ActionBody>,
  ) {
    await this.inTenant(req, (tx) => this.quality.addAction(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('incidents/:id/close')
  @HttpCode(200)
  @RequirePermission(manage)
  async close(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.quality.close(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Post('incidents/:id/reopen')
  @HttpCode(200)
  @RequirePermission(manage)
  async reopen(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    await this.inTenant(req, (tx) => this.quality.reopen(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Get('quality-actions/mine')
  mine(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.quality.myActions(tx, ctxOf(req)));
  }

  @Post('quality-actions/:id/done')
  @HttpCode(200)
  async done(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoneBody)) b: z.infer<typeof DoneBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.quality.done(tx, ctxOf(req), id, b.note ?? null, may(req, manage)),
    );
    return { ok: true };
  }

  @Post('quality-actions/:id/cancel')
  @HttpCode(200)
  @RequirePermission(manage)
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    await this.inTenant(req, (tx) => this.quality.cancelAction(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
