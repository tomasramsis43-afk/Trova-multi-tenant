import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { liveInvoices } from '../projects/billed.js';
import { audit, companyDay, type Ctx } from './common.js';
import { names } from './stay.service.js';

/**
 * Every table whose rows name a patient. A merge moves all of them (clinic_merge_patient_records
 * holds the same list, and the database refuses new rows against a merged file on each). A test
 * reads the schema and fails when a table references patients without being here.
 */
export const MERGE_TABLES = [
  'bookings',
  'clinic_visits',
  'clinic_claims',
  'clinic_orders',
  'clinic_admissions',
  'clinic_extra_claims',
  'clinic_emergencies',
  'clinic_medical_reports',
  'clinic_approvals',
  'clinic_consents',
  'clinic_referrals',
  'clinic_appointment_requests',
  'clinic_incidents',
  'clinic_immunizations',
  'clinic_blood_groups',
  'clinic_blood_requests',
] as const;
export type MergeTable = (typeof MERGE_TABLES)[number];

/** Fields where one value is kept: when both files have different ones, the user says which. */
export const CHOICE_FIELDS = [
  'name',
  'phone',
  'nationalId',
  'birthDate',
  'gender',
  'address',
  'emergencyContact',
  'bloodGroup',
  'insurance',
] as const;
export type ChoiceField = (typeof CHOICE_FIELDS)[number];
export type Choice = 'kept' | 'merged';

/** What must be said twice: it may mean these are two different people. */
export const CONFIRMABLE = ['nationalId', 'birthDate', 'gender', 'bloodGroup', 'inactive'] as const;
export type Confirmable = (typeof CONFIRMABLE)[number];

export interface MergeInput {
  fromId: string;
  reason: string;
  /** The kept file's number, typed by hand: the merge cannot be undone. */
  fileNo: string;
  /** What the preview showed: a file that changed since is compared again. */
  version: string;
  choices: Partial<Record<ChoiceField, Choice>>;
  confirm: Confirmable[];
}

const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

async function load(tx: TenantTx, id: string) {
  const p = await tx.clinicPatient.findUnique({
    where: { id },
    include: {
      insurer: { select: { name: true } },
      bloodGroups: { orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }], take: 1 },
    },
  });
  if (!p) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
  return p;
}
type Loaded = Awaited<ReturnType<typeof load>>;

const insuranceOf = (p: Loaded) =>
  p.insurerId
    ? {
        insurerId: p.insurerId,
        insurer: p.insurer!.name,
        memberNo: p.memberNo,
        copayPercent: p.copayPercent,
        policyExpiry: day(p.policyExpiry),
      }
    : null;

const values = (p: Loaded) => ({
  name: p.name,
  phone: p.phone,
  nationalId: p.nationalId,
  birthDate: day(p.birthDate),
  gender: p.gender,
  address: p.address,
  emergencyContact: p.emergencyContact,
  bloodGroup: p.bloodGroup,
  insurance: insuranceOf(p),
  allergies: p.allergies,
  chronic: p.chronic,
  medicalNotes: p.medicalNotes,
});

const groupText = (g: { abo: string; rhPositive: boolean } | undefined) =>
  g ? `${g.abo}${g.rhPositive ? '+' : '-'}` : null;

/** Free text of both files, nothing dropped; the same words are not written twice. */
function combine(a: string | null, b: string | null, divider = '\n'): string | null {
  const one = a?.trim() || null;
  const two = b?.trim() || null;
  if (!one || !two) return one ?? two;
  if (one === two) return one;
  return `${one}${divider}${two}`;
}

