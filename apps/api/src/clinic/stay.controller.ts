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
import { ctxOf, inTenant, need, seesRecords, text, uuid } from './common.js';
import { LabService } from './lab.service.js';
import { StayService } from './stay.service.js';
import { SuppliesService } from './supplies.service.js';

const at = z.string().datetime();
const TestsBody = z.strictObject({
  testIds: z
    .array(uuid)
    .min(1)
    .max(40)
    .refine((ids) => new Set(ids).size === ids.length),
});
const whole = (min: number, max: number) => z.number().int().min(min).max(max).nullable();
const VitalsBody = z
  .strictObject({
    takenAt: at,
    bpSystolic: whole(0, 300),
    bpDiastolic: whole(0, 200),
    pulse: whole(0, 300),
    temperature: z.number().min(20).max(45).nullable(),
    oxygen: whole(0, 100),
    respiration: whole(0, 100),
    pain: whole(0, 10),
    consciousness: z.enum(['alert', 'voice', 'pain', 'unresponsive']).nullable(),
    onOxygen: z.boolean(),
    glucose: z.number().min(0).max(2000).nullable(),
    note: text(1000).nullable(),
  })
  .partial()
  .refine((b) =>
    [
      b.bpSystolic,
      b.bpDiastolic,
      b.pulse,
      b.temperature,
      b.oxygen,
      b.respiration,
      b.pain,
      b.consciousness,
      b.glucose,
    ].some((v) => v !== undefined && v !== null),
  );
const VitalsQuery = z.strictObject({ from: DateOnly.optional(), to: DateOnly.optional() });
const Reason = z.strictObject({ reason: text(500) });

const MedFields = {
  itemId: uuid.optional(),
  drug: text(200),
  dose: text(100),
  route: z.enum([
    'oral',
    'iv',
    'im',
    'sc',
    'sublingual',
    'inhaled',
    'topical',
    'rectal',
    'drops',
    'other',
  ]),
  kind: z.enum(['once', 'interval', 'times', 'prn']),
  everyHours: z.number().int().min(1).max(72).optional(),
  times: z.array(z.number().int().min(0).max(1439)).min(1).max(24).optional(),
  startAt: at.optional(),
  endAt: at.optional(),
  maxPerDay: z.number().int().min(1).max(48).optional(),
  instructions: text(1000).optional(),
  reason: text(500).optional(),
  allergyAck: z.boolean().optional(),
};
const complete = (b: { kind: string; everyHours?: number; times?: number[]; reason?: string }) =>
  (b.kind !== 'interval' || b.everyHours !== undefined) &&
  (b.kind !== 'times' || b.times !== undefined) &&
  (b.kind !== 'prn' || b.reason !== undefined);
const MedOrderBody = z.strictObject(MedFields).refine(complete);
const ReplaceBody = z.strictObject({ ...MedFields, stopReason: text(500) }).refine(complete);
const DoseBody = z.strictObject({
  dueAt: at.optional(),
  status: z.enum(['given', 'held', 'refused', 'missed']),
  at: at.optional(),
  dose: text(100).optional(),
  note: text(500).optional(),
  override: z.boolean().optional(),
});
const MarQuery = z.strictObject({ date: DateOnly });
const BoardQuery = z.strictObject({ hours: z.coerce.number().int().min(1).max(24).default(2) });
const ItemsQuery = z.strictObject({ q: text(100).optional() });

/** Whoever writes into a medical file may also read it. */
function mayRead(req: AuthzRequest): void {
  need(req, 'clinic.records.view');
}

const WRITE = ['clinic.records.write', 'clinic.nursing.write'] as const;

