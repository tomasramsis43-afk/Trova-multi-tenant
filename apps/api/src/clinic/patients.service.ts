import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { audit, isDuplicate, type Ctx } from './common.js';

export interface PatientInput {
  name?: string;
  phone?: string | null;
  nationalId?: string | null;
  birthDate?: string | null;
  gender?: 'male' | 'female' | null;
  address?: string | null;
  emergencyContact?: string | null;
  bloodGroup?: string | null;
  allergies?: string | null;
  chronic?: string | null;
  medicalNotes?: string | null;
  insurerId?: string | null;
  memberNo?: string | null;
  copayPercent?: number | null;
  policyExpiry?: string | null;
  isActive?: boolean;
}

/** Fields only for who may see medical records. */
export const MEDICAL_FIELDS = ['bloodGroup', 'allergies', 'chronic', 'medicalNotes'] as const;

const data = (input: PatientInput) => ({
  ...input,
  birthDate:
    input.birthDate === undefined
      ? undefined
      : input.birthDate === null
        ? null
        : toDate(input.birthDate),
  policyExpiry:
    input.policyExpiry === undefined
      ? undefined
      : input.policyExpiry === null
        ? null
        : toDate(input.policyExpiry),
});

const basic = (p: {
  id: string;
  fileNo: string;
  name: string;
  phone: string | null;
  birthDate: Date | null;
  gender: string | null;
  isActive: boolean;
}) => ({
  id: p.id,
  fileNo: p.fileNo,
  name: p.name,
  phone: p.phone,
  birthDate: p.birthDate?.toISOString().slice(0, 10) ?? null,
  gender: p.gender,
  isActive: p.isActive,
});

@Injectable()
export class PatientsService {
  async list(tx: TenantTx, q: { q?: string; limit: number; offset: number }) {
    const matching = (text: string): Prisma.ClinicPatientWhereInput[] => [
      { name: { contains: text, mode: 'insensitive' } },
      { phone: { contains: text } },
      { nationalId: { contains: text } },
      { fileNo: { contains: text, mode: 'insensitive' } },
    ];
    // Merged files are never listed; what was on them finds the file that was kept.
    const where: Prisma.ClinicPatientWhereInput = {
      mergedIntoId: null,
      ...(q.q ? { OR: [...matching(q.q), { mergedFrom: { some: { OR: matching(q.q) } } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      tx.clinicPatient.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
      tx.clinicPatient.count({ where }),
    ]);
    return { total, rows: rows.map(basic) };
  }

  async get(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    { medical, visits }: { medical: boolean; visits: boolean },
  ) {
    const p = await tx.clinicPatient.findUnique({
      where: { id },
      include: {
        insurer: { select: { name: true } },
        mergedInto: { select: { id: true, fileNo: true } },
        mergedFrom: { select: { fileNo: true }, orderBy: { fileNo: 'asc' } },
      },
    });
    if (!p) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
    // Nothing is left on a merged file: the caller is sent to the kept one.
    if (p.mergedInto) {
      return {
        ...basic(p),
        mergedInto: p.mergedInto,
        mergedFiles: [],
        nationalId: null,
        address: null,
        emergencyContact: null,
        insurance: null,
        medical: null,
        appointments: [],
      };
    }
    const history = await tx.booking.findMany({
      where: { patientId: id, ...(visits ? {} : { id: { in: [] } }) },
      include: {
        provider: { select: { name: true } },
        visit: {
          select: {
            diagnosis: true,
            diagnoses: { select: { code: true, name: true }, orderBy: { position: 'asc' } },
          },
        },
        emergency: { select: { id: true } },
      },
      orderBy: [{ date: 'desc' }, { queueNo: 'desc' }],
      take: 50,
    });
    // Who opened a medical file is kept.
    if (medical) await audit(tx, ctx, 'patient.view_medical', 'clinic_patient', id);
    return {
      ...basic(p),
      mergedInto: null,
      mergedFiles: p.mergedFrom.map((f) => f.fileNo),
      // The version an edit was made from: sent back with it.
      updatedAt: p.updatedAt.toISOString(),
      nationalId: p.nationalId,
      address: p.address,
      emergencyContact: p.emergencyContact,
      insurance: p.insurerId
        ? {
            insurerId: p.insurerId,
            insurer: p.insurer!.name,
            memberNo: p.memberNo,
            copayPercent: p.copayPercent,
            policyExpiry: p.policyExpiry?.toISOString().slice(0, 10) ?? null,
          }
        : null,
      medical: medical
        ? {
            bloodGroup: p.bloodGroup,
            allergies: p.allergies,
            chronic: p.chronic,
            medicalNotes: p.medicalNotes,
          }
        : null,
      appointments: history.map((b) => ({
        id: b.id,
        date: b.date.toISOString().slice(0, 10),
        startMinute: b.startMinute,
        status: b.status,
        followUp: b.followUp,
        emergency: b.emergency !== null,
        doctor: b.provider.name,
        // Medical: null for who may not read records.
        diagnosis: medical ? (b.visit?.diagnosis ?? null) : null,
        diagnoses: medical ? (b.visit?.diagnoses ?? []) : [],
      })),
    };
  }

  private async expectInsurer(tx: TenantTx, id: string | null | undefined): Promise<void> {
    if (id && !(await tx.clinicInsurer.count({ where: { id } }))) {
      throw new BadRequestException({ code: 'INSURER_NOT_FOUND' });
    }
  }

  async create(tx: TenantTx, ctx: Ctx, input: PatientInput & { name: string }) {
    await this.expectInsurer(tx, input.insurerId);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_patients:${ctx.tenantId}`}, 0))`;
    const next = (await tx.clinicPatient.count()) + 1;
    try {
      const row = await tx.clinicPatient.create({
        data: {
          ...data(input),
          name: input.name,
          tenantId: ctx.tenantId,
          fileNo: `P-${String(next).padStart(5, '0')}`,
          createdBy: ctx.userId,
        },
      });
      await audit(tx, ctx, 'patient.create', 'clinic_patient', row.id, { fileNo: row.fileNo });
      return { id: row.id, fileNo: row.fileNo };
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PATIENT_EXISTS' });
      throw err;
    }
  }

  async update(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    { expectedUpdatedAt, ...input }: PatientInput & { expectedUpdatedAt?: string },
  ): Promise<void> {
    // A merge or another edit running now is waited for, and then read.
    await tx.$executeRaw`SELECT 1 FROM clinic_patients WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.clinicPatient.findUnique({
      where: { id },
      select: { insurerId: true, updatedAt: true, mergedIntoId: true },
    });
    if (!before) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
    if (before.mergedIntoId) throw new ConflictException({ code: 'PATIENT_MERGED' });
    // Saving what was typed over an older file would drop what was added to it since.
    if (expectedUpdatedAt && Date.parse(expectedUpdatedAt) !== before.updatedAt.getTime()) {
      throw new ConflictException({ code: 'PATIENT_CHANGED' });
    }
    // One insurer's member number and share never follow the patient to another.
    if (input.insurerId !== undefined && input.insurerId !== before.insurerId) {
      const gone = input.insurerId === null;
      input = {
        ...input,
        memberNo: gone ? null : (input.memberNo ?? null),
        copayPercent: gone ? null : (input.copayPercent ?? null),
        policyExpiry: gone ? null : (input.policyExpiry ?? null),
      };
    }
    await this.expectInsurer(tx, input.insurerId);
    try {
      await tx.clinicPatient.update({ where: { id }, data: data(input) });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PATIENT_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'patient.update', 'clinic_patient', id);
  }
}
