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
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, need, text, uuid } from './common.js';
import { ReferralsService, type Source } from './referrals.service.js';

const oneSource = (b: { appointmentId?: string; admissionId?: string }) =>
  (b.appointmentId === undefined) !== (b.admissionId === undefined);
const SourceQuery = z
  .strictObject({ appointmentId: uuid.optional(), admissionId: uuid.optional() })
  .refine(oneSource);
const ReferralBody = z
  .strictObject({
    appointmentId: uuid.optional(),
    admissionId: uuid.optional(),
    providerId: uuid.optional(),
    departmentId: uuid.optional(),
    facility: text(200).optional(),
    kind: z.enum(['consultation', 'transfer']),
    urgency: z.enum(['routine', 'urgent', 'emergency']),
    reason: text(2000),
    summary: text(4000).nullable().optional(),
  })
  .refine(oneSource)
  .refine((b) => [b.providerId, b.departmentId, b.facility].filter(Boolean).length === 1);
const AcceptBody = z.strictObject({
  booking: z
    .strictObject({
      date: DateOnly,
      startMinute: z.number().int().min(0).max(1439).nullable(),
      outsideHours: z.boolean().optional(),
    })
    .optional(),
});
const Reason = z.strictObject({ reason: text(500) });
const AnswerBody = z.strictObject({
  opinion: text(4000),
  recommendations: text(4000).nullable().optional(),
});
const AddendumBody = z.strictObject({ text: text(4000) });

/** Referrals and consultations. Medical: records permissions only. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class ReferralsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly referrals: ReferralsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('referrals')
  @RequirePermission('clinic.records.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(SourceQuery)) q: z.infer<typeof SourceQuery>) {
    return this.inTenant(req, (tx) => this.referrals.list(tx, ctxOf(req), q as Source));
  }

  @Get('referrals/draft')
  @RequirePermission('clinic.records.view')
  draft(@Req() req: AuthzRequest, @Query(new ZodPipe(SourceQuery)) q: z.infer<typeof SourceQuery>) {
    return this.inTenant(req, (tx) => this.referrals.draft(tx, ctxOf(req), q as Source));
  }

  @Get('referrals/inbox')
  @RequirePermission('clinic.records.view')
  inbox(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.referrals.inbox(tx, ctxOf(req)));
  }

  @Get('referrals/:id')
  @RequirePermission('clinic.records.view')
  referral(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.referrals.get(tx, ctxOf(req), id));
  }

  @Post('referrals')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  send(@Req() req: AuthzRequest, @Body(new ZodPipe(ReferralBody)) b: z.infer<typeof ReferralBody>) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.referrals.send(tx, ctxOf(req), b));
  }

  @Post('referrals/:id/accept')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  accept(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AcceptBody)) b: z.infer<typeof AcceptBody>,
  ) {
    need(req, 'clinic.records.view');
    if (b.booking) need(req, 'clinic.appointments.manage');
    return this.inTenant(req, (tx) => this.referrals.accept(tx, ctxOf(req), id, b));
  }

  @Post('referrals/:id/decline')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async decline(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.referrals.decline(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Post('referrals/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.referrals.cancel(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Post('referrals/:id/answer')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async answer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AnswerBody)) b: z.infer<typeof AnswerBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.referrals.answer(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('referrals/:id/addenda')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  async addendum(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AddendumBody)) b: z.infer<typeof AddendumBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.referrals.addendum(tx, ctxOf(req), id, b.text));
    return { ok: true };
  }
}
