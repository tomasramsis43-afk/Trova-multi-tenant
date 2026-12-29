import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { loginName } from '../auth/staff.js';
import { allergyHit } from './allergy.js';
import { audit, companyDateOf, isDuplicate, type Ctx } from './common.js';
import { addDays, DAY_MS, dueTimes, HOUR, LATE_MS, localParts, zonedToUtc } from './doses.js';
import { ageYears, newsOf, OVERDUE_MS, unrecorded, zoneOf } from './watch.js';

export interface VitalsInput {
  takenAt?: string;
  bpSystolic?: number | null;
  bpDiastolic?: number | null;
  pulse?: number | null;
  temperature?: number | null;
  oxygen?: number | null;
  respiration?: number | null;
  pain?: number | null;
  consciousness?: 'alert' | 'voice' | 'pain' | 'unresponsive' | null;
  onOxygen?: boolean;
  glucose?: number | null;
  note?: string | null;
}

export interface MedOrderInput {
  itemId?: string;
  drug: string;
  dose: string;
  route: Prisma.ClinicMedOrderCreateInput['route'];
  kind: 'once' | 'interval' | 'times' | 'prn';
  everyHours?: number;
  times?: number[];
  startAt?: string;
  endAt?: string;
  maxPerDay?: number;
  instructions?: string;
  reason?: string;
  allergyAck?: boolean;
}

export interface DoseInput {
  /** Absent for a dose given when needed. */
  dueAt?: string;
  status: 'given' | 'held' | 'refused' | 'missed';
  at?: string;
  dose?: string;
  note?: string;
  /** Past the gap or the daily limit of a `prn` order, with a note saying why. */
  override?: boolean;
}

/** How far back a time may be written down, and how far ahead a course may begin. */
const BACKDATE_MS = DAY_MS;
const AHEAD_MS = 30 * DAY_MS;
/** A clock a little ahead of the server's is not "in the future". */
const SKEW_MS = 2 * 60_000;

const iso = (d: Date | null) => d?.toISOString() ?? null;

/** The moment something was done: now, or an earlier one of the last day. */
function happened(at: string | undefined): Date {
  const now = Date.now();
  const t = at ? Date.parse(at) : now;
  if (t > now + SKEW_MS) throw new BadRequestException({ code: 'TIME_IN_FUTURE' });
  if (t < now - BACKDATE_MS) throw new BadRequestException({ code: 'TIME_TOO_OLD' });
  return new Date(t);
}

export async function names(tx: TenantTx, ids: (string | null)[]) {
  const users = await tx.user.findMany({
    where: { id: { in: [...new Set(ids.filter((id): id is string => id !== null))] } },
    select: { id: true, email: true },
  });
  const map = new Map(users.map((u) => [u.id, loginName(u.email).split('@')[0]!]));
  return (id: string | null) => (id ? (map.get(id) ?? '') : null);
}

const doseView = (d: Prisma.ClinicMedDoseGetPayload<object>, name: (id: string) => unknown) => ({
  id: d.id,
  dueAt: iso(d.dueAt),
  status: d.status,
  at: d.at.toISOString(),
  by: name(d.by),
  dose: d.dose,
  note: d.note,
  voided: d.voidedAt
    ? { at: d.voidedAt.toISOString(), by: name(d.voidedBy!), reason: d.voidReason }
    : null,
});

const itemName = { item: { select: { nameAr: true } } } as const;

const orderView = (
  o: Prisma.ClinicMedOrderGetPayload<{ include: typeof itemName }>,
  name: (id: string | null) => string | null,
) => ({
  id: o.id,
  itemId: o.itemId,
  /** The stock item's own name, to find it again when dispensing. */
  itemName: o.item?.nameAr ?? null,
  drug: o.drug,
  dose: o.dose,
  route: o.route,
  kind: o.kind,
  everyHours: o.everyHours,
  times: o.times,
  startAt: o.startAt.toISOString(),
  endAt: iso(o.endAt),
  maxPerDay: o.maxPerDay,
  instructions: o.instructions,
  reason: o.reason,
  createdAt: o.createdAt.toISOString(),
  by: name(o.createdBy),
  stoppedAt: iso(o.stoppedAt),
  stoppedBy: name(o.stoppedBy),
  stopReason: o.stopReason,
});

/**
 * Vital signs, medication orders and their administration record. All of it is medical: reading
 * needs the records permission, ordering the doctor's, recording the nurse's or the doctor's.
 */
