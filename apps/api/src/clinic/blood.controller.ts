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
import { ABOS, BEDSIDE_CHECKS, COMPONENTS, DONOR_QUESTIONS, SCREENS } from './blood-rules.js';
import { BloodService } from './blood.service.js';
import { ctxOf, inTenant, may, need, phone, text, uuid } from './common.js';

const component = z.enum(COMPONENTS);
const abo = z.enum(ABOS);
const UnitBody = z.strictObject({
  unitNo: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9/-]{0,39}$/),
  component,
  abo,
  rhPositive: z.boolean(),
  volumeMl: z.number().int().min(1).max(1000),
  collectedOn: DateOnly,
  expiresOn: DateOnly,
  sourceName: text(160).optional(),
  donationId: uuid.optional(),
  place: text(100),
});
const UnitQuery = z.strictObject({
  status: z.enum(['stock', 'issued', 'transfused', 'discarded']).optional(),
  q: text(40).optional(),
});
const ScreeningBody = z.strictObject(
  Object.fromEntries(SCREENS.map((k) => [k, z.boolean()])) as Record<
    (typeof SCREENS)[number],
    z.ZodBoolean
  >,
);
const Reason = z.strictObject({ reason: text(500) });
const DonorQuery = z.strictObject({ q: text(100).optional() });
const DonorBody = z.strictObject({
  name: text(160),
  phone: phone.optional(),
  nationalId: text(30).optional(),
  birthDate: DateOnly.optional(),
  gender: z.enum(['male', 'female']).optional(),
});
const DonationBody = z.strictObject({
  answers: z.strictObject(
    Object.fromEntries(DONOR_QUESTIONS.map((k) => [k, z.boolean()])) as Record<
      (typeof DONOR_QUESTIONS)[number],
      z.ZodBoolean
    >,
  ),
  note: text(1000).optional(),
});
const GroupBody = z.strictObject({ abo, rhPositive: z.boolean(), note: text(500).optional() });
const RequestBody = z.strictObject({
  branchId: uuid,
  patientId: uuid,
  admissionId: uuid.optional(),
  emergencyId: uuid.optional(),
  operationId: uuid.optional(),
  component,
  units: z.number().int().min(1).max(20),
  urgency: z.enum(['routine', 'urgent', 'emergency']),
  reason: text(1000),
  emergencyReason: text(1000).optional(),
});
const RequestQuery = z.strictObject({ all: z.enum(['true']).optional() });
const CrossmatchBody = z.strictObject({ unitId: uuid, compatible: z.boolean() });
const IssueBody = z.strictObject({ unitId: uuid, collectedBy: text(160) });
const ReturnBody = z.strictObject({ restock: z.boolean(), note: text(500) });
/** Every line of the bedside check, each ticked. */
const confirmed = z.strictObject(
  Object.fromEntries(BEDSIDE_CHECKS.map((k) => [k, z.literal(true)])) as Record<
    (typeof BEDSIDE_CHECKS)[number],
    z.ZodLiteral<true>
  >,
);
const vitals = z.strictObject({
  temperature: z.string().regex(/^(3\d|4[0-4])(\.\d)?$/),
  pulse: z.number().int().min(20).max(300),
  bp: z.string().regex(/^\d{2,3}\/\d{2,3}$/),
});
const CheckBody = z.strictObject({ confirmed, vitals });
const StartBody = z.strictObject({ confirmed });
const FinishBody = z.strictObject({ vitals, note: text(1000).optional() });
const ReactionBody = z.strictObject({
  symptoms: text(2000),
  severity: z.enum(['no_harm', 'minor', 'moderate', 'severe', 'sentinel']),
  action: text(1000).optional(),
});
const BillBody = z.strictObject({ serviceId: uuid });

const bank = 'clinic.blood.manage';
/** The bank, and whoever reads the medical file. */
const READERS = [bank, 'clinic.records.view'] as const;
const WARD = ['clinic.records.write', 'clinic.nursing.write'] as const;
const BILLERS = [bank, 'clinic.billing.collect'] as const;

