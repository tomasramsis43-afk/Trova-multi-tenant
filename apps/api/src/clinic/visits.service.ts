import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { audit, type Ctx } from './common.js';

export interface PrescriptionLine {
  drug: string;
  dose?: string | null;
  frequency?: string | null;
  duration?: string | null;
  note?: string | null;
}

export interface VisitInput {
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  pulse?: number | null;
  temperature?: number | null;
  weight?: number | null;
  height?: number | null;
  oxygen?: number | null;
  complaint?: string | null;
  diagnosis?: string | null;
  notes?: string | null;
  followUpDate?: string | null;
  updatedAt: string | null;
  lines: PrescriptionLine[];
}

const num = (v: { toNumber(): number } | null) => v?.toNumber() ?? null;
export const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

export const triageView = (t: Prisma.ClinicTriageGetPayload<object>) => ({
  level: t.level,
  bpSystolic: t.bpSystolic,
  bpDiastolic: t.bpDiastolic,
  pulse: t.pulse,
  temperature: num(t.temperature),
  oxygen: t.oxygen,
  respiration: t.respiration,
  pain: t.pain,
  consciousness: t.consciousness,
  note: t.note,
  at: t.createdAt.toISOString(),
});

/** The doctor's note and prescription of one appointment. Medical: records permissions only. */
@Injectable()
export class VisitsService {
  private async appointment(tx: TenantTx, bookingId: string) {
    const b = await tx.booking.findUnique({
      where: { id: bookingId },
      include: {
        provider: { select: { name: true } },
        patient: true,
        visit: { include: { lines: { orderBy: { lineNo: 'asc' } } } },
        emergency: {
          include: { triages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
        },
      },
    });
    if (!b?.patient) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
    return { ...b, patient: b.patient };
  }

  async get(tx: TenantTx, ctx: Ctx, bookingId: string) {
    const b = await this.appointment(tx, bookingId);
    const p = b.patient;
    const v = b.visit;
    const e = b.emergency;
    const t = e?.triages[0];
    // Who read a medical record is kept, like who changed it.
    await audit(tx, ctx, 'visit.view', 'booking', bookingId);
    return {
      appointment: {
        id: b.id,
        date: day(b.date)!,
        status: b.status,
        reason: b.reason,
        doctor: b.provider.name,
      },
      patient: {
        id: p.id,
        fileNo: p.fileNo,
        name: p.name,
        birthDate: day(p.birthDate),
        gender: p.gender,
        allergies: p.allergies,
        chronic: p.chronic,
      },
      visit: v && {
        updatedAt: v.updatedAt.toISOString(),
        bpSystolic: v.bpSystolic,
        bpDiastolic: v.bpDiastolic,
        pulse: v.pulse,
        temperature: num(v.temperature),
        weight: num(v.weight),
        height: num(v.height),
        oxygen: v.oxygen,
        complaint: v.complaint,
        diagnosis: v.diagnosis,
        notes: v.notes,
        followUpDate: day(v.followUpDate),
        lines: v.lines.map((l) => ({
          drug: l.drug,
          dose: l.dose,
          frequency: l.frequency,
          duration: l.duration,
          note: l.note,
        })),
      },
      /** Read only here: triage is written on the emergency board. */
      emergency: e && {
        id: e.id,
        caseNo: e.caseNo,
        complaint: e.complaint,
        triage: t ? triageView(t) : null,
      },
    };
  }

  /** The whole note is sent each time, the prescription with it. */
  async save(tx: TenantTx, ctx: Ctx, bookingId: string, input: VisitInput) {
    // Two saves of one visit queue up here.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await this.appointment(tx, bookingId);
    if (b.status !== 'arrived' && b.status !== 'in_room' && b.status !== 'done') {
      throw new ConflictException({ code: 'PATIENT_NOT_HERE' });
    }
    const { lines, followUpDate, updatedAt, ...fields } = input;
    // Someone saved since this screen was opened: their words are not overwritten unread.
    if ((b.visit?.updatedAt.toISOString() ?? null) !== updatedAt) {
      throw new ConflictException({ code: 'VISIT_CHANGED' });
    }
    const data = {
      ...fields,
      followUpDate: followUpDate ? toDate(followUpDate) : followUpDate,
    };
    const visit = await tx.clinicVisit.upsert({
      where: { tenantId_bookingId: { tenantId: ctx.tenantId, bookingId } },
      create: {
        ...data,
        tenantId: ctx.tenantId,
        bookingId,
        patientId: b.patient.id,
        createdBy: ctx.userId,
      },
      // Set here so that a save of the lines alone moves it too.
      update: { ...data, updatedAt: new Date() },
      select: { id: true, updatedAt: true },
    });
    await tx.clinicPrescriptionLine.deleteMany({ where: { visitId: visit.id } });
    await tx.clinicPrescriptionLine.createMany({
      data: lines.map((l, i) => ({
        ...l,
        tenantId: ctx.tenantId,
        visitId: visit.id,
        lineNo: i + 1,
      })),
    });
    await audit(tx, ctx, 'visit.save', 'booking', bookingId);
    return { updatedAt: visit.updatedAt.toISOString() };
  }
}
