import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { loginName } from '../auth/staff.js';
import { BookingService } from '../booking/booking.service.js';
import { AppointmentsService } from './appointments.service.js';
import { ClinicBillingService } from './billing.service.js';
import { audit, companyDay, expectBranch, isDuplicate, type Ctx } from './common.js';
import { InpatientService } from './inpatient.service.js';
import { PatientsService } from './patients.service.js';
import { triageView } from './visits.service.js';

export type Arrival = 'walk_in' | 'ambulance' | 'police' | 'transfer';
export type Outcome = 'discharged' | 'admitted' | 'transferred' | 'left' | 'deceased';

export interface Sight {
  records: boolean;
  vitals: boolean;
}

export interface TriageInput {
  level: number;
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  pulse?: number | null;
  temperature?: number | null;
  oxygen?: number | null;
  respiration?: number | null;
  pain?: number | null;
  consciousness?: 'alert' | 'voice' | 'pain' | 'unresponsive' | null;
  note?: string | null;
}

export interface CaseInput {
  arrival?: Arrival;
  companionName?: string | null;
  companionPhone?: string | null;
  complaint?: string | null;
  patientId?: string;
}

export interface Registration extends CaseInput {
  newPatient?: {
    name?: string;
    gender?: 'male' | 'female';
    birthDate?: string;
    ageYears?: number;
    phone?: string;
  };
  branchId?: string;
  triage?: TriageInput;
}

export interface Closing {
  outcome: Outcome;
  note?: string;
  transferredTo?: string;
  admission?: { bedId: string; doctorId: string; reason?: string };
}

const UNKNOWN = 'مجهول الهوية';
/** The longest span of closed cases read at once, and the most rows it may hold. */
const CLOSED_DAYS = 92;
const CLOSED_ROWS = 2000;
/** How long an unpaid closed case stays on the board; later ones are in the closed list. */
const DUE_DAYS = 2;
const DAY_MS = 86_400_000;

const include = {
  patient: {
    select: {
      id: true,
      fileNo: true,
      name: true,
      gender: true,
      birthDate: true,
      phone: true,
      allergies: true,
    },
  },
  booking: {
    select: {
      id: true,
      status: true,
      invoiceId: true,
      providerId: true,
      provider: { select: { name: true, userId: true } },
    },
  },
  triages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
} satisfies Prisma.ClinicEmergencyInclude;

type Row = Prisma.ClinicEmergencyGetPayload<{ include: typeof include }>;

/** Untriaged counts right after level 2, so that it is never forgotten. */
const rank = (level: number | null) => level ?? 2.5;
const byUrgency = (a: Row, b: Row) =>
  Number(a.status === 'treating') - Number(b.status === 'treating') ||
  rank(a.level) - rank(b.level) ||
  a.createdAt.getTime() - b.createdAt.getTime();

/**
 * The emergency department. A case is followed here; once a doctor takes it, it gets an
 * ordinary booking, so the visit screen, the orders and the desk work on it as on any other.
 */
@Injectable()
export class EmergencyService {
  constructor(
    private readonly bookings: BookingService,
    private readonly appointments: AppointmentsService,
    private readonly billing: ClinicBillingService,
    private readonly patients: PatientsService,
    private readonly inpatient: InpatientService,
  ) {}

  /** Which bookings of these cases still have money to be taken. */
  private async money(tx: TenantTx, rows: Pick<Row, 'booking' | 'fee'>[]) {
    const bookings = rows.flatMap((r) => r.booking ?? []);
    const paid = await this.billing.paid(tx, bookings);
    const tests = await this.billing.testsDue(
      tx,
      bookings.map((b) => b.id),
    );
    return (r: Pick<Row, 'booking' | 'fee'>) => {
      const b = r.booking;
      const feePaid = b !== null && paid.has(b.id);
      return {
        feePaid,
        // A cancelled visit and a free examination owe nothing.
        feeDue: b !== null && b.status !== 'cancelled' && !feePaid && Number(r.fee ?? 0) > 0,
        testsDue: b !== null && tests.has(b.id),
      };
    };
  }

