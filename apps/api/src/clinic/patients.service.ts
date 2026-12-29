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
    const where: Prisma.ClinicPatientWhereInput = q.q
      ? {
          OR: [
            { name: { contains: q.q, mode: 'insensitive' } },
            { phone: { contains: q.q } },
            { nationalId: { contains: q.q } },
            { fileNo: { contains: q.q, mode: 'insensitive' } },
          ],
        }
      : {};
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
      include: { insurer: { select: { name: true } } },
    });
    if (!p) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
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

  async update(tx: TenantTx, ctx: Ctx, id: string, input: PatientInput): Promise<void> {
    const before = await tx.clinicPatient.findUnique({
      where: { id },
      select: { insurerId: true },
    });
    if (!before) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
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
