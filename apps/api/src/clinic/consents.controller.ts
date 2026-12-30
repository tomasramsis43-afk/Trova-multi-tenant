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
import { ctxOf, inTenant, need, text, uuid } from './common.js';
import { CONSENT_KINDS } from './consent-starters.js';
import { ConsentsService, type Source } from './consents.service.js';

const TemplateFields = {
  titleAr: text(200),
  titleEn: text(200),
  bodyAr: text(10_000),
  bodyEn: text(10_000).nullable(),
  validityDays: z.number().int().min(1).max(365),
};
const TemplateBody = z
  .strictObject({ ...TemplateFields, kind: z.enum(CONSENT_KINDS) })
  .partial()
  .required({ kind: true, titleAr: true, titleEn: true, bodyAr: true });
const TemplatePatch = z
  .strictObject({ ...TemplateFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const StarterBody = z.strictObject({ kind: z.enum(CONSENT_KINDS) });
const SettingsBody = z.strictObject({ requireConsent: z.boolean() });

const one = (b: object, keys: string[]) =>
  keys.filter((k) => (b as Record<string, unknown>)[k] !== undefined).length === 1;

const ListQuery = z
  .strictObject({
    patientId: uuid.optional(),
    appointmentId: uuid.optional(),
    admissionId: uuid.optional(),
    operationId: uuid.optional(),
  })
  .refine((q) => one(q, ['patientId', 'appointmentId', 'admissionId', 'operationId']));
const long = text(4000).nullable().optional();
const ConsentBody = z
  .strictObject({
    templateId: uuid,
    appointmentId: uuid.optional(),
    admissionId: uuid.optional(),
    operationId: uuid.optional(),
    providerId: uuid.optional(),
    language: z.enum(['ar', 'en']).optional(),
    procedureName: text(200).nullable().optional(),
    expected: long,
    risks: long,
    alternatives: long,
    refusal: long,
    notes: long,
    interpreter: text(160).nullable().optional(),
  })
  .refine((b) => one(b, ['appointmentId', 'admissionId', 'operationId']));
const SignatureBody = z.strictObject({
  outcome: z.enum(['signed', 'refused']),
  signedAt: z.string().datetime().optional(),
  patient: z.boolean(),
  guardian: z
    .strictObject({
      name: text(160),
      relationship: text(100),
      idNumber: text(40).nullable().optional(),
    })
    .nullable()
    .optional(),
  reason: text(500).nullable().optional(),
  witnesses: z.tuple([text(160), text(160)]),
  copyRequested: z.boolean(),
  copyGiven: z.boolean(),
});
const WithdrawBody = z.strictObject({ who: text(160), reason: text(500) });
const Reason = z.strictObject({ reason: text(500) });

/** Whoever writes into the file, or nurses it, records what was signed on paper. */
const RECORDS = ['clinic.records.write', 'clinic.nursing.write'] as const;

/** Consent forms and patients' consents. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class ConsentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: ConsentsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('consent-templates')
  @RequireAnyPermission('clinic.records.view', 'clinic.setup.manage')
  templates(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.consents.templates(tx));
  }

  @Post('consent-templates')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createTemplate(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TemplateBody)) b: z.infer<typeof TemplateBody>,
  ) {
    return this.inTenant(req, (tx) => this.consents.createTemplate(tx, ctxOf(req), b));
  }

  @Post('consent-templates/starters')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  addStarter(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(StarterBody)) b: z.infer<typeof StarterBody>,
  ) {
    return this.inTenant(req, (tx) => this.consents.addStarter(tx, ctxOf(req), b.kind));
  }

  @Patch('consent-templates/:id')
  @RequirePermission('clinic.setup.manage')
  async updateTemplate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TemplatePatch)) b: z.infer<typeof TemplatePatch>,
  ) {
    await this.inTenant(req, (tx) => this.consents.updateTemplate(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Put('consent-settings')
  @RequirePermission('clinic.setup.manage')
  async settings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SettingsBody)) b: z.infer<typeof SettingsBody>,
  ) {
    await this.inTenant(req, (tx) => this.consents.setRequired(tx, ctxOf(req), b.requireConsent));
    return { ok: true };
  }

  @Get('consents')
  @RequirePermission('clinic.records.view')
  list(@Req() req: AuthzRequest, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.inTenant(req, (tx) => this.consents.list(tx, ctxOf(req), q as Source));
  }

  @Post('consents')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  prepare(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ConsentBody)) b: z.infer<typeof ConsentBody>,
  ) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.consents.prepare(tx, ctxOf(req), b));
  }

  @Post('consents/:id/signature')
  @HttpCode(200)
  @RequireAnyPermission(...RECORDS)
  async record(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SignatureBody)) b: z.infer<typeof SignatureBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.consents.record(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('consents/:id/withdraw')
  @HttpCode(200)
  @RequireAnyPermission(...RECORDS)
  async withdraw(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(WithdrawBody)) b: z.infer<typeof WithdrawBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.consents.withdraw(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('consents/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.consents.cancel(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
