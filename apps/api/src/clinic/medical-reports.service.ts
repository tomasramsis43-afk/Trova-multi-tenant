import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import { audit, companyDateOf, companyDay, type Ctx, expectNotMerged } from './common.js';
import { byPosition, diagnosisView, ranked, writtenCode } from './diagnoses.service.js';
import type { DiagnosisInput } from './diagnoses.service.js';
import { ageYears } from './watch.js';

export type ReportKind = 'medical' | 'discharge';
export type Condition = NonNullable<Prisma.ClinicAdmissionUncheckedCreateInput['condition']>;
/** A visit, by its appointment, or a stay. */
export type ReportSource = { appointmentId: string } | { admissionId: string };

export const RECIPIENT = 'إلى من يهمه الأمر';

/** The words the doctor saw and could change before issuing. */
export interface ReportWords {
  complaint?: string | null;
  diagnoses?: DiagnosisInput[];
  details?: string | null;
  operations?: string | null;
  condition?: Condition | null;
  instructions?: string | null;
  medicines?: string | null;
  followUpDate?: string | null;
}

export type IssueInput = ReportWords &
  ReportSource & {
    kind: ReportKind;
    recipient?: string;
    purpose?: string | null;
    restDays?: number | null;
    restFrom?: string | null;
  };

/** No rest to prescribe and no visit to come back to. */
const NO_FOLLOW_UP: readonly (Condition | null | undefined)[] = ['deceased', 'against_advice'];

const day = (d: Date | null) => (d ? fmt(d) : null);
const shown = (d: Date) => fmt(d).split('-').reverse().join('/');

/**
 * Medical and discharge reports. What is issued is kept as it was printed: a later change of the
 * file does not reach it, and a mistake is cancelled and issued again.
 */
