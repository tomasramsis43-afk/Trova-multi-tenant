import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { z } from 'zod';
import { addDays, fmt, toDate } from '../accounting/dates.js';
import { STARTERS, type ConsentKind } from './consent-starters.js';
import { neededFor, signerError, signersFor, type NeededKind } from './consents.js';
import { audit, companyDateOf, companyDay, type Ctx, expectNotMerged } from './common.js';
import { names } from './stay.service.js';
import { ageYears } from './watch.js';

/** A clock a little ahead of the server's is not "in the future". */
const SKEW_MS = 2 * 60_000;

const line = (max: number) => z.string().trim().min(1).max(max);
const long = z.string().trim().max(4000).nullable();

/** The snapshots kept as JSON: checked before they are written. */
const Form = z.strictObject({
  titleAr: line(200),
  titleEn: line(200),
  bodyAr: line(10_000),
  bodyEn: z.string().max(10_000).nullable(),
  validityDays: z.number().int().min(1).max(365),
});
const Details = z.strictObject({
  procedureName: z.string().max(200).nullable(),
  expected: long,
  risks: long,
  alternatives: long,
  refusal: long,
  notes: long,
  interpreter: z.string().max(160).nullable(),
  /** What the operation was when this was written: another procedure needs another consent. */
  operation: z.strictObject({ procedureId: z.string(), side: z.string().nullable() }).nullable(),
});
const Person = z.strictObject({
  name: line(160),
  relationship: line(100),
  idNumber: z.string().max(40).nullable(),
});
const Signature = z.strictObject({
  patient: z.boolean(),
  guardian: Person.nullable(),
  reason: z.string().max(500).nullable(),
  witnesses: z.tuple([line(160), line(160)]),
  copyRequested: z.boolean(),
  copyGiven: z.boolean(),
});

export interface TemplateInput {
  kind?: ConsentKind;
  titleAr?: string;
  titleEn?: string;
  bodyAr?: string;
  bodyEn?: string | null;
  validityDays?: number;
  isActive?: boolean;
}

export type Source =
  | { patientId: string }
  | { appointmentId: string }
  | { admissionId: string }
  | { operationId: string };

export interface ConsentInput {
  templateId: string;
  appointmentId?: string;
  admissionId?: string;
  operationId?: string;
  providerId?: string;
  language?: 'ar' | 'en';
  procedureName?: string | null;
  expected?: string | null;
  risks?: string | null;
  alternatives?: string | null;
  refusal?: string | null;
  notes?: string | null;
  interpreter?: string | null;
}

export interface SignatureInput {
  outcome: 'signed' | 'refused';
  signedAt?: string;
  patient: boolean;
  guardian?: { name: string; relationship: string; idNumber?: string | null } | null;
  reason?: string | null;
  witnesses: [string, string];
  copyRequested: boolean;
  copyGiven: boolean;
}

export interface OperationRef {
  id: string;
  procedureId: string;
  side: string | null;
  anesthesia: string | null;
}

/**
 * Which consents each operation still lacks on a day: a signed one, not withdrawn, still in
 * date, written for the same procedure and side.
 */
export async function consentState(
  tx: TenantTx,
  operations: OperationRef[],
  day: string,
): Promise<Map<string, { needed: NeededKind[]; missing: NeededKind[]; any: boolean }>> {
  const rows = await tx.clinicConsent.findMany({
    where: { operationId: { in: operations.map((o) => o.id) } },
    select: {
      operationId: true,
      kind: true,
      status: true,
      validUntil: true,
      details: true,
      form: true,
    },
  });
  return new Map(
    operations.map((o) => {
      const own = rows.filter((r) => r.operationId === o.id);
      const good = new Set(
        own
          .filter((r) => {
            const was = (r.details as z.infer<typeof Details>).operation;
            return (
              r.status === 'signed' &&
              fmt(r.validUntil!) >= day &&
              // Signed by the day of the operation, not afterwards.
              fmt(addDays(r.validUntil!, -(r.form as z.infer<typeof Form>).validityDays)) <= day &&
              was?.procedureId === o.procedureId &&
              was.side === o.side
            );
          })
          .map((r) => r.kind),
      );
      const needed = neededFor(o.anesthesia);
      return [o.id, { needed, missing: needed.filter((k) => !good.has(k)), any: own.length > 0 }];
    }),
  );
}