const combined = (kept: Loaded, merged: Loaded) => ({
  // No heading between them: the allergy check reads this text line by line.
  allergies: combine(kept.allergies, merged.allergies),
  chronic: combine(kept.chronic, merged.chronic),
  medicalNotes: combine(
    kept.medicalNotes,
    merged.medicalNotes,
    `\n— من الملف ${merged.fileNo} —\n`,
  ),
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

@Injectable()
export class PatientMergeService {
  /** Files that look like this one: the same national id, phone, or name and birth date. */
  async duplicates(tx: TenantTx, ctx: Ctx, id: string) {
    await load(tx, id);
    const rows = await tx.$queryRaw<
      {
        id: string;
        fileNo: string;
        name: string;
        phone: string | null;
        birthDate: Date | null;
        nationalId: boolean;
        samePhone: boolean;
        nameAndBirth: boolean;
      }[]
    >`
      WITH f AS (
        SELECT id, file_no, name, phone, birth_date,
               upper(regexp_replace(coalesce(national_id, ''), '[^0-9A-Za-z]', '', 'g')) AS nid,
               right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 9) AS tel,
               regexp_replace(
                 translate(lower(name), 'أإآٱىةـ', 'اااايه'), '[[:space:]ً-ْ]', '', 'g') AS plain
          FROM clinic_patients
         WHERE tenant_id = ${ctx.tenantId}::uuid AND merged_into_id IS NULL
      )
      SELECT o.id, o.file_no AS "fileNo", o.name, o.phone, o.birth_date AS "birthDate",
             (o.nid <> '' AND o.nid = me.nid) AS "nationalId",
             (length(o.tel) >= 6 AND o.tel = me.tel) AS "samePhone",
             coalesce(o.plain = me.plain AND o.birth_date = me.birth_date, false) AS "nameAndBirth"
        FROM f me JOIN f o ON o.id <> me.id
       WHERE me.id = ${id}::uuid
         AND ((o.nid <> '' AND o.nid = me.nid)
           OR (length(o.tel) >= 6 AND o.tel = me.tel)
           OR (o.plain = me.plain AND o.birth_date = me.birth_date))
       ORDER BY 6 DESC, 8 DESC, 7 DESC, o.file_no
       LIMIT 20`;
    return rows.map((r) => ({
      id: r.id,
      fileNo: r.fileNo,
      name: r.name,
      phone: r.phone,
      birthDate: day(r.birthDate),
      reasons: [
        ...(r.nationalId ? (['nationalId'] as const) : []),
        ...(r.nameAndBirth ? (['nameAndBirth'] as const) : []),
        ...(r.samePhone ? (['phone'] as const) : []),
      ],
    }));
  }

  private async counts(tx: TenantTx, id: string): Promise<Record<MergeTable, number>> {
    const out = {} as Record<MergeTable, number>;
    for (const table of MERGE_TABLES) {
      // The names are the fixed list above.
      const [row] = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${table} WHERE patient_id = $1::uuid`,
        id,
      );
      out[table] = row!.n;
    }
    return out;
  }

  /** What stands in the way. Each is resolved on the files themselves, never by the merge. */
  private async blocks(tx: TenantTx, kept: Loaded, merged: Loaded) {
    const blocks: { code: string; detail?: string }[] = [];
    if (kept.id === merged.id) return [{ code: 'MERGE_SAME_FILE' }];
    if (kept.mergedIntoId || merged.mergedIntoId) return [{ code: 'PATIENT_MERGED' }];
    const one = groupText(kept.bloodGroups[0]);
    const two = groupText(merged.bloodGroups[0]);
    if (one && two && one !== two) {
      blocks.push({ code: 'MERGE_BLOOD_GROUP', detail: `${one} / ${two}` });
    }
    const where = { patientId: { in: [kept.id, merged.id] } };
    const admitted = await tx.clinicAdmission.findMany({
      where: { ...where, status: 'admitted' },
      select: { patientId: true },
    });
    const emergencies = await tx.clinicEmergency.findMany({
      where: { ...where, status: { in: ['waiting', 'treating'] } },
      select: { patientId: true },
    });
    if (admitted.length > 1) blocks.push({ code: 'MERGE_BOTH_ADMITTED' });
    if (emergencies.length > 1) blocks.push({ code: 'MERGE_BOTH_EMERGENCY' });
    if (admitted.some((a) => emergencies.some((e) => e.patientId !== a.patientId))) {
      blocks.push({ code: 'MERGE_ADMITTED_AND_EMERGENCY' });
    }
    const doses = await tx.$queryRaw<{ vaccine: string; doseNo: number }[]>`
      SELECT v.name AS vaccine, a.dose_no AS "doseNo"
        FROM clinic_immunizations a
        JOIN clinic_immunizations b
          ON b.vaccine_id = a.vaccine_id AND b.dose_no = a.dose_no
        JOIN clinic_vaccines v ON v.id = a.vaccine_id
       WHERE a.patient_id = ${kept.id}::uuid AND b.patient_id = ${merged.id}::uuid
         AND a.voided_at IS NULL AND b.voided_at IS NULL
       ORDER BY 1, 2`;
    if (doses.length) {
      blocks.push({
        code: 'MERGE_DOSE_CONFLICT',
        detail: doses.map((d) => `${d.vaccine} (${d.doseNo})`).join('، '),
      });
    }
    return blocks;
  }

  /** Services of this file not yet billed, or an insurer's approval still waiting to be used. */
  private async unsettled(tx: TenantTx, ctx: Ctx, id: string): Promise<boolean> {
    const bookings = await tx.booking.findMany({
      where: { patientId: id, status: { notIn: ['cancelled', 'no_show'] }, followUp: false },
      select: { invoiceId: true, claim: { select: { invoiceId: true } } },
    });
    const orders = await tx.clinicOrder.findMany({
      where: { patientId: id, status: { not: 'cancelled' }, price: { gt: 0 } },
      select: { invoiceId: true, claim: { select: { invoiceId: true } } },
    });
    const stays = await tx.clinicAdmission.findMany({
      where: { patientId: id, status: { not: 'cancelled' } },
      select: {
        status: true,
        total: true,
        invoiceId: true,
        extraClaims: { select: { invoiceId: true } },
      },
    });
    const items = [
      ...[...bookings, ...orders].map((r) => [r.invoiceId, r.claim?.invoiceId]),
      // A stay has no total until discharge; a total of zero leaves nothing to bill.
      ...stays
        .filter((s) => s.status === 'admitted' || s.total?.gt(0))
        .map((s) => [s.invoiceId, ...s.extraClaims.map((c) => c.invoiceId)]),
    ];
    const live = await liveInvoices(tx, items.flat());
    if (items.some((ids) => !ids.some((i) => i && live.has(i)))) return true;

    const today = toDate(await companyDay(tx, ctx.tenantId));
    const approvals = await tx.clinicApproval.findMany({
      where: {
        patientId: id,
        OR: [
          { status: 'requested' },
          {
            status: { in: ['approved', 'partial'] },
            OR: [{ validTo: null }, { validTo: { gte: today } }],
          },
        ],
      },
      select: { id: true, status: true },
    });
    if (approvals.some((a) => a.status === 'requested')) return true;
    const uses = await tx.clinicApprovalUse.findMany({
      where: { approvalId: { in: approvals.map((a) => a.id) } },
      select: { approvalId: true, invoiceId: true },
    });
    const billed = await liveInvoices(
      tx,
      uses.map((u) => u.invoiceId),
    );
    const used = new Set(uses.filter((u) => billed.has(u.invoiceId)).map((u) => u.approvalId));
    return approvals.some((a) => !used.has(a.id));
  }

  private async compare(tx: TenantTx, ctx: Ctx, keptId: string, fromId: string) {
    const kept = await load(tx, keptId);
    const merged = await load(tx, fromId);
    const side = async (p: Loaded) => ({
      id: p.id,
      fileNo: p.fileNo,
      isActive: p.isActive,
      ...values(p),
      verifiedGroup: groupText(p.bloodGroups[0]),
      counts: await this.counts(tx, p.id),
    });
    const a = await side(kept);
    const b = await side(merged);
    const choose = CHOICE_FIELDS.filter((f) => a[f] !== null && b[f] !== null && !same(a[f], b[f]));
    const confirm: Confirmable[] = (['nationalId', 'birthDate', 'gender'] as const).filter((f) =>
      choose.includes(f),
    );
    if (!a.isActive && b.isActive) confirm.push('inactive');
    const blocks = await this.blocks(tx, kept, merged);
    const sameDay = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM bookings x JOIN bookings y
          ON y.provider_id = x.provider_id AND y.date = x.date
       WHERE x.patient_id = ${kept.id}::uuid AND y.patient_id = ${merged.id}::uuid
         AND x.status NOT IN ('cancelled', 'no_show') AND y.status NOT IN ('cancelled', 'no_show')`;
    const view = {
      kept: a,
      merged: b,
      choose,
      confirm,
      combined: combined(kept, merged),
      blocks,
      warnings: [
        ...(sameDay[0]!.n ? ['MERGE_SAME_DAY_BOOKING'] : []),
        // What is billed later is billed under the insurance the merged file ends up with.
        ...(kept.insurerId !== merged.insurerId && (await this.unsettled(tx, ctx, merged.id))
          ? ['MERGE_INSURER_UNBILLED']
          : []),
      ],
    };
    const version = createHash('sha256').update(JSON.stringify(view)).digest('hex');
    return { view: { ...view, version }, kept, merged };
  }

  async preview(tx: TenantTx, ctx: Ctx, keptId: string, fromId: string) {
    const { view } = await this.compare(tx, ctx, keptId, fromId);
    // Both medical files were opened.
    await audit(tx, ctx, 'patient.view_medical', 'clinic_patient', keptId);
    await audit(tx, ctx, 'patient.view_medical', 'clinic_patient', fromId);
    return view;
  }

  async merge(tx: TenantTx, ctx: Ctx, keptId: string, input: MergeInput) {
    const { fromId } = input;
    if (keptId === fromId) throw new ConflictException({ code: 'MERGE_SAME_FILE' });
    const ids = [keptId, fromId].sort();
    const lock = (key: string) =>
      tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${key}:${ctx.tenantId}`}, 0))`;
    // One merge at a time, and no blood group decision on either file while it runs.
    await lock('clinic_patient_merge');
    for (const id of ids) await lock(`clinic_blood_group:${id}`);
    // New records wait on these rows, and read the merge when it is done.
    for (const id of ids) {
      await tx.$executeRaw`SELECT 1 FROM clinic_patients WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const { view, kept, merged } = await this.compare(tx, ctx, keptId, fromId);
    const blocked = view.blocks[0];
    if (blocked) throw new ConflictException({ ...blocked });
    if (view.version !== input.version) {
      throw new ConflictException({ code: 'MERGE_PREVIEW_OUTDATED' });
    }
    if (input.fileNo.trim().toUpperCase() !== kept.fileNo.toUpperCase()) {
      throw new BadRequestException({ code: 'MERGE_FILE_NO' });
    }
    const missing = view.choose.filter((f) => !input.choices[f]);
    if (missing.length) {
      throw new BadRequestException({ code: 'MERGE_CHOICE_REQUIRED', fields: missing });
    }
    const from = (f: ChoiceField): Loaded => {
      if (view.choose.includes(f)) return input.choices[f] === 'merged' ? merged : kept;
      return view.kept[f] === null ? merged : kept;
    };
    const bloodGroup = from('bloodGroup').bloodGroup;
    const verified = view.kept.verifiedGroup ?? view.merged.verifiedGroup;
    const needed = [...view.confirm];
    if (verified && bloodGroup && bloodGroup !== verified) needed.push('bloodGroup');
    const unsaid = needed.filter((c) => !input.confirm.includes(c));
    if (unsaid.length) {
      throw new BadRequestException({ code: 'MERGE_CONFIRM_REQUIRED', fields: unsaid });
    }
    const nationalId = from('nationalId').nationalId;
    const insured = from('insurance');
    const result = {
      name: from('name').name,
      phone: from('phone').phone,
      nationalId,
      birthDate: from('birthDate').birthDate,
      gender: from('gender').gender,
      address: from('address').address,
      emergencyContact: from('emergencyContact').emergencyContact,
      bloodGroup,
      insurerId: insured.insurerId,
      memberNo: insured.memberNo,
      copayPercent: insured.copayPercent,
      policyExpiry: insured.policyExpiry,
      ...combined(kept, merged),
    };

    await tx.clinicPatient.update({
      where: { id: fromId },
      data: {
        mergedIntoId: keptId,
        isActive: false,
        // A national id belongs to one file: it moves with the choice, else stays where it was.
        ...(nationalId && nationalId === merged.nationalId ? { nationalId: null } : {}),
      },
    });
    await tx.clinicPatient.update({ where: { id: keptId }, data: result });
    const [row] = await tx.$queryRaw<{ moved: Record<string, string[]> }[]>`
      SELECT clinic_merge_patient_records(${fromId}::uuid, ${keptId}::uuid) AS moved`;
    const moved = row!.moved;

    await tx.clinicPatientMerge.create({
      data: {
        tenantId: ctx.tenantId,
        keptId,
        mergedId: fromId,
        reason: input.reason,
        createdBy: ctx.userId,
        details: {
          before: {
            kept: { fileNo: kept.fileNo, isActive: kept.isActive, ...values(kept) },
            merged: { fileNo: merged.fileNo, isActive: merged.isActive, ...values(merged) },
          },
          choices: input.choices,
          confirmed: input.confirm,
          moved,
        },
      },
      select: { id: true },
    });
    const counts = Object.fromEntries(Object.entries(moved).map(([t, list]) => [t, list.length]));
    await audit(tx, ctx, 'patient.merge', 'clinic_patient', keptId, {
      from: fromId,
      fromFileNo: merged.fileNo,
      moved: counts,
    });
    await audit(tx, ctx, 'patient.merged_away', 'clinic_patient', fromId, {
      into: keptId,
      intoFileNo: kept.fileNo,
    });
    return { id: keptId, moved: counts };
  }

  /** The files merged into this one, directly or through a later merge. */
  async history(tx: TenantTx, ctx: Ctx, id: string) {
    const files = await tx.clinicPatient.findMany({
      where: { mergedIntoId: id },
      select: { id: true },
    });
    const rows = await tx.clinicPatientMerge.findMany({
      where: { mergedId: { in: files.map((f) => f.id) } },
      include: { merged: { select: { fileNo: true } }, kept: { select: { fileNo: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const name = await names(
      tx,
      rows.map((r) => r.createdBy),
    );
    await audit(tx, ctx, 'patient.merge_history', 'clinic_patient', id);
    return rows.map((r) => {
      const details = r.details as {
        before: { kept: object; merged: object };
        moved: Record<string, string[]>;
      };
      return {
        fileNo: r.merged.fileNo,
        into: r.kept.fileNo,
        reason: r.reason,
        by: name(r.createdBy),
        at: r.createdAt.toISOString(),
        moved: Object.fromEntries(
          Object.entries(details.moved).map(([t, list]) => [t, list.length]),
        ),
        before: details.before,
      };
    });
  }
}