  private view(r: Row, ctx: Ctx, sight: Sight) {
    const t = r.triages[0];
    const p = r.patient;
    return {
      id: r.id,
      caseNo: r.caseNo,
      status: r.status,
      outcome: r.outcome,
      arrival: r.arrival,
      level: r.level,
      complaint: r.complaint,
      createdAt: r.createdAt.toISOString(),
      treatedAt: r.treatedAt?.toISOString() ?? null,
      closedAt: r.closedAt?.toISOString() ?? null,
      triagedAt: t?.createdAt.toISOString() ?? null,
      vitals: sight.vitals && t ? triageView(t) : null,
      patient: {
        id: p.id,
        fileNo: p.fileNo,
        name: p.name,
        gender: p.gender,
        birthDate: p.birthDate?.toISOString().slice(0, 10) ?? null,
        phone: p.phone,
        // A flag, not the text.
        hasAllergy: sight.records ? Boolean(p.allergies) : null,
      },
      doctor: r.booking ? { id: r.booking.providerId, name: r.booking.provider.name } : null,
      mine: r.booking?.provider.userId === ctx.userId,
      bookingId: r.booking?.id ?? null,
    };
  }

  /** Who is in the department now, then who was just closed and still owes money. */
  async open(tx: TenantTx, ctx: Ctx, sight: Sight) {
    const now = await tx.clinicEmergency.findMany({
      where: { status: { in: ['waiting', 'treating'] } },
      include,
    });
    const closed = await tx.clinicEmergency.findMany({
      where: {
        status: 'closed',
        closedAt: { gte: new Date(Date.now() - DUE_DAYS * DAY_MS) },
        booking: { status: { not: 'cancelled' } },
      },
      include,
      orderBy: { closedAt: 'asc' },
    });
    const moneyOf = await this.money(tx, [...now, ...closed]);
    const due = closed.filter((r) => {
      const m = moneyOf(r);
      return m.feeDue || m.testsDue;
    });
    return [...now.sort(byUrgency), ...due].map((r) => ({
      ...this.view(r, ctx, sight),
      ...moneyOf(r),
    }));
  }

