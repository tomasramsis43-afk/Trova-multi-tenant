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
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, need, text, uuid } from './common.js';
import { DiagnosesService, DiagnosisList } from './diagnoses.service.js';
import { InpatientService } from './inpatient.service.js';
import { MedicalReportsService } from './medical-reports.service.js';

const SearchQuery = z.strictObject({ q: text(100) });
const CodesQuery = z.strictObject({
  q: text(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
// Loose on purpose: a bad row is refused by itself, with its reason, not the whole batch.
const cell = z.string().max(2000).nullable().optional();
const ImportBody = z.strictObject({
  rows: z
    .array(z.strictObject({ code: z.string().max(100), nameAr: cell, nameEn: cell }))
    .min(1)
    .max(1000),
});
const CodePatch = z
  .strictObject({
    nameAr: text(200).nullable(),
    nameEn: text(200).nullable(),
    isActive: z.boolean(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const StayDiagnoses = z.strictObject({
  stage: z.enum(['admission', 'discharge']),
  diagnoses: DiagnosisList,
});
const condition = z.enum([
  'improved',
  'recovered',
  'unchanged',
  'against_advice',
  'transferred',
  'deceased',
]);
const long = text(4000).nullable();
/** A field left out stays as it is; null clears it. */
const SummaryBody = z
  .strictObject({
    summary: long,
    condition: condition.nullable(),
    instructions: long,
    dischargeMeds: long,
    followUpDate: DateOnly.nullable(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const kind = z.enum(['medical', 'discharge']);
/** Exactly one of the two names the file. */
const oneSource = (b: { appointmentId?: string; admissionId?: string }) =>
  (b.appointmentId === undefined) !== (b.admissionId === undefined);
const DraftQuery = z
  .strictObject({ appointmentId: uuid.optional(), admissionId: uuid.optional(), kind })
  .refine(oneSource);
const IssueBody = z
  .strictObject({
    appointmentId: uuid.optional(),
    admissionId: uuid.optional(),
    kind,
    recipient: text(200).optional(),
    purpose: text(500).nullable().optional(),
    restDays: z.number().int().min(1).max(365).nullable().optional(),
    restFrom: DateOnly.nullable().optional(),
    complaint: text(2000).nullable().optional(),
    diagnoses: DiagnosisList.optional(),
    details: long.optional(),
    operations: long.optional(),
    condition: condition.nullable().optional(),
    instructions: long.optional(),
    medicines: long.optional(),
    followUpDate: DateOnly.nullable().optional(),
  })
  .refine(oneSource);
const ReportsQuery = z.strictObject({ patientId: uuid });
const Reason = z.strictObject({ reason: text(500) });

const source = (b: { appointmentId?: string; admissionId?: string }) =>
  b.appointmentId ? { appointmentId: b.appointmentId } : { admissionId: b.admissionId! };

/** Diagnosis codes, the diagnoses and summary of a stay, and the printed reports. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class RecordsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly diagnoses: DiagnosesService,
    private readonly inpatient: InpatientService,
    private readonly reports: MedicalReportsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('diagnosis-codes')
  @RequirePermission('clinic.records.view')
  search(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SearchQuery)) q: z.infer<typeof SearchQuery>,
  ) {
    return this.inTenant(req, (tx) => this.diagnoses.search(tx, q.q));
  }

  @Get('diagnosis-codes/own')
  @RequirePermission('clinic.setup.manage')
  codes(@Req() req: AuthzRequest, @Query(new ZodPipe(CodesQuery)) q: z.infer<typeof CodesQuery>) {
    return this.inTenant(req, (tx) => this.diagnoses.list(tx, q));
  }

  @Post('diagnosis-codes/import')
  @HttpCode(200)
  @RequirePermission('clinic.setup.manage')
  importCodes(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ImportBody)) b: z.infer<typeof ImportBody>,
  ) {
    return this.inTenant(req, (tx) => this.diagnoses.import(tx, ctxOf(req), b.rows));
  }

  @Patch('diagnosis-codes/:id')
  @RequirePermission('clinic.setup.manage')
  async updateCode(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CodePatch)) b: z.infer<typeof CodePatch>,
  ) {
    await this.inTenant(req, (tx) => this.diagnoses.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Put('admissions/:id/diagnoses')
  @RequirePermission('clinic.records.write')
  async stayDiagnoses(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StayDiagnoses)) b: z.infer<typeof StayDiagnoses>,
  ) {
    // Nobody overwrites what they may not read.
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) =>
      this.diagnoses.saveStay(tx, ctxOf(req), id, b.stage, b.diagnoses),
    );
    return { ok: true };
  }

  @Put('admissions/:id/discharge-summary')
  @RequirePermission('clinic.records.write')
  async summary(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SummaryBody)) b: z.infer<typeof SummaryBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.inpatient.saveSummary(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('report-draft')
  @RequirePermission('clinic.records.write')
  draft(@Req() req: AuthzRequest, @Query(new ZodPipe(DraftQuery)) q: z.infer<typeof DraftQuery>) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.reports.draft(tx, ctxOf(req), source(q), q.kind));
  }

  @Post('medical-reports')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  issue(@Req() req: AuthzRequest, @Body(new ZodPipe(IssueBody)) b: z.infer<typeof IssueBody>) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.reports.issue(tx, ctxOf(req), { ...b, ...source(b) }));
  }

  @Get('medical-reports')
  @RequirePermission('clinic.records.view')
  list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ReportsQuery)) q: z.infer<typeof ReportsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.reports.list(tx, ctxOf(req), q.patientId));
  }

  @Get('medical-reports/:id')
  @RequirePermission('clinic.records.view')
  report(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.reports.get(tx, ctxOf(req), id));
  }

  @Post('medical-reports/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.reports.cancel(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
