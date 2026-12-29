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
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, may, need, phone, text, uuid } from './common.js';
import { EmergencyService, type Sight } from './emergency.service.js';

const arrival = z.enum(['walk_in', 'ambulance', 'police', 'transfer']);
const vital = (min: number, max: number) => z.number().int().min(min).max(max).nullable();
/** Wider than a visit's: an emergency meets the values a clinic never does. */
const TriageBody = z.strictObject({
  level: z.number().int().min(1).max(5),
  bpSystolic: vital(0, 300).optional(),
  bpDiastolic: vital(0, 200).optional(),
  pulse: vital(0, 300).optional(),
  temperature: z.number().min(20).max(45).nullable().optional(),
  oxygen: vital(0, 100).optional(),
  respiration: vital(0, 100).optional(),
  pain: vital(0, 10).optional(),
  consciousness: z.enum(['alert', 'voice', 'pain', 'unresponsive']).nullable().optional(),
  note: text(1000).nullable().optional(),
});
const NewPatient = z.strictObject({
  name: text(200).optional(),
  gender: z.enum(['male', 'female']).optional(),
  birthDate: DateOnly.optional(),
  ageYears: z.number().int().min(0).max(130).optional(),
  phone: phone.optional(),
});
const CaseFields = {
  arrival,
  companionName: text(200).nullable(),
  companionPhone: phone.nullable(),
  complaint: text(2000).nullable(),
};
const RegisterBody = z
  .strictObject({
    ...CaseFields,
    patientId: uuid,
    newPatient: NewPatient,
    branchId: uuid,
    triage: TriageBody,
  })
  .partial()
  .refine((b) => (b.patientId === undefined) !== (b.newPatient === undefined));
const CasePatch = z
  .strictObject({ ...CaseFields, patientId: uuid })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const DoctorBody = z.strictObject({ doctorId: uuid });
const CloseBody = z
  .strictObject({
    outcome: z.enum(['discharged', 'admitted', 'transferred', 'left', 'deceased']),
    note: text(4000).optional(),
    transferredTo: text(200).optional(),
    admission: z
      .strictObject({ bedId: uuid, doctorId: uuid, reason: text(500).optional() })
      .optional(),
  })
  .refine((b) => (b.outcome === 'transferred') === (b.transferredTo !== undefined))
  .refine((b) => (b.outcome === 'admitted') === (b.admission !== undefined));
const CancelBody = z.strictObject({ reason: text(500) });
const BoardQuery = z.union([
  z.strictObject({ scope: z.literal('open') }),
  z.strictObject({ from: DateOnly, to: DateOnly }),
]);

/** Who sees what of a case: vitals and medical words are not the reception's. */
const sight = (req: AuthzRequest): Sight => ({
  records: may(req, 'clinic.records.view'),
  vitals: may(req, 'clinic.records.view') || may(req, 'clinic.nursing.write'),
});

@Controller('clinic/emergencies')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class EmergencyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly emergencies: EmergencyService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  private expectMayTriage(req: AuthzRequest): void {
    if (!may(req, 'clinic.records.write')) need(req, 'clinic.nursing.write');
  }

  @Get()
  @RequirePermission('clinic.emergency.manage')
  board(@Req() req: AuthzRequest, @Query(new ZodPipe(BoardQuery)) q: z.infer<typeof BoardQuery>) {
    return this.inTenant(req, (tx) =>
      'from' in q
        ? this.emergencies.closed(tx, ctxOf(req), q, sight(req))
        : this.emergencies.open(tx, ctxOf(req), sight(req)),
    );
  }

  @Get(':id')
  @RequirePermission('clinic.emergency.manage')
  get(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.emergencies.get(tx, ctxOf(req), id, sight(req)));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('clinic.emergency.manage')
  register(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RegisterBody)) b: z.infer<typeof RegisterBody>,
  ) {
    if (b.triage) this.expectMayTriage(req);
    return this.inTenant(req, (tx) => this.emergencies.register(tx, ctxOf(req), b));
  }

  @Patch(':id')
  @RequirePermission('clinic.emergency.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CasePatch)) b: z.infer<typeof CasePatch>,
  ) {
    await this.inTenant(req, (tx) => this.emergencies.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post(':id/triage')
  @HttpCode(201)
  @RequirePermission('clinic.emergency.manage')
  async triage(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TriageBody)) b: z.infer<typeof TriageBody>,
  ) {
    this.expectMayTriage(req);
    await this.inTenant(req, (tx) => this.emergencies.triage(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post(':id/doctor')
  @HttpCode(200)
  @RequirePermission('clinic.emergency.manage')
  assign(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoctorBody)) b: z.infer<typeof DoctorBody>,
  ) {
    return this.inTenant(req, (tx) => this.emergencies.assign(tx, ctxOf(req), id, b.doctorId));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('clinic.emergency.manage')
  async close(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CloseBody)) b: z.infer<typeof CloseBody>,
  ) {
    // Leaving is the desk's to record; every other end is a doctor's decision.
    // A note on leaving is medical too.
    if (b.outcome !== 'left' || b.note) need(req, 'clinic.records.write');
    if (b.admission) need(req, 'clinic.inpatient.manage');
    await this.inTenant(req, (tx) => this.emergencies.close(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.emergency.manage')
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CancelBody)) b: z.infer<typeof CancelBody>,
  ) {
    await this.inTenant(req, (tx) => this.emergencies.cancel(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }
}