/** The blood bank. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class BloodController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly blood: BloodService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  private async done(req: AuthzRequest, fn: (tx: TenantTx) => Promise<unknown>) {
    await this.inTenant(req, fn);
    return { ok: true };
  }

  @Get('blood/stock')
  @RequireAnyPermission(...READERS)
  stock(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.blood.stock(tx, ctxOf(req)));
  }

  @Get('blood/units')
  @RequirePermission(bank)
  units(@Req() req: AuthzRequest, @Query(new ZodPipe(UnitQuery)) q: z.infer<typeof UnitQuery>) {
    return this.inTenant(req, (tx) => this.blood.units(tx, ctxOf(req), q));
  }

  @Get('blood/units/:id')
  @RequirePermission(bank)
  unit(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.blood.getUnit(tx, ctxOf(req), id));
  }

  @Post('blood/units')
  @HttpCode(201)
  @RequirePermission(bank)
  addUnit(@Req() req: AuthzRequest, @Body(new ZodPipe(UnitBody)) b: z.infer<typeof UnitBody>) {
    return this.inTenant(req, (tx) => this.blood.addUnit(tx, ctxOf(req), b));
  }

  @Post('blood/units/:id/screening')
  @HttpCode(200)
  @RequirePermission(bank)
  screening(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ScreeningBody)) b: z.infer<typeof ScreeningBody>,
  ) {
    return this.inTenant(req, async (tx) => ({
      ok: true,
      recipients: await this.blood.screen(tx, ctxOf(req), id, b),
    }));
  }

  @Post('blood/units/:id/discard')
  @HttpCode(200)
  @RequirePermission(bank)
  discard(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    return this.done(req, (tx) => this.blood.discard(tx, ctxOf(req), id, b.reason));
  }

  @Get('blood/donors')
  @RequirePermission(bank)
  donors(@Req() req: AuthzRequest, @Query(new ZodPipe(DonorQuery)) q: z.infer<typeof DonorQuery>) {
    return this.inTenant(req, (tx) => this.blood.donors(tx, q.q));
  }

  @Get('blood/donors/:id')
  @RequirePermission(bank)
  donor(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.blood.donor(tx, ctxOf(req), id));
  }

  @Post('blood/donors')
  @HttpCode(201)
  @RequirePermission(bank)
  addDonor(@Req() req: AuthzRequest, @Body(new ZodPipe(DonorBody)) b: z.infer<typeof DonorBody>) {
    return this.inTenant(req, (tx) => this.blood.addDonor(tx, ctxOf(req), b));
  }

  @Post('blood/donors/:id/donations')
  @HttpCode(201)
  @RequirePermission(bank)
  donate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DonationBody)) b: z.infer<typeof DonationBody>,
  ) {
    return this.inTenant(req, (tx) => this.blood.donate(tx, ctxOf(req), id, b));
  }

  @Get('patients/:id/blood')
  @RequireAnyPermission(...READERS)
  patient(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.blood.patient(tx, ctxOf(req), id));
  }

  @Post('patients/:id/blood-group')
  @HttpCode(201)
  @RequirePermission(bank)
  verifyGroup(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(GroupBody)) b: z.infer<typeof GroupBody>,
  ) {
    return this.done(req, (tx) => this.blood.verifyGroup(tx, ctxOf(req), id, b));
  }

  @Get('blood/requests')
  @RequireAnyPermission(...READERS)
  requests(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RequestQuery)) q: z.infer<typeof RequestQuery>,
  ) {
    return this.inTenant(req, (tx) =>
      this.blood.requests(tx, ctxOf(req), { all: q.all === 'true' }),
    );
  }

  @Get('blood/requests/:id')
  @RequireAnyPermission(...READERS)
  request(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const rights = { bank: may(req, bank), bill: BILLERS.some((p) => may(req, p)) };
    return this.inTenant(req, (tx) => this.blood.get(tx, ctxOf(req), id, rights));
  }

  @Post('blood/requests')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(RequestBody)) b: z.infer<typeof RequestBody>) {
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.blood.create(tx, ctxOf(req), b));
  }

  @Post('blood/requests/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    return this.done(req, (tx) => this.blood.cancel(tx, ctxOf(req), id, b.reason));
  }

  @Post('blood/requests/:id/emergency')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  emergency(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    return this.done(req, (tx) => this.blood.releaseEmergency(tx, ctxOf(req), id, b.reason));
  }

  @Post('blood/requests/:id/crossmatch')
  @HttpCode(200)
  @RequirePermission(bank)
  crossmatch(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CrossmatchBody)) b: z.infer<typeof CrossmatchBody>,
  ) {
    return this.done(req, (tx) => this.blood.crossmatch(tx, ctxOf(req), id, b));
  }

  @Post('blood/requests/:id/issue')
  @HttpCode(200)
  @RequirePermission(bank)
  issue(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(IssueBody)) b: z.infer<typeof IssueBody>,
  ) {
    return this.done(req, (tx) => this.blood.issue(tx, ctxOf(req), id, b));
  }

  @Post('blood/allocations/:id/release')
  @HttpCode(200)
  @RequirePermission(bank)
  unreserve(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.done(req, (tx) => this.blood.unreserve(tx, ctxOf(req), id));
  }

  @Post('blood/allocations/:id/return')
  @HttpCode(200)
  @RequirePermission(bank)
  giveBack(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReturnBody)) b: z.infer<typeof ReturnBody>,
  ) {
    return this.done(req, (tx) => this.blood.giveBack(tx, ctxOf(req), id, b));
  }

  @Post('blood/allocations/:id/check')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  check(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CheckBody)) b: z.infer<typeof CheckBody>,
  ) {
    need(req, 'clinic.records.view');
    return this.done(req, (tx) => this.blood.check(tx, ctxOf(req), id, b.vitals));
  }

  @Post('blood/allocations/:id/start')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  start(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StartBody)) _b: z.infer<typeof StartBody>,
  ) {
    need(req, 'clinic.records.view');
    return this.done(req, (tx) => this.blood.start(tx, ctxOf(req), id));
  }

  @Post('blood/allocations/:id/finish')
  @HttpCode(200)
  @RequireAnyPermission(...WARD)
  finish(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(FinishBody)) b: z.infer<typeof FinishBody>,
  ) {
    need(req, 'clinic.records.view');
    return this.done(req, (tx) =>
      this.blood.finish(tx, ctxOf(req), id, { post: b.vitals, note: b.note }),
    );
  }

  @Post('blood/allocations/:id/reaction')
  @HttpCode(201)
  @RequireAnyPermission(...WARD)
  react(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReactionBody)) b: z.infer<typeof ReactionBody>,
  ) {
    need(req, 'clinic.records.view');
    return this.done(req, (tx) => this.blood.react(tx, ctxOf(req), id, b));
  }

  @Post('blood/allocations/:id/bill')
  @HttpCode(201)
  @RequireAnyPermission(...BILLERS)
  bill(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BillBody)) b: z.infer<typeof BillBody>,
  ) {
    return this.done(req, (tx) => this.blood.bill(tx, ctxOf(req), id, b.serviceId));
  }
}