  /** The cases closed or cancelled between two days of the company's calendar, latest first. */
  async closed(tx: TenantTx, ctx: Ctx, q: { from: string; to: string }, sight: Sight) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (from > to) throw new BadRequestException({ code: 'DATE_RANGE' });
    if (to.getTime() - from.getTime() >= CLOSED_DAYS * DAY_MS) {
      throw new BadRequestException({ code: 'RANGE_TOO_LARGE' });
    }
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    // A day either side covers every time zone; the company's own decides below.
    const found = await tx.clinicEmergency.findMany({
      where: {
        closedAt: {
          gte: new Date(from.getTime() - DAY_MS),
          lt: new Date(to.getTime() + 2 * DAY_MS),
        },
      },
      include,
      orderBy: [{ closedAt: 'desc' }, { id: 'desc' }],
      take: CLOSED_ROWS + 1,
    });
    // Never a list that looks whole and is not.
    if (found.length > CLOSED_ROWS) {
      throw new BadRequestException({ code: 'EMERGENCY_RANGE_TOO_LARGE' });
    }
    const rows = found.filter((r) => {
      const on = dayOf.format(r.closedAt!);
      return on >= q.from && on <= q.to;
    });
    const moneyOf = await this.money(tx, rows);
    return rows.map((r) => ({ ...this.view(r, ctx, sight), ...moneyOf(r) }));
  }

  async get(tx: TenantTx, ctx: Ctx, id: string, sight: Sight) {
    const r = await tx.clinicEmergency.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException({ code: 'EMERGENCY_NOT_FOUND' });
    const triages = await tx.clinicTriage.findMany({
      where: { emergencyId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const authors = await tx.user.findMany({
      where: { id: { in: triages.map((t) => t.createdBy) } },
      select: { id: true, email: true },
    });
    const names = new Map(authors.map((u) => [u.id, loginName(u.email).split('@')[0]!]));
    // Who read a medical record is kept.
    await audit(tx, ctx, 'emergency.view', 'clinic_emergency', id);
    const moneyOf = await this.money(tx, [r]);
    return {
      ...this.view(r, ctx, sight),
      ...moneyOf(r),
      companionName: r.companionName,
      companionPhone: r.companionPhone,
      transferredTo: r.transferredTo,
      // Why a mistaken case was cancelled is the desk's; how a patient ended is medical.
      closingNote: sight.records || r.status === 'cancelled' ? r.closingNote : null,
      admissionId: r.admissionId,
      triages: triages.map((t) => ({
        id: t.id,
        by: names.get(t.createdBy) ?? '',
        ...(sight.vitals ? triageView(t) : { level: t.level, at: t.createdAt.toISOString() }),
      })),
    };
  }

  /** The case, locked, while it is open. */
  private async locked(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_emergencies WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.clinicEmergency.findUnique({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'EMERGENCY_NOT_FOUND' });
    if (row.status !== 'waiting' && row.status !== 'treating') {
      throw new ConflictException({ code: 'EMERGENCY_CLOSED' });
    }
    return row;
  }

  /** An active file with no open case and not already in a bed. */
  private async expectFree(tx: TenantTx, patientId: string): Promise<void> {
    if (!(await tx.clinicPatient.count({ where: { id: patientId, isActive: true } }))) {
      throw new BadRequestException({ code: 'PATIENT_NOT_FOUND' });
    }
    if (await tx.clinicAdmission.count({ where: { patientId, status: 'admitted' } })) {
      throw new ConflictException({ code: 'PATIENT_ADMITTED' });
    }
    const open = await tx.clinicEmergency.count({
      where: { patientId, status: { in: ['waiting', 'treating'] } },
    });
    if (open) throw new ConflictException({ code: 'EMERGENCY_OPEN' });
  }

  private async branch(tx: TenantTx, wanted?: string): Promise<string> {
    if (wanted) {
      await expectBranch(tx, wanted);
      return wanted;
    }
    // Where the clinic works, else the first branch.
    const department = await tx.clinicDepartment.findFirst({
      where: { isActive: true },
      select: { branchId: true },
      orderBy: { createdAt: 'asc' },
    });
    if (department) return department.branchId;
    const branch = await tx.branch.findFirstOrThrow({
      where: { isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    return branch.id;
  }

  private async patient(
    tx: TenantTx,
    ctx: Ctx,
    input: NonNullable<Registration['newPatient']>,
    caseNo: number,
  ): Promise<string> {
    let birthDate = input.birthDate ?? null;
    if (!birthDate && input.ageYears !== undefined) {
      // An age said at the door: the year is as close as it gets.
      const today = await companyDay(tx, ctx.tenantId);
      birthDate = `${Number(today.slice(0, 4)) - input.ageYears}-01-01`;
    }
    const made = await this.patients.create(tx, ctx, {
      name: input.name ?? `${UNKNOWN} ${caseNo}`,
      gender: input.gender ?? null,
      birthDate,
      phone: input.phone ?? null,
    });
    return made.id;
  }

  async register(tx: TenantTx, ctx: Ctx, input: Registration) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_emergencies:${ctx.tenantId}`}, 0))`;
    const last = await tx.clinicEmergency.aggregate({ _max: { caseNo: true } });
    const caseNo = (last._max.caseNo ?? 0) + 1;
    if (input.patientId) await this.expectFree(tx, input.patientId);
    const patientId = input.patientId ?? (await this.patient(tx, ctx, input.newPatient!, caseNo));
    const branchId = await this.branch(tx, input.branchId);
    let id: string;
    try {
      ({ id } = await tx.clinicEmergency.create({
        data: {
          tenantId: ctx.tenantId,
          branchId,
          caseNo,
          patientId,
          arrival: input.arrival,
          companionName: input.companionName,
          companionPhone: input.companionPhone,
          complaint: input.complaint,
          createdBy: ctx.userId,
        },
        select: { id: true },
      }));
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'EMERGENCY_OPEN' });
      throw err;
    }
    await audit(tx, ctx, 'emergency.create', 'clinic_emergency', id, { caseNo, patientId });
    if (input.triage) await this.assess(tx, ctx, id, null, input.triage);
    return { id, caseNo, patientId };
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: CaseInput): Promise<void> {
    const row = await this.locked(tx, id);
    if (input.patientId && input.patientId !== row.patientId) {
      // Once there is a visit, its records stay on the file: the doctor edits that file.
      if (row.bookingId) throw new ConflictException({ code: 'EMERGENCY_HAS_VISIT' });
      await this.expectFree(tx, input.patientId);
    }
    try {
      await tx.clinicEmergency.update({ where: { id }, data: input, select: { id: true } });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'EMERGENCY_OPEN' });
      throw err;
    }
    if (input.patientId && input.patientId !== row.patientId) {
      await this.retire(tx, row.patientId, id);
    }
    await audit(tx, ctx, 'emergency.update', 'clinic_emergency', id, {
      patientId: input.patientId,
    });
  }

  /** The file opened for an unidentified patient is of no use once the right one is found. */
  private async retire(tx: TenantTx, patientId: string, caseId: string): Promise<void> {
    await tx.clinicPatient.updateMany({
      where: {
        id: patientId,
        name: { startsWith: UNKNOWN },
        bookings: { none: {} },
        admissions: { none: {} },
        emergencies: { none: { id: { not: caseId } } },
      },
      data: { isActive: false },
    });
  }

  private async assess(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    triagedAt: Date | null,
    input: TriageInput,
  ): Promise<void> {
    const now = new Date();
    await tx.clinicTriage.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        emergencyId: id,
        createdBy: ctx.userId,
        createdAt: now,
      },
      select: { id: true },
    });
    await tx.clinicEmergency.update({
      where: { id },
      data: { level: input.level, triagedAt: triagedAt ?? now },
      select: { id: true },
    });
    await audit(tx, ctx, 'emergency.triage', 'clinic_emergency', id, { level: input.level });
  }

  async triage(tx: TenantTx, ctx: Ctx, id: string, input: TriageInput): Promise<void> {
    const row = await this.locked(tx, id);
    await this.assess(tx, ctx, id, row.triagedAt, input);
  }

  /** The first doctor opens the visit; a later one takes it over. */
  async assign(tx: TenantTx, ctx: Ctx, id: string, doctorId: string) {
    const row = await this.locked(tx, id);
    const doctor = await tx.clinicDoctor.findFirst({
      where: { providerId: doctorId },
      select: { fee: true },
    });
    if (!doctor) throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
    if (row.bookingId) {
      const { providerId } = await tx.booking.findUniqueOrThrow({
        where: { id: row.bookingId },
        select: { providerId: true },
      });
      if (providerId !== doctorId) {
        await this.bookings.handover(tx, row.bookingId, doctorId);
        await audit(tx, ctx, 'emergency.handover', 'clinic_emergency', id, {
          from: providerId,
          to: doctorId,
        });
      }
      return { bookingId: row.bookingId };
    }
    const booking = await this.bookings.create(tx, ctx.tenantId, ctx.userId, {
      providerId: doctorId,
      date: await companyDay(tx, ctx.tenantId),
      startMinute: null,
      patientId: row.patientId,
      branchId: row.branchId,
      urgent: true,
    });
    const s = await tx.clinicSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    await tx.clinicEmergency.update({
      where: { id },
      data: {
        status: 'treating',
        treatedAt: new Date(),
        bookingId: booking.id,
        // Kept as it is today: a later change of the price does not reach this case.
        fee: s?.emergencyFee ?? doctor.fee,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'emergency.assign', 'clinic_emergency', id, {
      to: doctorId,
      bookingId: booking.id,
    });
    return { bookingId: booking.id };
  }

  /**
   * Ends the visit's booking. Who left before anything was written, asked for or billed was
   * never seen: that booking is cancelled like any other.
   */
  private async endBooking(tx: TenantTx, ctx: Ctx, bookingId: string, left: boolean) {
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const unused =
      left &&
      !(await tx.clinicVisit.count({ where: { bookingId } })) &&
      !(await tx.clinicOrder.count({ where: { bookingId, status: { not: 'cancelled' } } })) &&
      !(await this.billing.billed(tx, bookingId));
    for (const to of unused ? (['arrived', 'cancelled'] as const) : (['done'] as const)) {
      await this.appointments.move(tx, ctx, bookingId, to, true);
    }
  }

  /** Money still owed never holds a case open: emergency care does not wait on payment. */
  async close(tx: TenantTx, ctx: Ctx, id: string, input: Closing): Promise<void> {
    const row = await this.locked(tx, id);
    if (input.outcome !== 'left' && !row.bookingId) {
      throw new ConflictException({ code: 'EMERGENCY_NO_DOCTOR' });
    }
    let admissionId: string | null = null;
    if (input.admission) {
      // In this transaction: a bed that was just taken leaves the case as it was.
      ({ id: admissionId } = await this.inpatient.admit(tx, ctx, {
        ...input.admission,
        patientId: row.patientId,
        fromEmergency: true,
      }));
    }
    if (row.bookingId) {
      await this.endBooking(tx, ctx, row.bookingId, input.outcome === 'left');
    }
    await tx.clinicEmergency.update({
      where: { id },
      data: {
        status: 'closed',
        outcome: input.outcome,
        closedAt: new Date(),
        closedBy: ctx.userId,
        closingNote: input.note,
        transferredTo: input.transferredTo,
        admissionId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'emergency.close', 'clinic_emergency', id, {
      outcome: input.outcome,
      admissionId,
    });
  }

  /** Registered by mistake: only before a doctor took it. */
  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const row = await this.locked(tx, id);
    if (row.bookingId) throw new ConflictException({ code: 'EMERGENCY_HAS_VISIT' });
    await tx.clinicEmergency.update({
      where: { id },
      data: {
        status: 'cancelled',
        closedAt: new Date(),
        closedBy: ctx.userId,
        closingNote: reason,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'emergency.cancel', 'clinic_emergency', id);
  }
}
