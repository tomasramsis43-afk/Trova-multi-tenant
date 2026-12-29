import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { allergyHit } from './allergy.js';
import { audit, type Ctx } from './common.js';
import {
  byPosition,
  DiagnosesService,
  diagnosisView,
  type DiagnosisInput,
} from './diagnoses.service.js';
import { dispensedOf, dispenseState } from './dispensed.js';

export interface PrescriptionLine {
  drug: string;
  dose?: string | null;
  frequency?: string | null;
  duration?: string | null;
  note?: string | null;
  /** A line already saved, sent back with its id. */
  id?: string;
  itemId?: string | null;
  qty?: string | null;
  allergyAck?: boolean;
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
  /** Missing: left as they are. Empty: cleared. */
  diagnoses?: DiagnosisInput[];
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

type SavedLine = Prisma.ClinicPrescriptionLineGetPayload<object>;

const WORDS = ['dose', 'frequency', 'duration', 'note', 'itemId'] as const;

/** Sent again as it was saved. */
const unchanged = (old: SavedLine, l: PrescriptionLine): boolean =>
  old.drug === l.drug &&
  WORDS.every((k) => old[k] === (l[k] ?? null)) &&
  (old.qty === null ? !l.qty : !!l.qty && compare(old.qty.toFixed(), l.qty) === 0);

/** The doctor's note and prescription of one appointment. Medical: records permissions only. */
@Injectable()
export class VisitsService {
  constructor(private readonly diagnoses: DiagnosesService) {}

