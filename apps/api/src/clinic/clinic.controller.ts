import {
  Body,
  ConflictException,
  Controller,
  Delete,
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
import { AppointmentsService } from './appointments.service.js';
import { ClinicBillingService } from './billing.service.js';
import { InpatientService } from './inpatient.service.js';
import { InsuranceService } from './insurance.service.js';
import { SERVICE_KINDS } from './contract.js';
import { LabService } from './lab.service.js';
import { ctxOf, inTenant, may, money, need, phone, seesRecords, text, uuid } from './common.js';
import { MEDICAL_FIELDS, PatientsService } from './patients.service.js';
import { ScheduleService } from './schedule.service.js';
import { ClinicSetupService } from './setup.service.js';
import { DiagnosisList } from './diagnoses.service.js';
import { SuppliesService } from './supplies.service.js';
import { VisitsService } from './visits.service.js';

const DepartmentBody = z.strictObject({ name: text(100), branchId: uuid });
const DepartmentPatch = z
  .strictObject({ name: text(100), isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const DoctorFields = {
  name: text(200),
  departmentId: uuid,
  userId: uuid.nullable(),
  specialty: text(200).nullable(),
  phone: phone.nullable(),
  fee: money,
  slotMinutes: z.number().int().min(5).max(240),
  /** Where the call screen sends the patient. */
  room: text(40).nullable(),
};
const DoctorBody = z
  .strictObject(DoctorFields)
  .partial()
  .required({ name: true, departmentId: true });
const DoctorPatch = z
  .strictObject({ ...DoctorFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);

const PatientFields = {
  name: text(200),
  phone: phone.nullable(),
  nationalId: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z-]{5,20}$/)
    .nullable(),
  birthDate: DateOnly.nullable(),
  gender: z.enum(['male', 'female']).nullable(),
  address: text(500).nullable(),
  emergencyContact: text(200).nullable(),
  bloodGroup: z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']).nullable(),
  allergies: text(10000).nullable(),
  chronic: text(10000).nullable(),
  medicalNotes: text(20000).nullable(),
  insurerId: uuid.nullable(),
  memberNo: text(50).nullable(),
  copayPercent: z.number().int().min(0).max(100).nullable(),
  policyExpiry: DateOnly.nullable(),
};
const PatientBody = z.strictObject(PatientFields).partial().required({ name: true });
const PatientPatch = z
  .strictObject({
    ...PatientFields,
    isActive: z.boolean(),
    /** Optional: a web app loaded before this was added does not send it. */
    expectedUpdatedAt: z.iso.datetime(),
  })
  .partial()
  .refine((b) => Object.keys(b).some((k) => k !== 'expectedUpdatedAt'));
const PatientsQuery = z.strictObject({
  q: text(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const minute = z.number().int().min(0).max(1439);
const DayQuery = z.strictObject({
  date: DateOnly,
  doctorId: uuid.optional(),
  mine: z.enum(['true', 'false']).default('false'),
});
const AppointmentBody = z.strictObject({
  patientId: uuid,
  doctorId: uuid,
  date: DateOnly,
  /** Missing: a walk-in, here now. */
  startMinute: minute.optional(),
  duration: z.number().int().min(5).max(240).optional(),
  followUp: z.boolean().optional(),
  reason: text(500).optional(),
  outsideHours: z.boolean().optional(),
});
const StatusBody = z.strictObject({
  status: z.enum(['booked', 'arrived', 'in_room', 'done', 'cancelled', 'no_show']),
});
const RescheduleBody = z.strictObject({
  date: DateOnly,
  startMinute: minute,
  outsideHours: z.boolean().optional(),
});
const endMinute = z.number().int().min(1).max(1440);
const HoursBody = z.strictObject({
  hours: z
    .array(
      z
        .strictObject({ weekday: z.number().int().min(0).max(6), startMinute: minute, endMinute })
        .refine((h) => h.startMinute < h.endMinute),
    )
    .max(50),
});
const AbsenceBody = z
  .strictObject({
    from: DateOnly,
    to: DateOnly,
    startMinute: minute.optional(),
    endMinute: endMinute.optional(),
  })
  // Part of a day names both ends and stays on that day.
  .refine((b) =>
    b.startMinute === undefined
      ? b.endMinute === undefined
      : b.endMinute !== undefined && b.startMinute < b.endMinute && b.from === b.to,
  );
const SlotsQuery = z.strictObject({ date: DateOnly, except: uuid.optional() });

const vital = (min: number, max: number) => z.number().int().min(min).max(max).nullable();
const measure = (min: number, max: number) => z.number().min(min).max(max).nullable();
const RxLine = z.strictObject({
  drug: text(200),
  dose: text(100).nullable().optional(),
  frequency: text(100).nullable().optional(),
  duration: text(100).nullable().optional(),
  note: text(300).nullable().optional(),
  id: uuid.optional(),
  itemId: uuid.nullable().optional(),
  qty: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,4})?$/)
    .refine((v) => Number(v) > 0)
    .nullable()
    .optional(),
  allergyAck: z.boolean().optional(),
});
const DrugsQuery = z.strictObject({ q: text(100), appointmentId: uuid });
const VisitBody = z.strictObject({
  /** The note as it was read; null for the first save. */
  updatedAt: z.string().datetime().nullable(),
  bpSystolic: vital(40, 300).optional(),
  bpDiastolic: vital(20, 200).optional(),
  pulse: vital(20, 300).optional(),
  temperature: measure(30, 45).optional(),
  weight: measure(0.3, 500).optional(),
  height: measure(20, 260).optional(),
  oxygen: vital(30, 100).optional(),
  complaint: text(2000).nullable().optional(),
  diagnosis: text(2000).nullable().optional(),
  notes: text(4000).nullable().optional(),
  followUpDate: DateOnly.nullable().optional(),
  lines: z.array(RxLine).max(40),
  diagnoses: DiagnosisList.optional(),
});
const BillingSettingsBody = z.strictObject({
  serviceItemId: uuid,
  taxCodeId: uuid,
  emergencyFee: money.nullable().optional(),
});
const CollectBody = z.strictObject({
  accountId: uuid.optional(),
  amount: money,
  insured: z.boolean().optional(),
  approvalNo: text(50).optional(),
  patientShare: money.optional(),
  billed: money.optional(),
});
const FeeQuery = z.strictObject({ amount: money.optional() });
const InsurerFields = {
  name: text(160),
  copayPercent: z.number().int().min(0).max(100),
  copayMax: money.nullable(),
  approvalAbove: money.nullable(),
  contractNo: text(100).nullable(),
  contractFrom: DateOnly.nullable(),
  contractTo: DateOnly.nullable(),
};
const percent = z.number().int().min(0).max(100);
const RatesBody = z.strictObject({
  rates: z
    .array(
      z
        .strictObject({
          kind: z.enum(SERVICE_KINDS),
          discountPercent: z
            .string()
            .regex(/^\d{1,3}(\.\d{1,2})?$/)
            .refine((v) => Number(v) <= 100),
          covered: z.boolean(),
          copayPercent: percent.nullable(),
          needsApproval: z.boolean(),
        })
        // Supplies are never put on a request, so they cannot wait for one.
        .refine((r) => r.kind !== 'supply' || !r.needsApproval),
    )
    .max(SERVICE_KINDS.length)
    .refine((list) => new Set(list.map((r) => r.kind)).size === list.length),
});
const PriceBody = z
  .strictObject({
    testId: uuid.optional(),
    procedureId: uuid.optional(),
    providerId: uuid.optional(),
    price: money.nullable(),
    covered: z.boolean(),
    needsApproval: z.boolean(),
  })
  .refine((b) => [b.testId, b.procedureId, b.providerId].filter(Boolean).length === 1);
const InsurerBody = z.strictObject(InsurerFields).partial().required({ name: true });
const InsurerPatch = z
  .strictObject({ ...InsurerFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const TestFields = {
  name: text(160),
  kind: z.enum(['lab', 'imaging', 'service']),
  price: money,
};
const TestBody = z.strictObject(TestFields).partial().required({ name: true, kind: true });
const TestPatch = z
  .strictObject({ ...TestFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const RequestBody = z.strictObject({
  testIds: z
    .array(uuid)
    .min(1)
    .max(40)
    .refine((ids) => new Set(ids).size === ids.length),
});
const QueueQuery = z.strictObject({
  status: z.enum(['requested', 'unverified', 'done']).default('requested'),
  kind: z.enum(['lab', 'imaging']).optional(),
});
const readAt = z.string().datetime();
const ResultBody = z.strictObject({
  result: text(4000).optional(),
  lines: z
    .array(z.strictObject({ itemId: uuid, value: text(200), abnormal: z.boolean().optional() }))
    .max(60)
    .optional(),
  verify: z.boolean().optional(),
  resultAt: readAt.nullable().optional(),
});
const VerifyBody = z.strictObject({ resultAt: readAt });
const RejectBody = z.strictObject({ reason: text(500) });
/** Values can be below zero (a base excess). */
const bound = z
  .string()
  .regex(/^-?\d{1,12}(\.\d{1,6})?$/)
  .nullable()
  .optional();
const days = z.number().int().min(0).max(73_000).nullable().optional();
const ItemsBody = z.strictObject({
  items: z
    .array(
      z.strictObject({
        name: text(100),
        unit: text(40).nullable().optional(),
        kind: z.enum(['number', 'text']),
        normalText: text(200).nullable().optional(),
        ranges: z
          .array(
            z.strictObject({
              gender: z.enum(['male', 'female']).nullable().optional(),
              minDays: days,
              maxDays: days,
              low: bound,
              high: bound,
              criticalLow: bound,
              criticalHigh: bound,
            }),
          )
          .max(20),
      }),
    )
    .max(60),
});
const TestsFeeBody = z.strictObject({
  accountId: uuid.optional(),
  amount: money,
  total: money.optional(),
  billed: money.optional(),
  insured: z.boolean().optional(),
  approvalNo: text(50).optional(),
});
const BedFields = { ward: text(100), name: text(100), dailyPrice: money };
const BedBody = z
  .strictObject({ ...BedFields, branchId: uuid })
  .partial()
  .required({ branchId: true, ward: true, name: true });
const BedPatch = z
  .strictObject({ ...BedFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const ProcedureFields = { name: text(160), price: money };
const ProcedureBody = z.strictObject(ProcedureFields).partial().required({ name: true });
const ProcedurePatch = z
  .strictObject({ ...ProcedureFields, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const AdmissionsQuery = z.strictObject({
  status: z.enum(['admitted', 'discharged']).default('admitted'),
});
const AdmitBody = z.strictObject({
  patientId: uuid,
  doctorId: uuid,
  bedId: uuid,
  reason: text(500).optional(),
});
const TransferBody = z.strictObject({ bedId: uuid });
const DischargeBody = z.strictObject({ summary: text(4000).optional() });
const NoteBody = z.strictObject({ text: text(4000) });
const StayFeeBody = TestsFeeBody;
const DepositBody = z.strictObject({
  requestId: uuid,
  accountId: uuid,
  amount: money.refine((v) => Number(v) > 0),
});
const SupplyQuery = z.strictObject({ q: text(100).optional() });
const SupplyBody = z.strictObject({
  requestId: uuid,
  itemId: uuid,
  warehouseId: uuid,
  qty: z
    .string()
    .regex(/^\d{1,9}(\.\d{1,4})?$/)
    .refine((v) => Number(v) > 0),
  lotCode: text(100).optional(),
  medOrderId: uuid.optional(),
});
const AdjustBody = z.strictObject({ total: money, reason: text(300) });
/** Supplies move stock and post to the books: both apps must be on. */
function needStock(req: AuthzRequest): void {
  if (req.access!.modules.has('inventory') && req.access!.modules.has('accounting')) return;
  throw new ConflictException({ code: 'SUPPLY_NEEDS_STOCK' });
}
const ClaimsQuery = z.strictObject({ from: DateOnly, to: DateOnly, insurerId: uuid.optional() });

@Controller('clinic')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('clinic')
export class ClinicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly setup: ClinicSetupService,
    private readonly patients: PatientsService,
    private readonly appointments: AppointmentsService,
    private readonly visits: VisitsService,
    private readonly billing: ClinicBillingService,
    private readonly insurance: InsuranceService,
    private readonly lab: LabService,
    private readonly inpatient: InpatientService,
    private readonly supplies: SuppliesService,
    private readonly schedules: ScheduleService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTenant(this.prisma, req, fn);
  }

  @Get('departments')
  @RequireAnyPermission('clinic.appointments.view', 'clinic.setup.manage')
  departments(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.setup.departments(tx));
  }

  @Post('departments')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createDepartment(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DepartmentBody)) b: z.infer<typeof DepartmentBody>,
  ) {
    return this.inTenant(req, (tx) => this.setup.createDepartment(tx, ctxOf(req), b));
  }

  @Patch('departments/:id')
  @RequirePermission('clinic.setup.manage')
  async updateDepartment(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DepartmentPatch)) b: z.infer<typeof DepartmentPatch>,
  ) {
    await this.inTenant(req, (tx) => this.setup.updateDepartment(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('doctors')
  @RequireAnyPermission(
    'clinic.appointments.view',
    'clinic.setup.manage',
    'clinic.emergency.manage',
  )
  doctors(@Req() req: AuthzRequest) {
    // The fee is what the patient is asked to pay: the reception needs it.
    return this.inTenant(req, (tx) => this.setup.doctors(tx, true));
  }

  @Get('members')
  @RequirePermission('clinic.setup.manage')
  members(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.setup.members(tx));
  }

  @Post('doctors')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createDoctor(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(DoctorBody)) b: z.infer<typeof DoctorBody>,
  ) {
    return this.inTenant(req, (tx) => this.setup.createDoctor(tx, ctxOf(req), b));
  }

  @Patch('doctors/:id')
  @RequirePermission('clinic.setup.manage')
  async updateDoctor(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DoctorPatch)) b: z.infer<typeof DoctorPatch>,
  ) {
    await this.inTenant(req, (tx) => this.setup.updateDoctor(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('doctors/:id/schedule')
  @RequireAnyPermission('clinic.appointments.view', 'clinic.setup.manage')
  doctorSchedule(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.schedules.get(tx, ctxOf(req), id));
  }

  @Put('doctors/:id/hours')
  @RequirePermission('clinic.setup.manage')
  async saveHours(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(HoursBody)) b: z.infer<typeof HoursBody>,
  ) {
    await this.inTenant(req, (tx) => this.schedules.setHours(tx, ctxOf(req), id, b.hours));
    return { ok: true };
  }

  @Post('doctors/:id/absences')
  @HttpCode(201)
  @RequireAnyPermission('clinic.setup.manage', 'clinic.appointments.manage')
  addAbsence(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AbsenceBody)) b: z.infer<typeof AbsenceBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.schedules.addAbsence(tx, ctxOf(req), id, b, may(req, 'clinic.appointments.view')),
    );
  }

  @Delete('absences/:id')
  @RequireAnyPermission('clinic.setup.manage', 'clinic.appointments.manage')
  async removeAbsence(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.schedules.removeAbsence(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Get('doctors/:id/slots')
  @RequirePermission('clinic.appointments.view')
  slots(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(SlotsQuery)) q: z.infer<typeof SlotsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.schedules.slots(tx, ctxOf(req), id, q.date, q.except));
  }

  @Get('patients')
  @RequirePermission('clinic.patients.view')
  listPatients(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PatientsQuery)) q: z.infer<typeof PatientsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.patients.list(tx, q));
  }

  @Get('patients/:id')
  @RequirePermission('clinic.patients.view')
  patient(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) =>
      this.patients.get(tx, ctxOf(req), id, {
        medical: seesRecords(req),
        visits: may(req, 'clinic.appointments.view'),
      }),
    );
  }

  private expectMayWrite(req: AuthzRequest, body: object): void {
    if (!MEDICAL_FIELDS.some((f) => f in body)) return;
    // Nobody overwrites what they may not read.
    need(req, 'clinic.records.view');
    need(req, 'clinic.records.write');
  }

  @Post('patients')
  @HttpCode(201)
  @RequirePermission('clinic.patients.manage')
  createPatient(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(PatientBody)) b: z.infer<typeof PatientBody>,
  ) {
    this.expectMayWrite(req, b);
    return this.inTenant(req, (tx) => this.patients.create(tx, ctxOf(req), b));
  }

  @Patch('patients/:id')
  @RequirePermission('clinic.patients.manage')
  async updatePatient(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PatientPatch)) b: z.infer<typeof PatientPatch>,
  ) {
    this.expectMayWrite(req, b);
    await this.inTenant(req, (tx) => this.patients.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('appointments')
  @RequirePermission('clinic.appointments.view')
  day(@Req() req: AuthzRequest, @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>) {
    return this.inTenant(req, (tx) =>
      this.appointments.day(
        tx,
        ctxOf(req),
        { ...q, mine: q.mine === 'true' },
        may(req, 'clinic.records.view'),
      ),
    );
  }

  @Post('appointments')
  @HttpCode(201)
  @RequirePermission('clinic.appointments.manage')
  book(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AppointmentBody)) b: z.infer<typeof AppointmentBody>,
  ) {
    const { doctorId, startMinute, ...rest } = b;
    return this.inTenant(req, (tx) =>
      this.appointments.create(tx, ctxOf(req), {
        ...rest,
        providerId: doctorId,
        startMinute: startMinute ?? null,
      }),
    );
  }

  @Post('appointments/:id/status')
  @HttpCode(200)
  @RequirePermission('clinic.appointments.manage')
  async status(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StatusBody)) b: z.infer<typeof StatusBody>,
  ) {
    await this.inTenant(req, (tx) => this.appointments.move(tx, ctxOf(req), id, b.status));
    return { ok: true };
  }

  @Post('appointments/:id/reschedule')
  @HttpCode(200)
  @RequirePermission('clinic.appointments.manage')
  async reschedule(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RescheduleBody)) b: z.infer<typeof RescheduleBody>,
  ) {
    await this.inTenant(req, (tx) => this.appointments.reschedule(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('appointments/:id/visit')
  @RequirePermission('clinic.records.view')
  visit(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.visits.get(tx, ctxOf(req), id));
  }

  @Put('appointments/:id/visit')
  @RequirePermission('clinic.records.write')
  async saveVisit(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(VisitBody)) b: z.infer<typeof VisitBody>,
  ) {
    // Nobody overwrites what they may not read.
    need(req, 'clinic.records.view');
    return this.inTenant(req, (tx) => this.visits.save(tx, ctxOf(req), id, b));
  }

  /** For the prescription; nothing without the pharmacy app. */
  @Get('drugs')
  @RequirePermission('clinic.records.write')
  drugs(@Req() req: AuthzRequest, @Query(new ZodPipe(DrugsQuery)) q: z.infer<typeof DrugsQuery>) {
    if (!req.access!.modules.has('pharmacy')) return [];
    return this.inTenant(req, (tx) => this.visits.drugs(tx, q.appointmentId, q.q));
  }

  @Get('billing-settings')
  @RequirePermission('clinic.setup.manage')
  billingSettings(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.billing.settings(tx, ctxOf(req).tenantId));
  }

  @Put('billing-settings')
  @RequirePermission('clinic.setup.manage')
  async saveBillingSettings(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(BillingSettingsBody)) b: z.infer<typeof BillingSettingsBody>,
  ) {
    await this.inTenant(req, (tx) => this.billing.save(tx, ctxOf(req), b));
    return { ok: true };
  }

  @Get('appointments/:id/fee')
  @RequirePermission('clinic.billing.collect')
  fee(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(FeeQuery)) q: z.infer<typeof FeeQuery>,
  ) {
    return this.inTenant(req, (tx) => this.billing.preview(tx, id, q.amount));
  }

  @Post('appointments/:id/fee')
  @HttpCode(201)
  @RequirePermission('clinic.billing.collect')
  collect(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CollectBody)) b: z.infer<typeof CollectBody>,
  ) {
    return this.inTenant(req, (tx) => this.billing.collect(tx, ctxOf(req), id, b));
  }

  @Get('insurers')
  @RequireAnyPermission('clinic.patients.view', 'clinic.setup.manage', 'clinic.billing.collect')
  insurers(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.insurance.list(tx));
  }

  @Post('insurers')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createInsurer(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InsurerBody)) b: z.infer<typeof InsurerBody>,
  ) {
    return this.inTenant(req, (tx) => this.insurance.create(tx, ctxOf(req), b));
  }

  @Patch('insurers/:id')
  @RequirePermission('clinic.setup.manage')
  async updateInsurer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(InsurerPatch)) b: z.infer<typeof InsurerPatch>,
  ) {
    await this.inTenant(req, (tx) => this.insurance.update(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('insurers/:id/contract')
  @RequirePermission('clinic.setup.manage')
  contract(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.insurance.contract(tx, id));
  }

  @Put('insurers/:id/contract')
  @RequirePermission('clinic.setup.manage')
  async saveContract(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RatesBody)) b: z.infer<typeof RatesBody>,
  ) {
    await this.inTenant(req, (tx) => this.insurance.saveRates(tx, ctxOf(req), id, b.rates));
    return { ok: true };
  }

  @Put('insurers/:id/prices')
  @RequirePermission('clinic.setup.manage')
  async setPrice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PriceBody)) b: z.infer<typeof PriceBody>,
  ) {
    await this.inTenant(req, (tx) => this.insurance.setPrice(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Delete('insurers/:id/prices/:priceId')
  @HttpCode(204)
  @RequirePermission('clinic.setup.manage')
  async removePrice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('priceId', new ParseUUIDPipe()) priceId: string,
  ) {
    await this.inTenant(req, (tx) => this.insurance.removePrice(tx, ctxOf(req), id, priceId));
  }

  @Get('claims')
  @RequirePermission('clinic.billing.collect')
  claims(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ClaimsQuery)) q: z.infer<typeof ClaimsQuery>,
  ) {
    return this.inTenant(req, (tx) => this.insurance.claims(tx, ctxOf(req), q));
  }

  @Get('tests')
  @RequireAnyPermission('clinic.records.view', 'clinic.setup.manage')
  tests(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.lab.tests(tx));
  }

  @Post('tests')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createTest(@Req() req: AuthzRequest, @Body(new ZodPipe(TestBody)) b: z.infer<typeof TestBody>) {
    return this.inTenant(req, (tx) => this.lab.createTest(tx, ctxOf(req), b));
  }

  @Patch('tests/:id')
  @RequirePermission('clinic.setup.manage')
  async updateTest(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TestPatch)) b: z.infer<typeof TestPatch>,
  ) {
    await this.inTenant(req, (tx) => this.lab.updateTest(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('tests/:id/items')
  @RequireAnyPermission('clinic.setup.manage', 'clinic.lab.manage')
  testItems(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.items(tx, id));
  }

  @Put('tests/:id/items')
  @RequirePermission('clinic.setup.manage')
  async saveTestItems(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ItemsBody)) b: z.infer<typeof ItemsBody>,
  ) {
    await this.inTenant(req, (tx) => this.lab.saveItems(tx, ctxOf(req), id, b.items));
    return { ok: true };
  }

  @Get('patients/:id/orders')
  @RequirePermission('clinic.records.view')
  patientOrders(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.ofPatient(tx, ctxOf(req), id));
  }

  @Get('appointments/:id/orders')
  @RequirePermission('clinic.records.view')
  orders(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.ofAppointment(tx, ctxOf(req), id));
  }

  @Post('appointments/:id/orders')
  @HttpCode(201)
  @RequirePermission('clinic.records.write')
  async requestTests(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RequestBody)) b: z.infer<typeof RequestBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.lab.request(tx, ctxOf(req), id, b.testIds));
    return { ok: true };
  }

  @Get('appointments/:id/services')
  @RequirePermission('clinic.records.view')
  services(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.services(tx, id));
  }

  @Post('appointments/:id/services')
  @HttpCode(201)
  @RequireAnyPermission('clinic.records.write', 'clinic.nursing.write')
  async recordServices(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RequestBody)) b: z.infer<typeof RequestBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.lab.recordServices(tx, ctxOf(req), id, b.testIds));
    return { ok: true };
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @RequireAnyPermission('clinic.records.write', 'clinic.nursing.write')
  async cancelOrder(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const mayTests = may(req, 'clinic.records.write');
    await this.inTenant(req, (tx) => this.lab.cancel(tx, ctxOf(req), id, mayTests));
    return { ok: true };
  }

  @Get('orders')
  @RequirePermission('clinic.lab.manage')
  queue(@Req() req: AuthzRequest, @Query(new ZodPipe(QueueQuery)) q: z.infer<typeof QueueQuery>) {
    return this.inTenant(req, (tx) => this.lab.queue(tx, ctxOf(req), q.status, q.kind));
  }

  @Get('orders/:id')
  @RequireAnyPermission('clinic.lab.manage', 'clinic.records.view')
  order(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.detail(tx, ctxOf(req), id));
  }

  @Post('orders/:id/sample')
  @HttpCode(200)
  @RequirePermission('clinic.lab.manage')
  sample(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.lab.sample(tx, ctxOf(req), id));
  }

  @Post('orders/:id/reject-sample')
  @HttpCode(200)
  @RequirePermission('clinic.lab.manage')
  async rejectSample(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RejectBody)) b: z.infer<typeof RejectBody>,
  ) {
    await this.inTenant(req, (tx) => this.lab.rejectSample(tx, ctxOf(req), id, b.reason));
    return { ok: true };
  }

  @Post('orders/:id/result')
  @HttpCode(200)
  @RequirePermission('clinic.lab.manage')
  async result(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ResultBody)) b: z.infer<typeof ResultBody>,
  ) {
    if (b.verify) need(req, 'clinic.lab.verify');
    const mayVerify = may(req, 'clinic.lab.verify');
    await this.inTenant(req, (tx) => this.lab.result(tx, ctxOf(req), id, b, mayVerify));
    return { ok: true };
  }

  @Post('orders/:id/verify')
  @HttpCode(200)
  @RequirePermission('clinic.lab.verify')
  async verify(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(VerifyBody)) b: z.infer<typeof VerifyBody>,
  ) {
    await this.inTenant(req, (tx) => this.lab.verify(tx, ctxOf(req), id, b.resultAt));
    return { ok: true };
  }

  @Post('orders/:id/critical-seen')
  @HttpCode(200)
  @RequirePermission('clinic.records.view')
  async criticalSeen(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.lab.criticalSeen(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Get('appointments/:id/tests-fee')
  @RequirePermission('clinic.billing.collect')
  testsFee(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.billing.testsPreview(tx, id));
  }

  @Post('appointments/:id/tests-fee')
  @HttpCode(201)
  @RequirePermission('clinic.billing.collect')
  collectTests(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TestsFeeBody)) b: z.infer<typeof TestsFeeBody>,
  ) {
    return this.inTenant(req, (tx) => this.billing.collectTests(tx, ctxOf(req), id, b));
  }

  @Get('beds')
  @RequireAnyPermission('clinic.inpatient.manage', 'clinic.setup.manage')
  beds(@Req() req: AuthzRequest) {
    const names = may(req, 'clinic.inpatient.manage');
    return this.inTenant(req, (tx) =>
      this.inpatient.beds(tx, ctxOf(req), names, names && seesRecords(req)),
    );
  }

  @Post('beds')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createBed(@Req() req: AuthzRequest, @Body(new ZodPipe(BedBody)) b: z.infer<typeof BedBody>) {
    return this.inTenant(req, (tx) => this.inpatient.createBed(tx, ctxOf(req), b));
  }

  @Patch('beds/:id')
  @RequirePermission('clinic.setup.manage')
  async updateBed(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(BedPatch)) b: z.infer<typeof BedPatch>,
  ) {
    await this.inTenant(req, (tx) => this.inpatient.updateBed(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('procedures')
  @RequireAnyPermission('clinic.records.view', 'clinic.setup.manage')
  procedures(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) => this.inpatient.procedures(tx));
  }

  @Post('procedures')
  @HttpCode(201)
  @RequirePermission('clinic.setup.manage')
  createProcedure(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ProcedureBody)) b: z.infer<typeof ProcedureBody>,
  ) {
    return this.inTenant(req, (tx) => this.inpatient.createProcedure(tx, ctxOf(req), b));
  }

  @Patch('procedures/:id')
  @RequirePermission('clinic.setup.manage')
  async updateProcedure(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ProcedurePatch)) b: z.infer<typeof ProcedurePatch>,
  ) {
    await this.inTenant(req, (tx) => this.inpatient.updateProcedure(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Get('admissions')
  @RequireAnyPermission('clinic.inpatient.manage', 'clinic.records.view', 'clinic.billing.collect')
  admissions(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(AdmissionsQuery)) b: z.infer<typeof AdmissionsQuery>,
  ) {
    return this.inTenant(req, (tx) =>
      this.inpatient.list(tx, ctxOf(req), b.status, seesRecords(req)),
    );
  }

  @Post('admissions')
  @HttpCode(201)
  @RequirePermission('clinic.inpatient.manage')
  admit(@Req() req: AuthzRequest, @Body(new ZodPipe(AdmitBody)) b: z.infer<typeof AdmitBody>) {
    // The reason is medical: whoever may not write records admits without one.
    if (b.reason) need(req, 'clinic.records.write');
    return this.inTenant(req, (tx) => this.inpatient.admit(tx, ctxOf(req), b));
  }

  @Get('admissions/:id')
  @RequirePermission('clinic.records.view')
  admission(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.inpatient.get(tx, ctxOf(req), id));
  }

  @Post('admissions/:id/transfer')
  @HttpCode(200)
  @RequirePermission('clinic.inpatient.manage')
  async transfer(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(TransferBody)) b: z.infer<typeof TransferBody>,
  ) {
    await this.inTenant(req, (tx) => this.inpatient.transfer(tx, ctxOf(req), id, b.bedId));
    return { ok: true };
  }

  @Post('admissions/:id/discharge')
  @HttpCode(200)
  @RequirePermission('clinic.inpatient.manage')
  async discharge(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DischargeBody)) b: z.infer<typeof DischargeBody>,
  ) {
    if (b.summary) need(req, 'clinic.records.write');
    await this.inTenant(req, (tx) => this.inpatient.discharge(tx, ctxOf(req), id, b.summary));
    return { ok: true };
  }

  @Post('admissions/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinic.inpatient.manage')
  async cancelAdmission(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, (tx) => this.inpatient.cancel(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Post('admissions/:id/notes')
  @HttpCode(201)
  @RequireAnyPermission('clinic.records.write', 'clinic.nursing.write')
  async note(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(NoteBody)) b: z.infer<typeof NoteBody>,
  ) {
    need(req, 'clinic.records.view');
    await this.inTenant(req, (tx) => this.inpatient.note(tx, ctxOf(req), id, b.text));
    return { ok: true };
  }

  @Get('admissions/:id/fee')
  @RequirePermission('clinic.billing.collect')
  stayFee(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.billing.stayPreview(tx, id));
  }

  @Post('admissions/:id/fee')
  @HttpCode(201)
  @RequirePermission('clinic.billing.collect')
  collectStay(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StayFeeBody)) b: z.infer<typeof StayFeeBody>,
  ) {
    return this.inTenant(req, (tx) => this.billing.collectStay(tx, ctxOf(req), id, b));
  }

  @Get('admissions/:id/deposits')
  @RequirePermission('clinic.billing.collect')
  deposits(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.billing.deposits(tx, id));
  }

  @Post('admissions/:id/deposits')
  @HttpCode(201)
  @RequirePermission('clinic.billing.collect')
  takeDeposit(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DepositBody)) b: z.infer<typeof DepositBody>,
  ) {
    return this.inTenant(req, (tx) => this.billing.takeDeposit(tx, ctxOf(req), id, b));
  }

  @Post('admissions/:id/deposits/:receiptId/refund')
  @HttpCode(201)
  @RequirePermission('clinic.billing.adjust')
  refundDeposit(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('receiptId', new ParseUUIDPipe()) receiptId: string,
    @Body(new ZodPipe(DepositBody)) b: z.infer<typeof DepositBody>,
  ) {
    return this.inTenant(req, (tx) => this.billing.refundDeposit(tx, ctxOf(req), id, receiptId, b));
  }

  @Get('admissions/:id/supply-items')
  @RequirePermission('clinic.nursing.write')
  supplyItems(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(SupplyQuery)) q: z.infer<typeof SupplyQuery>,
  ) {
    return this.inTenant(req, (tx) => this.supplies.items(tx, id, q.q));
  }

  @Post('admissions/:id/supplies')
  @HttpCode(201)
  @RequirePermission('clinic.nursing.write')
  async giveSupply(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(SupplyBody)) b: z.infer<typeof SupplyBody>,
  ) {
    need(req, 'clinic.records.view');
    needStock(req);
    await this.inTenant(req, (tx) => this.supplies.give(tx, ctxOf(req), id, b));
    return { ok: true };
  }

  @Post('supplies/:id/return')
  @HttpCode(200)
  @RequirePermission('clinic.nursing.write')
  async returnSupply(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    need(req, 'clinic.records.view');
    needStock(req);
    await this.inTenant(req, (tx) => this.supplies.takeBack(tx, ctxOf(req), id));
    return { ok: true };
  }

  @Post('admissions/:id/total')
  @HttpCode(200)
  @RequirePermission('clinic.billing.adjust')
  async adjustTotal(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AdjustBody)) b: z.infer<typeof AdjustBody>,
  ) {
    await this.inTenant(req, (tx) => this.inpatient.adjust(tx, ctxOf(req), id, b));
    return { ok: true };
  }
}