/** What happens during a stay: tests, services, medication and vital signs. */
@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class StayController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stay: StayService,
    private readonly lab: LabService,
    private readonly supplies: SuppliesService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('admissions/:id/orders')
  @RequirePermission('clinic.records.view')
  orders(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.ofStay(tx, ctxOf(req), id));
  }

  @Post('admissions/:id/orders')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  async request(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TestsBody)) b: z.infer<typeof TestsBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.lab.requestForStay(tx, ctxOf(req), id, b.testIds));
    return { ok: true };
  }

  @Get('admissions/:id/services')
  @RequirePermission('clinic.records.view')
  services(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.stayServices(tx, id));
  }

  @Post('admissions/:id/services')
  @HttpCode(201)
  @RequireAnyPermission(...WRITE)
  async recordServices(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TestsBody)) b: z.infer<typeof TestsBody>,
  ) {
    mayRead(req);
    await this.inTenant(req, (tx) => this.lab.recordStayServices(tx, ctxOf(req), id, b.testIds));
    return { ok: true };
  }

  /** How many tests wait and how many orders will stop, for whoever discharges. */
  @Get('admissions/:id/discharge-check')
  @RequirePermission('clinic.inpatient.manage')
  dischargeCheck(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.stay.dischargeCheck(tx, id, seesRecords(req)));
  }

  @Get('admissions/:id/vitals')
  @RequirePermission('clinic.records.view')
  vitals(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(VitalsQuery)) q: z.infer<typeof VitalsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.stay.vitals(tx, ctxOf(req), id, q));
  }

  @Post('admissions/:id/vitals')
  @HttpCode(201)
  @RequireAnyPermission(...WRITE)
  recordVitals(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(VitalsBody)) b: z.infer<typeof VitalsBody>,
  ) {
    mayRead(req);
    return this.inTenant(req, (tx) => this.stay.recordVitals(tx, ctxOf(req), id, b));
  }

  @Post('vitals/:id/void')
  @HttpCode(200)
  @RequireAnyPermission(...WRITE)
  async voidVitals(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    mayRead(req);
    await this.inTenant(req, (tx) => this.stay.voidVitals(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  /** Drugs of the stock, for writing an order; free text is taken too. */
  @Get('admissions/:id/med-items')
  @RequirePermission('clinic.records.write')
  medItems(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(ItemsQuery)) q: z.infer<typeof ItemsQuery>,
  ) {
    mayRead(req);
    return this.inTenant(req, async (tx) => (await this.supplies.items(tx, id, q.q)).items);
  }

  @Get('admissions/:id/med-orders')
  @RequirePermission('clinic.records.view')
  medOrders(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.stay.medOrders(tx, ctxOf(req), id));
  }

  @Get('admissions/:id/mar')
  @RequirePermission('clinic.records.view')
  mar(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(MarQuery)) q: z.infer<typeof MarQuery>,
  ) {
    return this.inTenant(req, (tx) => this.stay.mar(tx, ctxOf(req), id, q.date));
  }

  @Post('admissions/:id/med-orders')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  addMedOrder(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MedOrderBody)) b: z.infer<typeof MedOrderBody>,
  ) {
    mayRead(req);
    return this.inTenant(req, (tx) => this.stay.addMedOrder(tx, ctxOf(req), id, b));
  }

  @Post('med-orders/:id/replace')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReplaceBody)) b: z.infer<typeof ReplaceBody>,
  ) {
    mayRead(req);
    return this.inTenant(req, (tx) => this.stay.replace(tx, ctxOf(req), id, b));
  }

  @Post('med-orders/:id/stop')
  @HttpCode(200)
  @RequirePermission('clinic.records.write')
  async stop(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    mayRead(req);
    await this.inTenant(req, (tx) => this.stay.stop(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Post('med-orders/:id/doses')
  @HttpCode(201)
  @RequireAnyPermission(...WRITE)
  dose(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoseBody)) b: z.infer<typeof DoseBody>,
  ) {
    mayRead(req);
    return this.inTenant(req, (tx) => this.stay.recordDose(tx, ctxOf(req), id, b));
  }

  @Post('med-doses/:id/void')
  @HttpCode(200)
  @RequireAnyPermission(...WRITE)
  async voidDose(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(Reason)) b: z.infer<typeof Reason>,
  ) {
    mayRead(req);
    await this.inTenant(req, (tx) => this.stay.voidDose(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Get('inpatient/due-doses')
  @RequirePermission('clinic.records.view')
  dueDoses(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(BoardQuery)) q: z.infer<typeof BoardQuery>,
  ) {
    return this.inTenant(req, (tx) => this.stay.dueDoses(tx, ctxOf(req), q.hours));
  }
}