export async function consentRequired(tx: TenantTx): Promise<boolean> {
  const s = await tx.clinicSettings.findFirst({ select: { requireConsent: true } });
  return s?.requireConsent ?? false;
}

/** Shared with the operations: a consent is not withdrawn while its operation is starting. */
export async function lockTheatre(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_operations:${tenantId}`}, 0))`;
}

const include = {
  patient: { select: { id: true, name: true, fileNo: true, birthDate: true } },
  provider: { select: { name: true } },
  operation: { select: { name: true, admissionId: true } },
} as const;

/**
 * Consent forms and patients' consents. The words are copied when a consent is prepared and
 * never edited; the signature is on paper and recorded here. Nothing is deleted.
 */
@Injectable()
export class ConsentsService {
  // ---------- Templates and the switch ----------

  async templates(tx: TenantTx) {
    const rows = await tx.clinicConsentTemplate.findMany({
      orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return {
      requireConsent: await consentRequired(tx),
      starters: STARTERS.map(({ kind, titleAr }) => ({ kind, titleAr })),
      rows: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        titleAr: r.titleAr,
        titleEn: r.titleEn,
        bodyAr: r.bodyAr,
        bodyEn: r.bodyEn,
        validityDays: r.validityDays,
        isActive: r.isActive,
      })),
    };
  }

  async createTemplate(
    tx: TenantTx,
    ctx: Ctx,
    input: TemplateInput & { kind: ConsentKind; titleAr: string; titleEn: string; bodyAr: string },
  ) {
    const row = await tx.clinicConsentTemplate.create({
      data: { ...input, tenantId: ctx.tenantId, createdBy: ctx.userId },
      select: { id: true },
    });
    await audit(tx, ctx, 'consent_template.create', 'clinic_consent_template', row.id);
    return row;
  }

  addStarter(tx: TenantTx, ctx: Ctx, kind: ConsentKind) {
    return this.createTemplate(
      tx,
      ctx,
      STARTERS.find((s) => s.kind === kind)!,
    );
  }

  async updateTemplate(tx: TenantTx, ctx: Ctx, id: string, input: TemplateInput): Promise<void> {
    const { count } = await tx.clinicConsentTemplate.updateMany({ where: { id }, data: input });
    if (!count) throw new NotFoundException({ code: 'CONSENT_TEMPLATE_NOT_FOUND' });
    await audit(tx, ctx, 'consent_template.update', 'clinic_consent_template', id);
  }

  async setRequired(tx: TenantTx, ctx: Ctx, requireConsent: boolean): Promise<void> {
    await lockTheatre(tx, ctx.tenantId);
    await tx.clinicSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, requireConsent },
      update: { requireConsent },
    });
    await audit(tx, ctx, 'consent.settings', 'clinic_settings', ctx.tenantId, { requireConsent });
  }

  // ---------- Consents ----------

  private async place(tx: TenantTx, input: ConsentInput) {
    if (input.appointmentId) {
      const b = await tx.booking.findUnique({ where: { id: input.appointmentId } });
      if (!b?.patientId) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
      if (b.status === 'cancelled' || b.status === 'no_show') {
        throw new ConflictException({ code: 'BOOKING_STATUS', status: b.status });
      }
      return {
        at: { bookingId: b.id },
        patientId: b.patientId,
        providerId: b.providerId,
        operation: null,
      };
    }
    if (input.admissionId) {
      const a = await tx.clinicAdmission.findUnique({ where: { id: input.admissionId } });
      if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
      if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
      return {
        at: { admissionId: a.id },
        patientId: a.patientId,
        providerId: a.providerId,
        operation: null,
      };
    }
    const o = await tx.clinicOperation.findUnique({
      where: { id: input.operationId },
      include: { admission: { select: { patientId: true, status: true } } },
    });
    if (!o) throw new NotFoundException({ code: 'OPERATION_NOT_FOUND' });
    if (o.status !== 'scheduled' || o.admission.status !== 'admitted') {
      throw new ConflictException({ code: 'OPERATION_CLOSED' });
    }
    return {
      at: { operationId: o.id },
      patientId: o.admission.patientId,
      providerId: o.surgeonId,
      operation: o,
    };
  }

  async prepare(tx: TenantTx, ctx: Ctx, input: ConsentInput): Promise<{ id: string }> {
    const template = await tx.clinicConsentTemplate.findUnique({
      where: { id: input.templateId },
    });
    if (!template?.isActive) throw new BadRequestException({ code: 'CONSENT_TEMPLATE_NOT_FOUND' });
    const place = await this.place(tx, input);
    const providerId = input.providerId ?? place.providerId;
    if (!(await tx.clinicDoctor.count({ where: { providerId } }))) {
      throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
    }
    const o = place.operation;
    const row = await tx.clinicConsent.create({
      data: {
        ...place.at,
        tenantId: ctx.tenantId,
        patientId: place.patientId,
        templateId: template.id,
        kind: template.kind,
        form: Form.parse({
          titleAr: template.titleAr,
          titleEn: template.titleEn,
          bodyAr: template.bodyAr,
          bodyEn: template.bodyEn,
          validityDays: template.validityDays,
        }),
        details: Details.parse({
          procedureName: input.procedureName ?? o?.name ?? null,
          expected: input.expected ?? null,
          risks: input.risks ?? null,
          alternatives: input.alternatives ?? null,
          refusal: input.refusal ?? null,
          notes: input.notes ?? null,
          interpreter: input.interpreter ?? null,
          operation: o ? { procedureId: o.procedureId, side: o.side } : null,
        }),
        providerId,
        language: input.language ?? 'ar',
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'consent.prepare', 'clinic_consent', row.id);
    return row;
  }

  /** The consent, locked, in one of the statuses that allow what is asked. */
  private async locked(tx: TenantTx, ctx: Ctx, id: string, allowed: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_consents WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.clinicConsent.findUnique({ where: { id }, include });
    if (!c) throw new NotFoundException({ code: 'CONSENT_NOT_FOUND' });
    if (c.status !== allowed) {
      throw new ConflictException({ code: 'CONSENT_STATUS', status: c.status });
    }
    if (c.operationId) await lockTheatre(tx, ctx.tenantId);
    return c;
  }

  async record(tx: TenantTx, ctx: Ctx, id: string, input: SignatureInput): Promise<void> {
    const c = await this.locked(tx, ctx, id, 'prepared');
    const signedAt = input.signedAt ? new Date(input.signedAt) : new Date();
    if (signedAt.getTime() > Date.now() + SKEW_MS) {
      throw new BadRequestException({ code: 'TIME_IN_FUTURE' });
    }
    const day = await companyDateOf(tx, ctx.tenantId, signedAt);
    const age = ageYears(c.patient.birthDate, day);
    const refused = input.outcome === 'refused';
    const wrong = signerError(
      age,
      {
        patient: input.patient,
        guardian: Boolean(input.guardian),
        reason: Boolean(input.reason?.trim()),
      },
      refused,
    );
    if (wrong) throw new BadRequestException({ code: wrong });
    const signature = Signature.parse({
      patient: input.patient,
      guardian: input.guardian
        ? { ...input.guardian, idNumber: input.guardian.idNumber ?? null }
        : null,
      reason: input.reason ?? null,
      witnesses: input.witnesses,
      copyRequested: input.copyRequested,
      copyGiven: input.copyGiven,
    });
    const { validityDays } = c.form as z.infer<typeof Form>;
    await tx.clinicConsent.update({
      where: { id },
      data: {
        status: input.outcome,
        signature,
        signedAt,
        validUntil: refused ? null : addDays(toDate(day), validityDays),
        recordedBy: ctx.userId,
        recordedAt: new Date(),
      },
    });
    await audit(tx, ctx, refused ? 'consent.refuse' : 'consent.sign', 'clinic_consent', id);
  }

  async withdraw(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { who: string; reason: string },
  ): Promise<void> {
    await this.locked(tx, ctx, id, 'signed');
    await tx.clinicConsent.update({
      where: { id },
      data: {
        status: 'withdrawn',
        withdrawnAt: new Date(),
        withdrawnBy: ctx.userId,
        withdrawnWho: input.who,
        withdrawReason: input.reason,
      },
    });
    await audit(tx, ctx, 'consent.withdraw', 'clinic_consent', id);
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.locked(tx, ctx, id, 'prepared');
    await tx.clinicConsent.update({
      where: { id },
      data: {
        status: 'cancelled',
        cancelledAt: new Date(),
        cancelledBy: ctx.userId,
        cancelReason: reason,
      },
    });
    await audit(tx, ctx, 'consent.cancel', 'clinic_consent', id);
  }

  /** Newest first. A stay's list takes its operations' consents with it. */
  async list(tx: TenantTx, ctx: Ctx, source: Source) {
    let where: Prisma.ClinicConsentWhereInput;
    let entity: [string, string];
    if ('patientId' in source) {
      await expectNotMerged(tx, source.patientId);
      where = { patientId: source.patientId };
      entity = ['clinic_patient', source.patientId];
    } else if ('appointmentId' in source) {
      where = { bookingId: source.appointmentId };
      entity = ['booking', source.appointmentId];
    } else if ('admissionId' in source) {
      where = {
        OR: [
          { admissionId: source.admissionId },
          { operation: { admissionId: source.admissionId } },
        ],
      };
      entity = ['clinic_admission', source.admissionId];
    } else {
      where = { operationId: source.operationId };
      entity = ['clinic_operation', source.operationId];
    }
    const rows = await tx.clinicConsent.findMany({
      where,
      include,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    await audit(tx, ctx, 'consent.view', entity[0], entity[1]);
    const today = await companyDay(tx, ctx.tenantId);
    const scanned = new Set(
      (
        await tx.attachment.findMany({
          where: { parentType: 'clinic_consent', parentId: { in: rows.map((r) => r.id) } },
          select: { parentId: true },
        })
      ).map((a) => a.parentId),
    );
    const name = await names(
      tx,
      rows.flatMap((r) => [r.createdBy, r.recordedBy, r.withdrawnBy, r.cancelledBy]),
    );
    return rows.map((r) => {
      const age = ageYears(r.patient.birthDate, today);
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        language: r.language,
        form: r.form,
        details: r.details,
        doctor: r.provider.name,
        operation: r.operation?.name ?? null,
        patient: {
          name: r.patient.name,
          fileNo: r.patient.fileNo,
          birthDate: r.patient.birthDate ? fmt(r.patient.birthDate) : null,
          age,
        },
        /** Who has to sign, on today's age. */
        signers: signersFor(age),
        signature: r.signature,
        signedAt: r.signedAt?.toISOString() ?? null,
        validUntil: r.validUntil ? fmt(r.validUntil) : null,
        expired: r.status === 'signed' && fmt(r.validUntil!) < today,
        scanned: scanned.has(r.id),
        preparedBy: name(r.createdBy),
        createdAt: r.createdAt.toISOString(),
        recordedBy: name(r.recordedBy),
        withdrawn: r.withdrawnAt
          ? {
              at: r.withdrawnAt.toISOString(),
              who: r.withdrawnWho,
              reason: r.withdrawReason,
              by: name(r.withdrawnBy),
            }
          : null,
        cancelReason: r.cancelReason,
      };
    });
  }
}