@Injectable()
export class MedicalReportsService {
  /** The file behind a report: whose it is, its doctor, and the words it starts from. */
  private async source(tx: TenantTx, from: ReportSource, kind: ReportKind) {
    if ('appointmentId' in from) {
      if (kind !== 'medical') throw new ConflictException({ code: 'NOT_DISCHARGED' });
      const b = await tx.booking.findUnique({
        where: { id: from.appointmentId },
        include: {
          patient: true,
          provider: { select: { name: true } },
          visit: { include: { diagnoses: byPosition } },
        },
      });
      if (!b?.patient) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
      const v = b.visit;
      if (!v) throw new ConflictException({ code: 'VISIT_NOT_WRITTEN' });
      const typed = v.diagnosis?.trim();
      return {
        place: { visitId: v.id },
        patient: b.patient,
        providerId: b.providerId,
        doctor: b.provider.name,
        dates: { visitDate: day(b.date), admittedDay: null, dischargedDay: null },
        words: {
          complaint: v.complaint ?? b.reason,
          diagnoses: v.diagnoses.length
            ? v.diagnoses.map(diagnosisView)
            : typed
              ? [
                  {
                    code: null,
                    name: typed.slice(0, 200),
                    kind: 'principal' as const,
                    certainty: 'confirmed' as const,
                  },
                ]
              : [],
          details: null,
          operations: null,
          condition: null,
          instructions: null,
          medicines: null,
          followUpDate: day(v.followUpDate),
        },
      };
    }
    const a = await tx.clinicAdmission.findUnique({
      where: { id: from.admissionId },
      include: {
        patient: true,
        provider: { select: { name: true } },
        diagnoses: byPosition,
        operations: { where: { status: 'done' }, orderBy: [{ date: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status === 'cancelled') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    if (kind === 'discharge' && a.status !== 'discharged') {
      throw new ConflictException({ code: 'NOT_DISCHARGED' });
    }
    const of = (stage: string) => a.diagnoses.filter((d) => d.stage === stage).map(diagnosisView);
    const left = of('discharge');
    return {
      place: { admissionId: a.id },
      patient: a.patient,
      providerId: a.providerId,
      doctor: a.provider.name,
      dates: {
        visitDate: null,
        admittedDay: day(a.admittedDay),
        dischargedDay: day(a.dischargedDay),
      },
      words: {
        complaint: a.reason,
        diagnoses: left.length ? left : of('admission'),
        details: a.summary,
        operations: a.operations.map((o) => `${o.name} (${shown(o.date)})`).join('\n') || null,
        condition: a.condition,
        instructions: a.instructions,
        medicines: a.dischargeMeds,
        followUpDate: day(a.followUpDate),
      },
    };
  }

  /** What the issue screen starts from. */
  async draft(tx: TenantTx, ctx: Ctx, from: ReportSource, kind: ReportKind) {
    const s = await this.source(tx, from, kind);
    const [entity, id] =
      'appointmentId' in from
        ? ['booking', from.appointmentId]
        : ['clinic_admission', from.admissionId];
    await audit(tx, ctx, 'report.draft', entity!, id!);
    return { kind, recipient: RECIPIENT, ...s.words };
  }

  async issue(tx: TenantTx, ctx: Ctx, input: IssueInput) {
    const s = await this.source(tx, input, input.kind);
    const p = s.patient;
    const issuedAt = new Date();
    const issuedDay = await companyDateOf(tx, ctx.tenantId, issuedAt);
    const noReturn = NO_FOLLOW_UP.includes(input.condition);
    const restDays = noReturn ? null : (input.restDays ?? null);
    if (input.restFrom && !input.restDays) {
      throw new BadRequestException({ code: 'REST_DAYS_REQUIRED' });
    }
    const restFrom = restDays ? (input.restFrom ?? (await companyDay(tx, ctx.tenantId))) : null;
    const diagnoses = ranked(input.diagnoses ?? []).map((d) => {
      if (!d.name) throw new BadRequestException({ code: 'DIAGNOSIS_NAME_REQUIRED' });
      return { code: writtenCode(d.code), name: d.name, kind: d.kind, certainty: d.certainty };
    });
    const specialty = await tx.clinicDoctor.findFirst({
      where: { providerId: s.providerId },
      select: { specialty: true },
    });
    const body = {
      patient: {
        name: p.name,
        fileNo: p.fileNo,
        nationalId: p.nationalId,
        age: ageYears(p.birthDate, issuedDay),
        gender: p.gender,
      },
      doctor: { name: s.doctor, specialty: specialty?.specialty ?? null },
      ...s.dates,
      issuedDay,
      complaint: input.complaint ?? null,
      diagnoses,
      details: input.details ?? null,
      operations: input.operations ?? null,
      condition: input.condition ?? null,
      instructions: input.instructions ?? null,
      medicines: input.medicines ?? null,
      followUpDate: noReturn ? null : (input.followUpDate ?? null),
    };
    // Numbers are taken one issue at a time and nothing is deleted, so none is skipped.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_medical_reports:${ctx.tenantId}`}, 0))`;
    const last = await tx.clinicMedicalReport.aggregate({ _max: { number: true } });
    const number = (last._max.number ?? 0) + 1;
    const row = await tx.clinicMedicalReport.create({
      data: {
        ...s.place,
        tenantId: ctx.tenantId,
        number,
        patientId: p.id,
        providerId: s.providerId,
        kind: input.kind,
        recipient: input.recipient ?? RECIPIENT,
        purpose: input.purpose ?? null,
        body,
        restDays,
        restFrom: restFrom ? toDate(restFrom) : null,
        issuedAt,
        issuedBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'report.issue', 'clinic_medical_report', row.id, { patientId: p.id });
    return { id: row.id, number };
  }

  async list(tx: TenantTx, ctx: Ctx, patientId: string) {
    await expectNotMerged(tx, patientId);
    const rows = await tx.clinicMedicalReport.findMany({
      where: { patientId },
      orderBy: { number: 'desc' },
    });
    await audit(tx, ctx, 'report.list', 'clinic_patient', patientId);
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      kind: r.kind,
      issuedDay: (r.body as { issuedDay: string }).issuedDay,
      doctor: (r.body as { doctor: { name: string } }).doctor.name,
      cancelled: r.cancelledAt !== null,
      cancelReason: r.cancelReason,
    }));
  }

  /** One report as it was issued; printing reads it here too. */
  async get(tx: TenantTx, ctx: Ctx, id: string) {
    const r = await tx.clinicMedicalReport.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'REPORT_NOT_FOUND' });
    await audit(tx, ctx, 'report.view', 'clinic_medical_report', id);
    return {
      id: r.id,
      number: r.number,
      kind: r.kind,
      language: r.language,
      recipient: r.recipient,
      purpose: r.purpose,
      restDays: r.restDays,
      restFrom: day(r.restFrom),
      cancelled: r.cancelledAt !== null,
      cancelReason: r.cancelReason,
      body: r.body,
    };
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const { count } = await tx.clinicMedicalReport.updateMany({
      where: { id, cancelledAt: null },
      data: { cancelledAt: new Date(), cancelledBy: ctx.userId, cancelReason: reason },
    });
    if (!count) {
      if (!(await tx.clinicMedicalReport.count({ where: { id } }))) {
        throw new NotFoundException({ code: 'REPORT_NOT_FOUND' });
      }
      throw new ConflictException({ code: 'REPORT_CANCELLED' });
    }
    await audit(tx, ctx, 'report.cancel', 'clinic_medical_report', id);
  }
}