@Injectable()
export class StayService {
  private async admission(tx: TenantTx, id: string) {
    const a = await tx.clinicAdmission.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        patient: { select: { birthDate: true, allergies: true } },
      },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    return a;
  }

  /** The stay, locked, while the patient is still in: a discharge in progress is waited for. */
  private async open(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await this.admission(tx, id);
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    return a;
  }

  // ---------- Vital signs ----------

  /** Latest first: the last fifty, or those of the days asked for. */
  async vitals(tx: TenantTx, ctx: Ctx, id: string, q: { from?: string; to?: string }) {
    const a = await this.admission(tx, id);
    const zone = await zoneOf(tx, ctx.tenantId);
    const rows = await tx.clinicVital.findMany({
      where: {
        admissionId: id,
        takenAt: {
          ...(q.from ? { gte: zonedToUtc(q.from, 0, zone) } : {}),
          ...(q.to ? { lt: zonedToUtc(addDays(q.to, 1), 0, zone) } : {}),
        },
      },
      orderBy: [{ takenAt: 'desc' }, { id: 'desc' }],
      take: q.from || q.to ? 500 : 50,
    });
    await audit(tx, ctx, 'vitals.view', 'clinic_admission', id);
    const name = await names(
      tx,
      rows.flatMap((v) => [v.takenBy, v.voidedBy]),
    );
    const born = a.patient.birthDate;
    return Promise.all(
      rows.map(async (v) => ({
        id: v.id,
        takenAt: v.takenAt.toISOString(),
        by: name(v.takenBy),
        bpSystolic: v.bpSystolic,
        bpDiastolic: v.bpDiastolic,
        pulse: v.pulse,
        temperature: v.temperature?.toNumber() ?? null,
        oxygen: v.oxygen,
        respiration: v.respiration,
        pain: v.pain,
        consciousness: v.consciousness,
        onOxygen: v.onOxygen,
        glucose: v.glucose?.toNumber() ?? null,
        note: v.note,
        voided: v.voidedAt
          ? { at: v.voidedAt.toISOString(), by: name(v.voidedBy), reason: v.voidReason }
          : null,
        news2: newsOf(v, ageYears(born, await companyDateOf(tx, ctx.tenantId, v.takenAt))),
      })),
    );
  }

  async recordVitals(tx: TenantTx, ctx: Ctx, id: string, input: VitalsInput) {
    await this.open(tx, id);
    const { takenAt, ...values } = input;
    const row = await tx.clinicVital.create({
      data: {
        ...values,
        tenantId: ctx.tenantId,
        admissionId: id,
        takenAt: happened(takenAt),
        takenBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'vitals.record', 'clinic_vital', row.id, { admissionId: id });
    return row;
  }

  /** A row written by mistake stays on the file, struck through. */
  async voidVitals(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_vitals WHERE id = ${id}::uuid FOR UPDATE`;
    const v = await tx.clinicVital.findUnique({ where: { id }, select: { voidedAt: true } });
    if (!v) throw new NotFoundException({ code: 'VITALS_NOT_FOUND' });
    if (v.voidedAt) throw new ConflictException({ code: 'ALREADY_VOIDED' });
    await tx.clinicVital.update({
      where: { id },
      data: { voidedAt: new Date(), voidedBy: ctx.userId, voidReason: reason },
    });
    await audit(tx, ctx, 'vitals.void', 'clinic_vital', id);
  }

  // ---------- Medication orders ----------

  async medOrders(tx: TenantTx, ctx: Ctx, id: string) {
    await this.admission(tx, id);
    const zone = await zoneOf(tx, ctx.tenantId);
    const now = Date.now();
    const rows = await tx.clinicMedOrder.findMany({
      where: { admissionId: id },
      include: {
        ...itemName,
        doses: {
          where: { voidedAt: null, dueAt: { gte: new Date(now - LATE_MS) } },
          select: { dueAt: true },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    await audit(tx, ctx, 'med_order.view', 'clinic_admission', id);
    const name = await names(
      tx,
      rows.flatMap((o) => [o.createdBy, o.stoppedBy]),
    );
    return rows.map((o) => {
      const done = new Set(o.doses.map((d) => d.dueAt!.getTime()));
      const next = dueTimes(o, new Date(now - LATE_MS), new Date(now + 7 * DAY_MS), zone).find(
        (t) => !done.has(t.getTime()),
      );
      return {
        ...orderView(o, name),
        next: o.stoppedAt ? null : iso(next ?? null),
        /** On the company's own clock, as the administration record shows it. */
        nextLocal: o.stoppedAt || !next ? null : localParts(next, zone),
        ended: o.endAt !== null && o.endAt.getTime() < now,
      };
    });
  }

  async addMedOrder(tx: TenantTx, ctx: Ctx, admissionId: string, input: MedOrderInput) {
    const a = await this.open(tx, admissionId);
    const item = input.itemId
      ? await tx.item.findFirst({
          where: { id: input.itemId, isStocked: true, isActive: true },
          select: { nameAr: true, drugInfo: { select: { ingredient: true } } },
        })
      : null;
    if (input.itemId && !item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    const allergies = a.patient.allergies;
    if (
      !input.allergyAck &&
      allergyHit(allergies, input.drug, item?.nameAr, item?.drugInfo?.ingredient)
    ) {
      throw new ConflictException({ code: 'ALLERGY_WARNING', match: true, allergies });
    }
    const now = Date.now();
    const startAt = input.startAt ? new Date(input.startAt) : new Date(now);
    if (startAt.getTime() < now - BACKDATE_MS || startAt.getTime() > now + AHEAD_MS) {
      throw new BadRequestException({ code: 'MED_START_INVALID' });
    }
    const endAt = input.endAt ? new Date(input.endAt) : null;
    if (endAt && (endAt <= startAt || endAt.getTime() <= now)) {
      throw new BadRequestException({ code: 'MED_END_INVALID' });
    }
    const timed = input.kind === 'interval' || input.kind === 'prn';
    const row = await tx.clinicMedOrder.create({
      data: {
        tenantId: ctx.tenantId,
        admissionId,
        itemId: input.itemId ?? null,
        drug: input.drug,
        dose: input.dose,
        route: input.route,
        kind: input.kind,
        everyHours: timed ? (input.everyHours ?? null) : null,
        times: input.kind === 'times' ? [...new Set(input.times)].sort((x, y) => x - y) : [],
        startAt,
        endAt,
        maxPerDay: input.kind === 'prn' ? (input.maxPerDay ?? null) : null,
        instructions: input.instructions ?? null,
        reason: input.reason ?? null,
        // Kept only when there was something to accept.
        allergyAck: Boolean(input.allergyAck && allergies),
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'med_order.create', 'clinic_med_order', row.id, { admissionId });
    return row;
  }

  /** The order, locked, with the stay it is in. */
  private async lockOrder(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_med_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.clinicMedOrder.findUnique({
      where: { id },
      include: { admission: { select: { status: true } } },
    });
    if (!o) throw new NotFoundException({ code: 'MED_ORDER_NOT_FOUND' });
    return o;
  }

  /** The stay before the order, as a discharge locks them: never the two in opposite turns. */
  private async openOrder(tx: TenantTx, id: string) {
    const found = await tx.clinicMedOrder.findUnique({
      where: { id },
      select: { admissionId: true },
    });
    if (!found) throw new NotFoundException({ code: 'MED_ORDER_NOT_FOUND' });
    await this.open(tx, found.admissionId);
    const o = await this.lockOrder(tx, id);
    if (o.stoppedAt) throw new ConflictException({ code: 'MED_ORDER_STOPPED' });
    return o;
  }

  async stop(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    await this.openOrder(tx, id);
    await tx.clinicMedOrder.update({
      where: { id },
      data: { stoppedAt: new Date(), stoppedBy: ctx.userId, stopReason: reason },
    });
    await audit(tx, ctx, 'med_order.stop', 'clinic_med_order', id);
  }

  /** A change to an order: the old one stops and the new one starts, together or not at all. */
  async replace(tx: TenantTx, ctx: Ctx, id: string, input: MedOrderInput & { stopReason: string }) {
    const o = await this.openOrder(tx, id);
    const { stopReason, ...next } = input;
    await this.stop(tx, ctx, id, stopReason);
    return this.addMedOrder(tx, ctx, o.admissionId, next);
  }

  // ---------- Administration ----------

  async recordDose(tx: TenantTx, ctx: Ctx, orderId: string, input: DoseInput) {
    const o = await this.lockOrder(tx, orderId);
    if (o.admission.status === 'cancelled') {
      throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    }
    const at = happened(input.at);
    const dueAt = input.dueAt ? new Date(input.dueAt) : null;
    const zone = await zoneOf(tx, ctx.tenantId);
    if (input.status !== 'given' && !input.note) {
      throw new BadRequestException({ code: 'DOSE_NOTE_REQUIRED' });
    }
    if (o.kind === 'prn') {
      if (dueAt || input.status === 'missed') {
        throw new BadRequestException({ code: 'DOSE_NOT_DUE' });
      }
      // After a stop or a discharge only what had happened before it is written down.
      if (o.stoppedAt && at >= o.stoppedAt) {
        throw new ConflictException({ code: 'MED_ORDER_STOPPED' });
      }
      if (at.getTime() < o.startAt.getTime() - SKEW_MS || (o.endAt && at > o.endAt)) {
        throw new ConflictException({ code: 'MED_ORDER_NOT_RUNNING' });
      }
      if (input.status === 'given' && !(input.override && input.note)) {
        await this.prnLimits(tx, o, at, zone);
      }
    } else {
      if (!dueAt) throw new BadRequestException({ code: 'DOSE_NOT_DUE' });
      if (o.stoppedAt && dueAt >= o.stoppedAt) {
        throw new ConflictException({ code: 'MED_ORDER_STOPPED' });
      }
      if (!dueTimes(o, dueAt, new Date(dueAt.getTime() + 1), zone).length) {
        throw new BadRequestException({ code: 'DOSE_NOT_DUE' });
      }
      if (input.status === 'missed' && dueAt.getTime() > Date.now()) {
        throw new BadRequestException({ code: 'DOSE_NOT_DUE' });
      }
      if (at.getTime() < dueAt.getTime() - LATE_MS && !input.note) {
        throw new BadRequestException({ code: 'DOSE_EARLY_NOTE' });
      }
    }
    try {
      const row = await tx.clinicMedDose.create({
        data: {
          tenantId: ctx.tenantId,
          orderId,
          dueAt,
          status: input.status,
          at,
          by: ctx.userId,
          dose: input.dose ?? null,
          note: input.note ?? null,
        },
        select: { id: true },
      });
      await audit(tx, ctx, 'dose.record', 'clinic_med_dose', row.id, {
        orderId,
        override: input.override,
      });
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'DOSE_ALREADY_RECORDED' });
      throw err;
    }
  }

  /** The least gap between two doses, and the most in one day of the company's calendar. */
  private async prnLimits(
    tx: TenantTx,
    o: { id: string; everyHours: number | null; maxPerDay: number | null },
    at: Date,
    zone: string,
  ) {
    const given = await tx.clinicMedDose.findMany({
      where: {
        orderId: o.id,
        status: 'given',
        voidedAt: null,
        at: { gt: new Date(at.getTime() - 4 * DAY_MS), lt: new Date(at.getTime() + 4 * DAY_MS) },
      },
      select: { at: true },
    });
    const gap = (o.everyHours ?? 0) * HOUR;
    if (given.some((d) => Math.abs(at.getTime() - d.at.getTime()) < gap)) {
      throw new ConflictException({ code: 'PRN_TOO_SOON' });
    }
    const day = localParts(at, zone).date;
    if (
      o.maxPerDay &&
      given.filter((d) => localParts(d.at, zone).date === day).length >= o.maxPerDay
    ) {
      throw new ConflictException({ code: 'PRN_DAILY_MAX' });
    }
  }

  async voidDose(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const found = await tx.clinicMedDose.findUnique({ where: { id }, select: { orderId: true } });
    if (!found) throw new NotFoundException({ code: 'DOSE_NOT_FOUND' });
    await this.lockOrder(tx, found.orderId);
    const d = await tx.clinicMedDose.findUniqueOrThrow({ where: { id } });
    if (d.voidedAt) throw new ConflictException({ code: 'ALREADY_VOIDED' });
    await tx.clinicMedDose.update({
      where: { id },
      data: { voidedAt: new Date(), voidedBy: ctx.userId, voidReason: reason },
    });
    await audit(tx, ctx, 'dose.void', 'clinic_med_dose', id);
  }

  /** One day of the administration record, on the company's calendar. */
  async mar(tx: TenantTx, ctx: Ctx, id: string, date: string) {
    await this.admission(tx, id);
    const zone = await zoneOf(tx, ctx.tenantId);
    const from = zonedToUtc(date, 0, zone);
    const to = zonedToUtc(addDays(date, 1), 0, zone);
    const rows = await tx.clinicMedOrder.findMany({
      where: { admissionId: id },
      include: {
        ...itemName,
        doses: {
          where: {
            OR: [{ dueAt: { gte: from, lt: to } }, { dueAt: null, at: { gte: from, lt: to } }],
          },
          orderBy: [{ at: 'asc' }, { createdAt: 'asc' }],
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    await audit(tx, ctx, 'mar.view', 'clinic_admission', id);
    const name = await names(
      tx,
      rows.flatMap((o) => [
        o.createdBy,
        o.stoppedBy,
        ...o.doses.flatMap((d) => [d.by, d.voidedBy]),
      ]),
    );
    const now = Date.now();
    const today = localParts(new Date(now), zone).date;
    const orders = rows.flatMap((o) => {
      // A recorded dose shows even if its order was stopped before the time came.
      const due = new Set([
        ...dueTimes(o, from, to, zone).map((t) => t.getTime()),
        ...o.doses.flatMap((d) => (d.dueAt ? [d.dueAt.getTime()] : [])),
      ]);
      const slots = [...due]
        .sort((x, y) => x - y)
        .map((t) => {
          const own = o.doses.filter((d) => d.dueAt?.getTime() === t);
          const standing = own.find((d) => !d.voidedAt);
          return {
            dueAt: new Date(t).toISOString(),
            minute: localParts(new Date(t), zone).minute,
            dose: standing ? doseView(standing, name) : null,
            voided: own.filter((d) => d.voidedAt).map((d) => doseView(d, name)),
            late: !standing && t + LATE_MS < now,
          };
        });
      const prn = o.doses
        .filter((d) => !d.dueAt)
        .map((d) => ({ ...doseView(d, name), minute: localParts(d.at, zone).minute }));
      const running =
        o.kind === 'prn' && !o.stoppedAt && o.startAt < to && (!o.endAt || o.endAt >= from);
      if (!slots.length && !prn.length && !(running && date === today)) return [];
      return [{ ...orderView(o, name), slots, prn, running: running && date === today }];
    });
    return { date, today, orders };
  }

  /** The doses of every admitted patient that are late or due soon. */
  async dueDoses(tx: TenantTx, ctx: Ctx, hours: number) {
    const stays = await tx.clinicAdmission.findMany({
      where: { status: 'admitted' },
      select: {
        id: true,
        patient: { select: { name: true, fileNo: true, allergies: true } },
        bed: { select: { ward: true, name: true } },
      },
    });
    const byId = new Map(stays.map((s) => [s.id, s]));
    const now = Date.now();
    const list = await unrecorded(
      tx,
      ctx.tenantId,
      stays.map((s) => s.id),
      new Date(now - OVERDUE_MS),
      new Date(now + hours * HOUR),
    );
    return list
      .sort((x, y) => x.dueAt.getTime() - y.dueAt.getTime())
      .map(({ order, dueAt, timeZone }) => {
        const s = byId.get(order.admissionId)!;
        return {
          admissionId: s.id,
          ward: s.bed.ward,
          bed: s.bed.name,
          patient: s.patient.name,
          fileNo: s.patient.fileNo,
          allergies: s.patient.allergies,
          orderId: order.id,
          drug: order.drug,
          dose: order.dose,
          route: order.route,
          dueAt: dueAt.toISOString(),
          date: localParts(dueAt, timeZone).date,
          minute: localParts(dueAt, timeZone).minute,
          late: dueAt.getTime() + LATE_MS < now,
        };
      });
  }

  /** What a discharge leaves behind: tests with no result yet, and orders that will stop. */
  async dischargeCheck(tx: TenantTx, id: string, records: boolean) {
    await this.admission(tx, id);
    const stay = await tx.clinicAdmission.findUniqueOrThrow({
      where: { id },
      select: { summary: true },
    });
    const pending = await tx.clinicOrder.findMany({
      where: { admissionId: id, status: 'requested' },
      select: { id: true, name: true },
      orderBy: { createdAt: 'asc' },
    });
    const medOrders = await tx.clinicMedOrder.count({
      where: {
        admissionId: id,
        stoppedAt: null,
        OR: [{ endAt: null }, { endAt: { gt: new Date() } }],
      },
    });
    // The desk hears how many; which test says why someone came.
    return {
      pendingTests: pending.length,
      tests: records ? pending : [],
      medOrders,
      hasSummary: records && stay.summary !== null,
    };
  }
}

/** A discharge or a cancelled admission ends every order still running. */
export async function stopAll(
  tx: TenantTx,
  ctx: Ctx,
  admissionId: string,
  reason: string,
): Promise<void> {
  const { count } = await tx.clinicMedOrder.updateMany({
    where: { admissionId, stoppedAt: null },
    data: { stoppedAt: new Date(), stoppedBy: ctx.userId, stopReason: reason },
  });
  if (count) await audit(tx, ctx, 'med_order.stop_all', 'clinic_admission', admissionId);
}