  private async appointment(tx: TenantTx, bookingId: string) {
    const b = await tx.booking.findUnique({
      where: { id: bookingId },
      include: {
        provider: { select: { name: true } },
        patient: true,
        visit: {
          include: {
            lines: { where: { removedAt: null }, orderBy: { lineNo: 'asc' } },
            diagnoses: byPosition,
          },
        },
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
    const given = v ? (await dispensedOf(tx, [v.id])).qty : new Map<string, string>();
    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: v?.lines.flatMap((l) => l.itemId ?? []) ?? [] } },
          select: { id: true, nameAr: true },
        })
      ).map((i) => [i.id, i.nameAr]),
    );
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
        diagnoses: v.diagnoses.map(diagnosisView),
        lines: v.lines.map((l) => ({
          id: l.id,
          itemId: l.itemId,
          itemName: l.itemId ? (items.get(l.itemId) ?? null) : null,
          qty: l.qty?.toFixed() ?? null,
          allergyAck: l.allergyAck,
          ...dispenseState(l.qty?.toFixed() ?? null, given.get(l.id)),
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
    const { lines, followUpDate, updatedAt, diagnoses, ...fields } = input;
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
    const ids = await this.saveLines(
      tx,
      ctx,
      visit.id,
      b.visit?.lines ?? [],
      lines,
      b.patient.allergies,
    );
    if (diagnoses) await this.diagnoses.replace(tx, ctx, { visitId: visit.id }, diagnoses);
    await audit(tx, ctx, 'visit.save', 'booking', bookingId);
    return { updatedAt: visit.updatedAt.toISOString(), lines: ids };
  }

  /**
   * Lines keep their ids. One the pharmacy dispensed from stays as it is; one whose sale was
   * cancelled is retired when changed or removed, so what was once sold still points at it.
   * Returns the ids in the order sent.
   */
  private async saveLines(
    tx: TenantTx,
    ctx: Ctx,
    visitId: string,
    saved: SavedLine[],
    lines: PrescriptionLine[],
    allergies: string | null,
  ): Promise<string[]> {
    const old = new Map(saved.map((l) => [l.id, l]));
    const sent = lines.flatMap((l) => l.id ?? []);
    if (new Set(sent).size !== sent.length || sent.some((id) => !old.has(id))) {
      throw new BadRequestException({ code: 'RX_LINE_NOT_FOUND' });
    }
    const given = await dispensedOf(tx, [visitId]);
    const kept = new Set(lines.flatMap((l) => (l.id && unchanged(old.get(l.id)!, l) ? l.id : [])));
    const items = new Map(
      (
        await tx.item.findMany({
          where: {
            id: { in: lines.flatMap((l) => l.itemId ?? []) },
            isActive: true,
            isStocked: true,
          },
          select: { id: true, nameAr: true, drugInfo: { select: { ingredient: true } } },
        })
      ).map((i) => [i.id, i]),
    );
    const data = lines.map((l, i) => {
      if (l.id && kept.has(l.id)) return null;
      if (l.id && given.qty.has(l.id)) throw new ConflictException({ code: 'RX_LINE_DISPENSED' });
      const item = l.itemId ? items.get(l.itemId) : undefined;
      if (l.itemId && !item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
      const hit = allergyHit(allergies, l.drug, item?.nameAr, item?.drugInfo?.ingredient);
      if (hit && !l.allergyAck) {
        throw new ConflictException({
          code: 'ALLERGY_WARNING',
          match: true,
          allergies,
          line: i,
          drug: l.drug,
        });
      }
      return {
        drug: l.drug,
        dose: l.dose ?? null,
        frequency: l.frequency ?? null,
        duration: l.duration ?? null,
        note: l.note ?? null,
        itemId: l.itemId ?? null,
        qty: l.qty ? add('0', l.qty) : null,
        // Kept only when there was something to accept.
        allergyAck: hit,
      };
    });
    // Out of the way first, so that no line takes a number another still holds.
    await tx.$executeRaw`UPDATE clinic_prescription_lines SET line_no = -line_no
      WHERE visit_id = ${visitId}::uuid AND removed_at IS NULL`;
    const gone = saved.filter((l) => !sent.includes(l.id));
    if (gone.some((l) => given.qty.has(l.id))) {
      throw new ConflictException({ code: 'RX_LINE_DISPENSED' });
    }
    const replaced = saved.filter((l) => sent.includes(l.id) && !kept.has(l.id));
    const retired = [...gone, ...replaced].filter((l) => given.ever.has(l.id)).map((l) => l.id);
    await tx.clinicPrescriptionLine.updateMany({
      where: { id: { in: retired } },
      data: { removedAt: new Date() },
    });
    await tx.clinicPrescriptionLine.deleteMany({
      where: { id: { in: gone.filter((l) => !given.ever.has(l.id)).map((l) => l.id) } },
    });
    const ids: string[] = [];
    for (const [i, l] of lines.entries()) {
      const same = l.id && !retired.includes(l.id) ? l.id : null;
      if (same) {
        await tx.clinicPrescriptionLine.update({
          where: { id: same },
          data: { ...data[i], lineNo: i + 1 },
          select: { id: true },
        });
        ids.push(same);
      } else {
        const made = await tx.clinicPrescriptionLine.create({
          data: { ...data[i]!, tenantId: ctx.tenantId, visitId, lineNo: i + 1 },
          select: { id: true },
        });
        ids.push(made.id);
      }
    }
    return ids;
  }

  /** The pharmacy's medicines by name, code or ingredient, with what the branch holds. */
  async drugs(tx: TenantTx, bookingId: string, q: string) {
    const b = await this.appointment(tx, bookingId);
    const warehouses = await tx.warehouse.findMany({
      where: { branchId: b.branchId, isActive: true },
      select: { id: true },
    });
    const contains = { contains: q, mode: 'insensitive' as const };
    const items = await tx.item.findMany({
      where: {
        isActive: true,
        isStocked: true,
        drugInfo: { isNot: null },
        OR: [
          { nameAr: contains },
          { nameEn: contains },
          { sku: contains },
          { barcode: contains },
          { extraBarcodes: { some: { code: contains } } },
          { drugInfo: { is: { ingredient: contains } } },
        ],
      },
      select: {
        id: true,
        nameAr: true,
        drugInfo: {
          select: { ingredient: true, strength: true, form: true, prescription: true },
        },
        balances: {
          where: { warehouseId: { in: warehouses.map((w) => w.id) } },
          select: { qty: true },
        },
      },
      orderBy: { nameAr: 'asc' },
      take: 20,
    });
    return items.map((i) => ({
      itemId: i.id,
      name: i.nameAr,
      ingredient: i.drugInfo!.ingredient,
      strength: i.drugInfo!.strength,
      form: i.drugInfo!.form,
      prescription: i.drugInfo!.prescription,
      qty: add('0', ...i.balances.map((x) => x.qty.toFixed())),
    }));
  }
}
