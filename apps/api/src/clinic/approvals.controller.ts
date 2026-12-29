import {
  Body,
  Controller,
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
import { ApprovalsService, type ApprovalSource } from './approvals.service.js';
import { ctxOf, inTenant, money, need, seesRecords, text, uuid } from './common.js';

const Source = { appointmentId: uuid.optional(), admissionId: uuid.optional() };
const one = (b: { appointmentId?: string; admissionId?: string }) =>
  Boolean(b.appointmentId) !== Boolean(b.admissionId);
const DraftQuery = z.strictObject(Source).refine(one);
const CreateBody = z
  .strictObject({
    ...Source,
    lines: z
      .array(
        z.union([
          z.strictObject({ kind: z.enum(['visit', 'room']) }),
          z.strictObject({ orderId: uuid }),
          z.strictObject({ operationId: uuid }),
        ]),
      )
      .min(1)
      .max(60),
    note: text(4000).optional(),
  })
  .refine(one);
const ListQuery = z.strictObject({
  ...Source,
  status: z.enum(['requested', 'approved', 'partial', 'rejected', 'cancelled']).optional(),
  insurerId: uuid.optional(),
  from: DateOnly.optional(),
  to: DateOnly.optional(),
});
const ReplyBody = z.strictObject({
  approvalNo: text(50).nullable().optional(),
  lines: z
    .array(z.strictObject({ id: uuid, decision: z.enum(['approved', 'rejected']) }))
    .min(1)
    .max(60),
  approvedAmount: money.nullable().optional(),
  validFrom: DateOnly.nullable().optional(),
  validTo: DateOnly.nullable().optional(),
  note: text(1000).nullable().optional(),
});
const CancelBody = z.strictObject({ reason: text(500) });

const sourceOf = (b: { appointmentId?: string; admissionId?: string }): ApprovalSource =>
  b.appointmentId ? { appointmentId: b.appointmentId } : { admissionId: b.admissionId! };

/** Prior approvals. What is medical in them needs the records permissions on top. */
@Controller('clinic/approvals')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class ApprovalsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly approvals: ApprovalsService,
  ) {}

  private run<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>) {
    return inTenant(this.prisma, req, fn);
  }

  @Get()
  @RequireAnyPermission('clinic.billing.collect', 'clinic.records.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.run(req, (tx) => this.approvals.list(tx, ctxOf(req), q));
  }

  @Get('draft')
  @RequirePermission('clinic.records.write')
  draft(@Req() req: AuthzRequest, @Query(new ZodPipe(DraftQuery)) q: z.infer<typeof DraftQuery>) {
    need(req, 'clinic.records.view');
    return this.run(req, (tx) => this.approvals.draft(tx, ctxOf(req), sourceOf(q)));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(CreateBody)) b: z.infer<typeof CreateBody>) {
    need(req, 'clinic.records.view');
    return this.run(req, (tx) => this.approvals.create(tx, ctxOf(req), sourceOf(b), b));
  }

  @Get(':id')
  @RequireAnyPermission('clinic.billing.collect', 'clinic.records.view')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.run(req, (tx) => this.approvals.get(tx, ctxOf(req), id, seesRecords(req)));
  }

  @Post(':id/reply')
  @HttpCode(200)
  @RequirePermission('clinic.billing.collect')
  async reply(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReplyBody)) b: z.infer<typeof ReplyBody>,
  ) {
    await this.run(req, (tx) => this.approvals.reply(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequireAnyPermission('clinic.billing.collect', 'clinic.records.write')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) b: z.infer<typeof CancelBody>,
  ) {
    await this.run(req, (tx) => this.approvals.cancel(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Post(':id/sent')
  @HttpCode(200)
  @RequireAnyPermission('clinic.billing.collect', 'clinic.records.write')
  async sent(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.run(req, (tx) => this.approvals.sent(tx, ctxOf(req), id));
    return { ok: true };
  }
}
