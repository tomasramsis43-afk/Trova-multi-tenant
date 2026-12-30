import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import {
  compatible,
  DONATION_GAP_DAYS,
  EMERGENCY_HOURS,
  emergencyUnit,
  EXPIRING_DAYS,
  RESERVE_HOURS,
  RESTOCK_MINUTES,
  screening,
  SCREENS,
  SHELF_DAYS,
  START_WITHIN_MINUTES,
  type Abo,
  type Component,
  type Screening,
} from './blood-rules.js';
import {
  audit,
  companyDay,
  companyNow,
  expectBranch,
  isDuplicate,
  type Ctx,
  expectNotMerged,
} from './common.js';
import { addDays } from './doses.js';
import { LabService } from './lab.service.js';
import { QualityService } from './quality.service.js';
import { names } from './stay.service.js';

export interface UnitInput {
  unitNo: string;
  component: Component;
  abo: Abo;
  rhPositive: boolean;
  volumeMl: number;
  collectedOn: string;
  expiresOn: string;
  sourceName?: string;
  donationId?: string;
  place: string;
}

export interface RequestInput {
  branchId: string;
  patientId: string;
  admissionId?: string;
  emergencyId?: string;
  operationId?: string;
  component: Component;
  units: number;
  urgency: 'routine' | 'urgent' | 'emergency';
  reason: string;
  emergencyReason?: string;
}

export interface Vitals {
  temperature: string;
  pulse: number;
  bp: string;
}

type Unit = Prisma.ClinicBloodUnitGetPayload<object>;
type Request = Prisma.ClinicBloodRequestGetPayload<object>;
type Allocation = Prisma.ClinicBloodAllocationGetPayload<object>;

export const requestNo = (n: number) => `BR-${String(n).padStart(5, '0')}`;
export const donorNo = (n: number) => `DN-${String(n).padStart(5, '0')}`;

const MINUTE_MS = 60_000;

/** Reserved for a request and not yet out, or out and not back. */
const holding = (a: Allocation, now: Date) =>
  !a.releasedAt &&
  !a.returnedAt &&
  (a.issuedAt !== null || (a.reservedUntil !== null && a.reservedUntil > now));

const POSITIVE: Prisma.ClinicBloodUnitWhereInput = { OR: SCREENS.map((k) => ({ [k]: true })) };

/** The doctor's release still covers an issue. */
const released = (r: Request, now: Date) =>
  r.emergencyReason !== null &&
  r.emergencyAt !== null &&
  now.getTime() - r.emergencyAt.getTime() < EMERGENCY_HOURS * 60 * MINUTE_MS;

/** `barred`: donations of donors with a positive result in any of their units. */
const unitView = (u: Unit, today: string, barred: ReadonlySet<string>) => ({
  id: u.id,
  unitNo: u.unitNo,
  component: u.component,
  abo: u.abo,
  rhPositive: u.rhPositive,
  volumeMl: u.volumeMl,
  collectedOn: fmt(u.collectedOn),
  expiresOn: fmt(u.expiresOn),
  expired: fmt(u.expiresOn) < today,
  place: u.place,
  status: u.status,
  screening: screening(u),
  /** Never to be used: its own result, or another unit of its donor. */
  barred: isBarred(u, barred),
});

const isBarred = (u: Unit, barred: ReadonlySet<string>) =>
  screening(u) === 'positive' || (u.donationId !== null && barred.has(u.donationId));

/**
 * The blood bank: units, donors, the patient's verified group, requests, crossmatch, issue and
 * the transfusion itself. Every step that could harm a patient is refused, not warned about.
 */
@Injectable()
export class BloodService {
  constructor(
    private readonly quality: QualityService,
    private readonly lab: LabService,
  ) {}

  /** One numbering or one donor at a time within the company. */
  private async serial(tx: TenantTx, ctx: Ctx, what: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${what}:${ctx.tenantId}`}, 0))`;
  }

  private async unit(tx: TenantTx, id: string): Promise<Unit> {
    await tx.$executeRaw`SELECT 1 FROM clinic_blood_units WHERE id = ${id}::uuid FOR UPDATE`;
    const u = await tx.clinicBloodUnit.findUnique({ where: { id } });
    if (!u) throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    return u;
  }

  private async request(tx: TenantTx, id: string): Promise<Request> {
    await tx.$executeRaw`SELECT 1 FROM clinic_blood_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.clinicBloodRequest.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'BLOOD_REQUEST_NOT_FOUND' });
    return r;
  }

  /** The allocation with its request and unit locked, in that order. */
  private async allocation(tx: TenantTx, id: string) {
    const found = await tx.clinicBloodAllocation.findUnique({
      where: { id },
      select: { requestId: true, unitId: true },
    });
    if (!found) throw new NotFoundException({ code: 'ALLOCATION_NOT_FOUND' });
    const r = await this.request(tx, found.requestId);
    const u = await this.unit(tx, found.unitId);
    const a = await tx.clinicBloodAllocation.findUniqueOrThrow({ where: { id } });
    return { a, r, u };
  }

  private groupOf(tx: TenantTx, patientId: string) {
    return tx.clinicBloodGroup.findFirst({
      where: { patientId },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
    });
  }

  /** Every donation of any donor who has a positive result anywhere. */
  private async barredDonations(tx: TenantTx): Promise<Set<string>> {
    const rows = await tx.clinicBloodDonation.findMany({
      where: { donor: { donations: { some: { units: { some: POSITIVE } } } } },
      select: { id: true },
    });
    return new Set(rows.map((d) => d.id));
  }

  /** Holds the donor still, so that a positive being recorded is waited for. */
  private async lockDonor(tx: TenantTx, ctx: Ctx, donationId: string): Promise<string | null> {
    const d = await tx.clinicBloodDonation.findUnique({
      where: { id: donationId },
      select: { donorId: true },
    });
    if (d) await this.serial(tx, ctx, `clinic_blood_donor:${d.donorId}`);
    return d?.donorId ?? null;
  }

  /** Screened negative (and every unit of its donor), in date, and not thrown away. */
  private async expectUsable(tx: TenantTx, ctx: Ctx, u: Unit, today: string): Promise<void> {
    if (u.donationId) await this.lockDonor(tx, ctx, u.donationId);
    if (screening(u) !== 'negative') {
      throw new ConflictException({
        code: screening(u) === 'pending' ? 'UNIT_NOT_SCREENED' : 'UNIT_POSITIVE',
      });
    }
    if (fmt(u.expiresOn) < today) throw new ConflictException({ code: 'UNIT_EXPIRED' });
    if (isBarred(u, await this.barredDonations(tx))) {
      throw new ConflictException({ code: 'UNIT_POSITIVE' });
    }
  }

  /** Who already has a unit of this one's donor (or this unit), out and not returned. */
  private async recipients(tx: TenantTx, u: Unit) {
    const donorId = u.donationId
      ? (await tx.clinicBloodDonation.findUnique({ where: { id: u.donationId } }))?.donorId
      : undefined;
    const rows = await tx.clinicBloodAllocation.findMany({
      where: {
        unit: donorId ? { donation: { donorId } } : { id: u.id },
        issuedAt: { not: null },
        returnedAt: null,
      },
      include: { unit: true, request: { include: { patient: true } } },
      orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((a) => ({
      unitNo: a.unit.unitNo,
      requestId: a.requestId,
      request: requestNo(a.request.number),
      patient: a.request.patient.name,
      fileNo: a.request.patient.fileNo,
      state: a.endedAt
        ? ('transfused' as const)
        : a.startedAt
          ? ('running' as const)
          : ('issued' as const),
    }));
  }

  private async expectNeverIncompatible(tx: TenantTx, unitId: string, patientId: string) {
    const bad = await tx.clinicBloodAllocation.count({
      where: { unitId, compatible: false, request: { patientId } },
    });
    if (bad) throw new ConflictException({ code: 'CROSSMATCH_INCOMPATIBLE' });
  }

  private async release(tx: TenantTx, where: Prisma.ClinicBloodAllocationWhereInput) {
    await tx.clinicBloodAllocation.updateMany({
      where: { ...where, issuedAt: null, releasedAt: null },
      data: { releasedAt: new Date() },
    });
  }

  // ---------- Stock and units ----------

  async stock(tx: TenantTx, ctx: Ctx) {
    const today = await companyDay(tx, ctx.tenantId);
    const now = new Date();
    const units = await tx.clinicBloodUnit.findMany({
      where: { status: 'stock' },
      include: { allocations: true },
    });
    const soon = addDays(today, EXPIRING_DAYS);
    const barred = await this.barredDonations(tx);
    const rows = new Map<
      string,
      {
        component: Component;
        abo: Abo;
        rhPositive: boolean;
        available: number;
        reserved: number;
        expiring: number;
      }
    >();
    const waiting = { unscreened: 0, discard: 0 };
    for (const u of units) {
      const state = screening(u);
      if (isBarred(u, barred) || fmt(u.expiresOn) < today) {
        waiting.discard += 1;
        continue;
      }
      if (state === 'pending') {
        waiting.unscreened += 1;
        continue;
      }
      const key = `${u.component}:${u.abo}:${u.rhPositive}`;
      const row = rows.get(key) ?? {
        component: u.component,
        abo: u.abo,
        rhPositive: u.rhPositive,
        available: 0,
        reserved: 0,
        expiring: 0,
      };
      if (u.allocations.some((a) => holding(a, now))) row.reserved += 1;
      else row.available += 1;
      if (fmt(u.expiresOn) <= soon) row.expiring += 1;
      rows.set(key, row);
    }
    return { rows: [...rows.values()], ...waiting };
  }

  async units(tx: TenantTx, ctx: Ctx, q: { status?: Unit['status']; q?: string }) {
    const today = await companyDay(tx, ctx.tenantId);
    const rows = await tx.clinicBloodUnit.findMany({
      where: {
        status: q.status,
        ...(q.q ? { unitNo: { contains: q.q, mode: 'insensitive' as const } } : {}),
      },
      orderBy: [{ expiresOn: q.status === 'stock' ? 'asc' : 'desc' }, { unitNo: 'asc' }],
      take: 300,
    });
    const barred = await this.barredDonations(tx);
    return rows.map((u) => unitView(u, today, barred));
  }

  async getUnit(tx: TenantTx, ctx: Ctx, id: string) {
    const u = await tx.clinicBloodUnit.findUnique({
      where: { id },
      include: {
        donation: { include: { donor: true } },
        allocations: {
          include: { request: { include: { patient: true } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!u) throw new NotFoundException({ code: 'UNIT_NOT_FOUND' });
    const name = await names(tx, [u.screenedBy, u.discardedBy, u.createdBy]);
    await audit(tx, ctx, 'blood.unit_view', 'clinic_blood_unit', id);
    const view = unitView(u, await companyDay(tx, ctx.tenantId), await this.barredDonations(tx));
    return {
      ...view,
      recipients: view.barred ? await this.recipients(tx, u) : [],
      sourceName: u.sourceName,
      donor: u.donation && {
        id: u.donation.donor.id,
        number: donorNo(u.donation.donor.donorNo),
        name: u.donation.donor.name,
      },
      results: {
        hivPositive: u.hivPositive,
        hbvPositive: u.hbvPositive,
        hcvPositive: u.hcvPositive,
        syphilisPositive: u.syphilisPositive,
        malariaPositive: u.malariaPositive,
      },
      screenedBy: name(u.screenedBy),
      screenedAt: u.screenedAt?.toISOString() ?? null,
      discardReason: u.discardReason,
      discardedBy: name(u.discardedBy),
      discardedAt: u.discardedAt?.toISOString() ?? null,
      createdBy: name(u.createdBy),
      history: u.allocations.map((a) => ({
        requestId: a.requestId,
        request: requestNo(a.request.number),
        patient: a.request.patient.name,
        fileNo: a.request.patient.fileNo,
        compatible: a.compatible,
        issuedAt: a.issuedAt?.toISOString() ?? null,
        returnedAt: a.returnedAt?.toISOString() ?? null,
        startedAt: a.startedAt?.toISOString() ?? null,
        reaction: a.reaction !== null,
      })),
    };
  }

  async addUnit(tx: TenantTx, ctx: Ctx, input: UnitInput) {
    const today = await companyDay(tx, ctx.tenantId);
    if (input.collectedOn > today) throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    if (
      input.expiresOn < input.collectedOn ||
      input.expiresOn > addDays(input.collectedOn, SHELF_DAYS[input.component])
    ) {
      throw new BadRequestException({ code: 'UNIT_EXPIRY', days: SHELF_DAYS[input.component] });
    }
    if (Boolean(input.donationId) === Boolean(input.sourceName)) {
      throw new BadRequestException({ code: 'UNIT_SOURCE' });
    }
    if (input.donationId) {
      await this.lockDonor(tx, ctx, input.donationId);
      if ((await this.barredDonations(tx)).has(input.donationId)) {
        throw new ConflictException({ code: 'DONOR_DEFERRED' });
      }
      const d = await tx.clinicBloodDonation.findUnique({
        where: { id: input.donationId },
        include: { units: true },
      });
      if (!d?.accepted) throw new BadRequestException({ code: 'DONATION_NOT_FOUND' });
      if (fmt(d.date) !== input.collectedOn) {
        throw new BadRequestException({ code: 'DONATION_DATE' });
      }
      await this.expectDonorGroup(tx, d.donorId, input);
    }
    let row;
    try {
      row = await tx.clinicBloodUnit.create({
        data: {
          ...input,
          collectedOn: toDate(input.collectedOn),
          expiresOn: toDate(input.expiresOn),
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'UNIT_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'blood.unit_add', 'clinic_blood_unit', row.id);
    return row;
  }

  /** A donor's units cannot be of two groups: one of them is wrong. */
  private async expectDonorGroup(
    tx: TenantTx,
    donorId: string,
    g: { abo: Abo; rhPositive: boolean },
  ) {
    const other = await tx.clinicBloodUnit.count({
      where: {
        donation: { donorId },
        status: { not: 'discarded' },
        NOT: { abo: g.abo, rhPositive: g.rhPositive },
      },
    });
    if (other) throw new ConflictException({ code: 'DONOR_GROUP_MISMATCH' });
  }

  /**
   * The five screening results. A negative set is written once; a positive found later is
   * added at any time and is never taken back.
   */
  async screen(tx: TenantTx, ctx: Ctx, id: string, results: Screening) {
    const u = await this.unit(tx, id);
    const donorId = u.donationId ? await this.lockDonor(tx, ctx, u.donationId) : null;
    const next = screening(results);
    if (next === 'pending') throw new BadRequestException({ code: 'SCREENING_INCOMPLETE' });
    const was = screening(u);
    if (was === 'positive' || (was === 'negative' && next === 'negative')) {
      throw new ConflictException({ code: 'SCREENING_RECORDED' });
    }
    if (next === 'negative' && u.status !== 'stock') {
      throw new ConflictException({ code: 'UNIT_NOT_IN_STOCK' });
    }
    await tx.clinicBloodUnit.update({
      where: { id },
      data: { ...results, screenedBy: ctx.userId, screenedAt: new Date() },
    });
    if (next === 'positive') {
      await this.release(tx, { unit: donorId ? { donation: { donorId } } : { id } });
    }
    await audit(tx, ctx, 'blood.screening', 'clinic_blood_unit', id);
    return next === 'positive' ? this.recipients(tx, u) : [];
  }

  async discard(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const u = await this.unit(tx, id);
    if (u.status !== 'stock') throw new ConflictException({ code: 'UNIT_NOT_IN_STOCK' });
    await this.release(tx, { unitId: id });
    await tx.clinicBloodUnit.update({
      where: { id },
      data: {
        status: 'discarded',
        discardReason: reason,
        discardedBy: ctx.userId,
        discardedAt: new Date(),
      },
    });
    await audit(tx, ctx, 'blood.discard', 'clinic_blood_unit', id);
  }

  // ---------- Donors ----------

  async donors(tx: TenantTx, q: string | undefined) {
    const rows = await tx.clinicBloodDonor.findMany({
      where: q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q } },
              { nationalId: { contains: q } },
            ],
          }
        : {},
      include: { donations: { where: { accepted: true }, orderBy: { date: 'desc' }, take: 1 } },
      orderBy: { donorNo: 'desc' },
      take: 200,
    });
    return rows.map((d) => ({
      id: d.id,
      number: donorNo(d.donorNo),
      name: d.name,
      phone: d.phone,
      lastDonation: d.donations[0] ? fmt(d.donations[0].date) : null,
    }));
  }

  async donor(tx: TenantTx, ctx: Ctx, id: string) {
    const d = await tx.clinicBloodDonor.findUnique({
      where: { id },
      include: {
        donations: {
          include: { units: { orderBy: { unitNo: 'asc' } } },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        },
      },
    });
    if (!d) throw new NotFoundException({ code: 'DONOR_NOT_FOUND' });
    const today = await companyDay(tx, ctx.tenantId);
    const barred = await this.barredDonations(tx);
    await audit(tx, ctx, 'blood.donor_view', 'clinic_blood_donor', id);
    return {
      id: d.id,
      number: donorNo(d.donorNo),
      name: d.name,
      phone: d.phone,
      nationalId: d.nationalId,
      birthDate: d.birthDate ? fmt(d.birthDate) : null,
      gender: d.gender,
      today,
      blocked: d.donations.some((x) => x.units.some((u) => screening(u) === 'positive')),
      donations: d.donations.map((x) => ({
        id: x.id,
        date: fmt(x.date),
        accepted: x.accepted,
        note: x.note,
        refused: Object.entries(x.answers as Record<string, boolean>)
          .filter(([, ok]) => !ok)
          .map(([k]) => k),
        units: x.units.map((u) => unitView(u, today, barred)),
      })),
    };
  }

  async addDonor(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      name: string;
      phone?: string;
      nationalId?: string;
      birthDate?: string;
      gender?: 'male' | 'female';
    },
  ) {
    await this.serial(tx, ctx, 'clinic_blood_donors');
    try {
      const row = await tx.clinicBloodDonor.create({
        data: {
          ...input,
          birthDate: input.birthDate ? toDate(input.birthDate) : null,
          donorNo: (await tx.clinicBloodDonor.count()) + 1,
          tenantId: ctx.tenantId,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      await audit(tx, ctx, 'blood.donor_add', 'clinic_blood_donor', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'DONOR_EXISTS' });
      throw err;
    }
  }

  /** Each visit to donate is kept with its answers, refused or not. */
  async donate(
    tx: TenantTx,
    ctx: Ctx,
    donorId: string,
    input: { answers: Record<string, boolean>; note?: string },
  ) {
    await this.serial(tx, ctx, `clinic_blood_donor:${donorId}`);
    if (!(await tx.clinicBloodDonor.count({ where: { id: donorId } }))) {
      throw new NotFoundException({ code: 'DONOR_NOT_FOUND' });
    }
    const accepted = Object.values(input.answers).every(Boolean);
    const today = await companyDay(tx, ctx.tenantId);
    if (accepted) {
      const units = await tx.clinicBloodUnit.findMany({ where: { donation: { donorId } } });
      if (units.some((u) => screening(u) === 'positive')) {
        throw new ConflictException({ code: 'DONOR_DEFERRED' });
      }
      const recent = await tx.clinicBloodDonation.count({
        where: {
          donorId,
          accepted: true,
          date: { gt: toDate(addDays(today, -DONATION_GAP_DAYS)) },
        },
      });
      if (recent) {
        throw new ConflictException({ code: 'DONATION_TOO_SOON', days: DONATION_GAP_DAYS });
      }
    }
    const row = await tx.clinicBloodDonation.create({
      data: {
        tenantId: ctx.tenantId,
        donorId,
        date: toDate(today),
        answers: input.answers,
        accepted,
        note: input.note ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'blood.donation', 'clinic_blood_donor', donorId, { accepted });
    return { id: row.id, accepted };
  }

  // ---------- The patient's group ----------

  /** The group, its history, the requests, and what a new request may be tied to. */
  async patient(tx: TenantTx, ctx: Ctx, id: string) {
    const p = await tx.clinicPatient.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        fileNo: true,
        admissions: {
          where: { status: 'admitted' },
          select: { id: true, branchId: true, operations: { where: { status: 'scheduled' } } },
        },
        emergencies: {
          where: { status: { in: ['waiting', 'treating'] } },
          select: { id: true, branchId: true, caseNo: true },
        },
        bloodGroups: { orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }] },
        bloodRequests: { orderBy: { number: 'desc' }, take: 50 },
      },
    });
    if (!p) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
    const name = await names(
      tx,
      p.bloodGroups.map((g) => g.verifiedBy),
    );
    const branches = await tx.branch.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { createdAt: 'asc' },
    });
    await expectNotMerged(tx, id);
    await audit(tx, ctx, 'blood.patient_view', 'clinic_patient', id);
    return {
      name: p.name,
      fileNo: p.fileNo,
      groups: p.bloodGroups.map((g) => ({
        abo: g.abo,
        rhPositive: g.rhPositive,
        note: g.note,
        by: name(g.verifiedBy),
        at: g.verifiedAt.toISOString(),
      })),
      requests: p.bloodRequests.map((r) => ({
        id: r.id,
        number: requestNo(r.number),
        component: r.component,
        units: r.units,
        urgency: r.urgency,
        cancelled: r.cancelledAt !== null,
        at: r.createdAt.toISOString(),
      })),
      branches,
      links: {
        admissions: p.admissions.map((a) => ({ id: a.id, branchId: a.branchId })),
        operations: p.admissions.flatMap((a) =>
          a.operations.map((o) => ({
            id: o.id,
            admissionId: a.id,
            branchId: a.branchId,
            date: fmt(o.date),
            name: o.name,
          })),
        ),
        emergencies: p.emergencies,
      },
    };
  }

  /** A group that differs from the last one needs a note, and frees what was reserved. */
  async verifyGroup(
    tx: TenantTx,
    ctx: Ctx,
    patientId: string,
    input: { abo: Abo; rhPositive: boolean; note?: string },
  ): Promise<void> {
    await this.lockGroup(tx, ctx, patientId);
    if (!(await tx.clinicPatient.count({ where: { id: patientId } }))) {
      throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
    }
    const last = await this.groupOf(tx, patientId);
    const changed =
      last !== null && (last.abo !== input.abo || last.rhPositive !== input.rhPositive);
    if (changed && !input.note) throw new ConflictException({ code: 'GROUP_CHANGED' });
    await tx.clinicBloodGroup.create({
      data: {
        tenantId: ctx.tenantId,
        patientId,
        abo: input.abo,
        rhPositive: input.rhPositive,
        note: input.note ?? null,
        verifiedBy: ctx.userId,
        verifiedAt: new Date(),
      },
      select: { id: true },
    });
    if (changed) await this.release(tx, { request: { patientId } });
    await audit(tx, ctx, 'blood.group', 'clinic_patient', patientId);
  }

  /** One change to, or decision on, a patient's group at a time. */
  private async lockGroup(tx: TenantTx, ctx: Ctx, patientId: string) {
    await this.serial(tx, ctx, `clinic_blood_group:${patientId}`);
    // A merge that ran meanwhile moved this file's groups and crossmatches: start again.
    await expectNotMerged(tx, patientId);
  }

  /** The test was made before the group last changed. */
  private async outdated(tx: TenantTx, patientId: string, testedAt: Date | null) {
    if (!testedAt) return false;
    const rows = await tx.clinicBloodGroup.findMany({
      where: { patientId },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
    });
    const head = rows[0];
    const before = rows.findIndex((g) => g.abo !== head!.abo || g.rhPositive !== head!.rhPositive);
    return before > 0 && testedAt < rows[before - 1]!.verifiedAt;
  }

  // ---------- Requests ----------

  private async expectLink(tx: TenantTx, input: RequestInput): Promise<string | null> {
    let admissionId = input.admissionId ?? null;
    if (input.operationId) {
      const o = await tx.clinicOperation.findUnique({
        where: { id: input.operationId },
        include: { admission: { select: { patientId: true } } },
      });
      if (
        o?.admission.patientId !== input.patientId ||
        (admissionId && admissionId !== o.admissionId)
      ) {
        throw new BadRequestException({ code: 'OPERATION_NOT_FOUND' });
      }
      admissionId = o.admissionId;
    }
    const { patientId } = input;
    if (
      admissionId &&
      !(await tx.clinicAdmission.count({ where: { id: admissionId, patientId } }))
    ) {
      throw new BadRequestException({ code: 'ADMISSION_NOT_FOUND' });
    }
    if (
      input.emergencyId &&
      !(await tx.clinicEmergency.count({ where: { id: input.emergencyId, patientId } }))
    ) {
      throw new BadRequestException({ code: 'EMERGENCY_NOT_FOUND' });
    }
    return admissionId;
  }

  async create(tx: TenantTx, ctx: Ctx, input: RequestInput) {
    await expectBranch(tx, input.branchId);
    if (!(await tx.clinicPatient.count({ where: { id: input.patientId, isActive: true } }))) {
      throw new BadRequestException({ code: 'PATIENT_NOT_FOUND' });
    }
    const admissionId = await this.expectLink(tx, input);
    await this.serial(tx, ctx, 'clinic_blood_requests');
    const number = (await tx.clinicBloodRequest.count()) + 1;
    const { emergencyReason, ...data } = input;
    const row = await tx.clinicBloodRequest.create({
      data: {
        ...data,
        admissionId,
        ...(emergencyReason
          ? { emergencyReason, emergencyBy: ctx.userId, emergencyAt: new Date() }
          : {}),
        tenantId: ctx.tenantId,
        number,
        requestedBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'blood.request', 'clinic_blood_request', row.id);
    return row;
  }

  private open(r: Request): void {
    if (r.cancelledAt) throw new ConflictException({ code: 'BLOOD_REQUEST_CANCELLED' });
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    this.open(await this.request(tx, id));
    const out = await tx.clinicBloodAllocation.count({
      where: { requestId: id, issuedAt: { not: null }, returnedAt: null, startedAt: null },
    });
    if (out) throw new ConflictException({ code: 'BLOOD_UNITS_OUT' });
    await this.release(tx, { requestId: id });
    await tx.clinicBloodRequest.update({
      where: { id },
      data: { cancelledAt: new Date(), cancelReason: reason },
    });
    await audit(tx, ctx, 'blood.request_cancel', 'clinic_blood_request', id);
  }

  /** The doctor's written reason: O negative red cells may then leave before the crossmatch. */
  async releaseEmergency(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const r = await this.request(tx, id);
    this.open(r);
    if (r.component !== 'packed_red_cells') {
      throw new ConflictException({ code: 'EMERGENCY_RED_CELLS_ONLY' });
    }
    if (released(r, new Date())) throw new ConflictException({ code: 'EMERGENCY_RECORDED' });
    await tx.clinicBloodRequest.update({
      where: { id },
      data: {
        urgency: 'emergency',
        emergencyReason: reason,
        emergencyBy: ctx.userId,
        emergencyAt: new Date(),
      },
    });
    // A lapsed release is written over: what it said stays in the log.
    await audit(
      tx,
      ctx,
      'blood.emergency_release',
      'clinic_blood_request',
      id,
      r.emergencyAt ? { replaced: { by: r.emergencyBy, at: r.emergencyAt.toISOString() } } : {},
    );
  }

  /**
   * The open ones are picked in the database, however old: units still to give, one out and not
   * finished, or an emergency unit whose crossmatch was never written.
   */
  private async openRequests(tx: TenantTx): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM clinic_blood_requests r
      WHERE (r.cancelled_at IS NULL AND (
          (SELECT count(*) FROM clinic_blood_allocations a
            WHERE a.request_id = r.id AND a.ended_at IS NOT NULL AND a.returned_at IS NULL) < r.units
          OR EXISTS (SELECT 1 FROM clinic_blood_allocations a
            WHERE a.request_id = r.id AND a.issued_at IS NOT NULL
              AND a.ended_at IS NULL AND a.returned_at IS NULL)))
        OR EXISTS (SELECT 1 FROM clinic_blood_allocations a
          WHERE a.request_id = r.id AND a.emergency AND a.compatible IS NULL
            AND a.returned_at IS NULL)`;
    return rows.map((r) => r.id);
  }

  async requests(tx: TenantTx, ctx: Ctx, q: { all?: boolean }) {
    const now = new Date();
    const rows = await tx.clinicBloodRequest.findMany({
      where: q.all ? {} : { id: { in: await this.openRequests(tx) } },
      include: {
        patient: { select: { name: true, fileNo: true } },
        allocations: true,
      },
      orderBy: { number: 'desc' },
      take: q.all ? 300 : undefined,
    });
    await audit(tx, ctx, 'blood.requests', 'clinic_blood_request', ctx.userId);
    return rows.map((r) => {
      const issued = r.allocations.filter((a) => a.issuedAt && !a.returnedAt);
      return {
        id: r.id,
        number: requestNo(r.number),
        patient: r.patient.name,
        fileNo: r.patient.fileNo,
        component: r.component,
        units: r.units,
        urgency: r.urgency,
        at: r.createdAt.toISOString(),
        cancelled: r.cancelledAt !== null,
        reserved: r.allocations.filter((a) => !a.issuedAt && holding(a, now)).length,
        issued: issued.length,
        running: issued.filter((a) => a.startedAt && !a.endedAt).length,
        /** Emergency units whose crossmatch is still to be written. */
        pending: issued.filter((a) => a.emergency && a.compatible === null).length,
      };
    });
  }

  async get(tx: TenantTx, ctx: Ctx, id: string, may: { bank: boolean; bill: boolean }) {
    const r = await tx.clinicBloodRequest.findUnique({
      where: { id },
      include: {
        branch: { select: { nameAr: true } },
        patient: true,
        admission: { select: { status: true, bed: { select: { ward: true, name: true } } } },
        operation: { select: { id: true, name: true, date: true } },
        emergency: { select: { caseNo: true } },
        allocations: {
          include: {
            unit: true,
            incident: { select: { number: true } },
            order: { select: { status: true } },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
    });
    if (!r) throw new NotFoundException({ code: 'BLOOD_REQUEST_NOT_FOUND' });
    const today = await companyDay(tx, ctx.tenantId);
    const now = new Date();
    const group = await this.groupOf(tx, r.patientId);
    const name = await names(tx, [
      r.requestedBy,
      r.emergencyBy,
      ...r.allocations.flatMap((a) => [
        a.testedBy,
        a.issuedBy,
        a.checkedBy,
        a.secondBy,
        a.endedBy,
        a.returnedBy,
      ]),
    ]);
    const barred = await this.barredDonations(tx);
    const stale = new Set<string>();
    for (const a of r.allocations) {
      if (a.compatible && (await this.outdated(tx, r.patientId, a.testedAt))) stale.add(a.id);
    }
    const live = r.allocations.filter((a) => holding(a, now)).length;
    // What the bank can still put against this request.
    const incompatible = new Set(
      (
        await tx.clinicBloodAllocation.findMany({
          where: { compatible: false, request: { patientId: r.patientId } },
          select: { unitId: true },
        })
      ).map((a) => a.unitId),
    );
    const free =
      may.bank && !r.cancelledAt && live < r.units
        ? await tx.clinicBloodUnit.findMany({
            where: { status: 'stock', component: r.component },
            include: { allocations: true },
            orderBy: [{ expiresOn: 'asc' }, { unitNo: 'asc' }],
          })
        : [];
    const candidates = free
      .filter(
        (u) =>
          screening(u) === 'negative' &&
          !isBarred(u, barred) &&
          fmt(u.expiresOn) >= today &&
          !incompatible.has(u.id) &&
          !u.allocations.some((a) => holding(a, now)),
      )
      .map((u) => ({
        ...unitView(u, today, barred),
        matches: group !== null && compatible(r.component, u, group),
        emergency: released(r, now) && emergencyUnit(r.component, u),
      }))
      .filter((u) => u.matches || u.emergency);
    await audit(tx, ctx, 'blood.request_view', 'clinic_blood_request', id);
    return {
      id: r.id,
      number: requestNo(r.number),
      at: r.createdAt.toISOString(),
      by: name(r.requestedBy),
      branch: r.branch.nameAr,
      component: r.component,
      units: r.units,
      urgency: r.urgency,
      reason: r.reason,
      cancelReason: r.cancelReason,
      cancelled: r.cancelledAt !== null,
      emergency: r.emergencyReason && {
        reason: r.emergencyReason,
        by: name(r.emergencyBy),
        at: r.emergencyAt!.toISOString(),
        expired: !released(r, now),
      },
      patient: {
        id: r.patient.id,
        name: r.patient.name,
        fileNo: r.patient.fileNo,
        birthDate: r.patient.birthDate ? fmt(r.patient.birthDate) : null,
        gender: r.patient.gender,
        group: group && { abo: group.abo, rhPositive: group.rhPositive },
      },
      bed: r.admission && `${r.admission.bed.ward} · ${r.admission.bed.name}`,
      operation: r.operation && { ...r.operation, date: fmt(r.operation.date) },
      emergencyNo: r.emergency?.caseNo ?? null,
      candidates,
      services: may.bill
        ? (
            await tx.clinicTest.findMany({
              where: { kind: 'service', isActive: true },
              orderBy: { name: 'asc' },
            })
          ).map((s) => ({ id: s.id, name: s.name, price: s.price.toFixed() }))
        : [],
      allocations: r.allocations.map((a) => ({
        id: a.id,
        unit: unitView(a.unit, today, barred),
        compatible: a.compatible,
        testedBy: name(a.testedBy),
        reservedUntil: a.reservedUntil?.toISOString() ?? null,
        state: a.returnedAt
          ? ('returned' as const)
          : a.endedAt
            ? ('transfused' as const)
            : a.startedAt
              ? ('running' as const)
              : a.issuedAt
                ? ('issued' as const)
                : holding(a, now)
                  ? ('reserved' as const)
                  : ('released' as const),
        emergency: a.emergency,
        outdated: stale.has(a.id),
        issuedAt: a.issuedAt?.toISOString() ?? null,
        issuedBy: name(a.issuedBy),
        collectedBy: a.collectedBy,
        returnNote: a.returnNote,
        returnedBy: name(a.returnedBy),
        checkedBy: name(a.checkedBy),
        checkedByMe: a.checkedBy === ctx.userId,
        secondBy: name(a.secondBy),
        startedAt: a.startedAt?.toISOString() ?? null,
        pre: a.prePulse === null ? null : vitals(a.preTemperature, a.prePulse, a.preBp),
        endedAt: a.endedAt?.toISOString() ?? null,
        endedBy: name(a.endedBy),
        post: a.postPulse === null ? null : vitals(a.postTemperature, a.postPulse, a.postBp),
        endNote: a.endNote,
        reaction: a.reaction,
        incidentId: a.incidentId,
        billed: a.order !== null && a.order.status !== 'cancelled',
      })),
    };
  }

  // ---------- Crossmatch and issue ----------

  private async expectRoom(tx: TenantTx, r: Request, unitId: string): Promise<void> {
    const rows = await tx.clinicBloodAllocation.findMany({
      where: { requestId: r.id, unitId: { not: unitId } },
    });
    const now = new Date();
    if (rows.filter((a) => holding(a, now)).length >= r.units) {
      throw new ConflictException({ code: 'BLOOD_REQUEST_FULL' });
    }
  }

  /**
   * The result of testing a unit against the patient's sample. Compatible reserves the unit;
   * incompatible bars it from this patient for good.
   */
  async crossmatch(
    tx: TenantTx,
    ctx: Ctx,
    requestId: string,
    input: { unitId: string; compatible: boolean },
  ): Promise<void> {
    const r = await this.request(tx, requestId);
    const u = await this.unit(tx, input.unitId);
    if (u.component !== r.component) throw new ConflictException({ code: 'UNIT_COMPONENT' });
    await this.lockGroup(tx, ctx, r.patientId);
    const now = new Date();
    const tested = { compatible: input.compatible, testedBy: ctx.userId, testedAt: now };
    const current = await tx.clinicBloodAllocation.findFirst({
      where: { unitId: u.id, releasedAt: null, returnedAt: null },
    });
    if (current && current.requestId === requestId && current.issuedAt) {
      // Released before the test: the result is written when it comes, and again after a
      // change of group. An incompatible one is never written over.
      const again =
        current.compatible === null ||
        (current.compatible && (await this.outdated(tx, r.patientId, current.testedAt)));
      if (!again) throw new ConflictException({ code: 'CROSSMATCH_RECORDED' });
      await tx.clinicBloodAllocation.update({ where: { id: current.id }, data: tested });
    } else {
      this.open(r);
      if (u.status !== 'stock') throw new ConflictException({ code: 'UNIT_NOT_IN_STOCK' });
      if (current && current.requestId !== requestId && holding(current, now)) {
        throw new ConflictException({ code: 'UNIT_RESERVED' });
      }
      if (input.compatible) {
        const today = await companyDay(tx, ctx.tenantId);
        await this.expectUsable(tx, ctx, u, today);
        await this.expectNeverIncompatible(tx, u.id, r.patientId);
        const group = await this.groupOf(tx, r.patientId);
        if (!group) throw new ConflictException({ code: 'GROUP_NOT_VERIFIED' });
        if (!compatible(r.component, u, group)) {
          throw new ConflictException({ code: 'ABO_INCOMPATIBLE' });
        }
        await this.expectRoom(tx, r, u.id);
      }
      await this.release(tx, { unitId: u.id });
      await tx.clinicBloodAllocation.create({
        data: {
          tenantId: ctx.tenantId,
          requestId,
          unitId: u.id,
          ...tested,
          ...(input.compatible
            ? { reservedUntil: new Date(now.getTime() + RESERVE_HOURS * 60 * MINUTE_MS) }
            : { releasedAt: now }),
        },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'blood.crossmatch', 'clinic_blood_request', requestId, {
      unit: u.id,
      compatible: input.compatible,
    });
  }

  async unreserve(tx: TenantTx, ctx: Ctx, allocationId: string): Promise<void> {
    const { a, r } = await this.allocation(tx, allocationId);
    if (a.issuedAt || a.releasedAt) throw new ConflictException({ code: 'ALLOCATION_STATE' });
    await this.release(tx, { id: a.id });
    await audit(tx, ctx, 'blood.unreserve', 'clinic_blood_request', r.id);
  }

  /** Once per unit: it is locked, and only a unit in stock leaves. */
  async issue(
    tx: TenantTx,
    ctx: Ctx,
    requestId: string,
    input: { unitId: string; collectedBy: string },
  ): Promise<void> {
    const r = await this.request(tx, requestId);
    this.open(r);
    const u = await this.unit(tx, input.unitId);
    if (u.status !== 'stock') throw new ConflictException({ code: 'UNIT_NOT_IN_STOCK' });
    if (u.component !== r.component) throw new ConflictException({ code: 'UNIT_COMPONENT' });
    await this.lockGroup(tx, ctx, r.patientId);
    await this.expectUsable(tx, ctx, u, await companyDay(tx, ctx.tenantId));
    await this.expectNeverIncompatible(tx, u.id, r.patientId);
    const now = new Date();
    const current = await tx.clinicBloodAllocation.findFirst({
      where: { unitId: u.id, releasedAt: null, returnedAt: null },
    });
    if (current && current.requestId !== requestId && holding(current, now)) {
      throw new ConflictException({ code: 'UNIT_RESERVED' });
    }
    const reserved = current?.requestId === requestId && holding(current, now) ? current : null;
    const group = await this.groupOf(tx, r.patientId);
    if (group && !compatible(r.component, u, group)) {
      throw new ConflictException({ code: 'ABO_INCOMPATIBLE' });
    }
    const uncrossed = !reserved && r.emergencyReason !== null && emergencyUnit(r.component, u);
    const emergency = uncrossed && released(r, now);
    if (uncrossed && !emergency) throw new ConflictException({ code: 'EMERGENCY_EXPIRED' });
    if (!emergency) {
      if (!group) throw new ConflictException({ code: 'GROUP_NOT_VERIFIED' });
      if (!reserved) throw new ConflictException({ code: 'CROSSMATCH_REQUIRED' });
    }
    const issued = {
      issuedAt: now,
      issuedBy: ctx.userId,
      collectedBy: input.collectedBy,
      emergency,
    };
    if (reserved) {
      await tx.clinicBloodAllocation.update({ where: { id: reserved.id }, data: issued });
    } else {
      await this.expectRoom(tx, r, u.id);
      await this.release(tx, { unitId: u.id });
      await tx.clinicBloodAllocation.create({
        data: { tenantId: ctx.tenantId, requestId, unitId: u.id, ...issued },
        select: { id: true },
      });
    }
    await tx.clinicBloodUnit.update({ where: { id: u.id }, data: { status: 'issued' } });
    await audit(tx, ctx, 'blood.issue', 'clinic_blood_request', requestId, {
      unit: u.id,
      emergency,
    });
  }

  /** An unused unit comes back: to stock only if it was out briefly, else it is thrown away. */
  async giveBack(
    tx: TenantTx,
    ctx: Ctx,
    allocationId: string,
    input: { restock: boolean; note: string },
  ): Promise<void> {
    const { a, r, u } = await this.allocation(tx, allocationId);
    if (!a.issuedAt || a.returnedAt || a.startedAt) {
      throw new ConflictException({ code: 'ALLOCATION_STATE' });
    }
    if (input.restock && Date.now() - a.issuedAt.getTime() > RESTOCK_MINUTES * MINUTE_MS) {
      throw new ConflictException({ code: 'RETURN_TOO_LATE', minutes: RESTOCK_MINUTES });
    }
    const now = new Date();
    await tx.clinicBloodAllocation.update({
      where: { id: a.id },
      data: { returnedAt: now, returnedBy: ctx.userId, returnNote: input.note },
    });
    await tx.clinicBloodUnit.update({
      where: { id: u.id },
      data: input.restock
        ? { status: 'stock' }
        : {
            status: 'discarded',
            discardReason: input.note,
            discardedBy: ctx.userId,
            discardedAt: now,
          },
    });
    await audit(tx, ctx, 'blood.return', 'clinic_blood_request', r.id, {
      unit: u.id,
      restock: input.restock,
    });
  }

  // ---------- Transfusion ----------

  /** Still safe to hang: judged again at the bedside, by the facts of this moment. */
  private async expectSafe(tx: TenantTx, ctx: Ctx, a: Allocation, r: Request, u: Unit) {
    if (!a.issuedAt || a.returnedAt || a.startedAt) {
      throw new ConflictException({ code: 'ALLOCATION_STATE' });
    }
    if (Date.now() - a.issuedAt.getTime() > START_WITHIN_MINUTES * MINUTE_MS) {
      throw new ConflictException({ code: 'UNIT_OUT_TOO_LONG' });
    }
    await this.lockGroup(tx, ctx, r.patientId);
    await this.expectUsable(tx, ctx, u, await companyDay(tx, ctx.tenantId));
    await this.expectNeverIncompatible(tx, u.id, r.patientId);
    if (await this.outdated(tx, r.patientId, a.testedAt)) {
      throw new ConflictException({ code: 'CROSSMATCH_OUTDATED' });
    }
    const group = await this.groupOf(tx, r.patientId);
    if (group && !compatible(r.component, u, group)) {
      throw new ConflictException({ code: 'ABO_INCOMPATIBLE' });
    }
    if (!group && !a.emergency) throw new ConflictException({ code: 'GROUP_NOT_VERIFIED' });
  }

  /** The first of the two at the bedside, with the readings before. */
  async check(tx: TenantTx, ctx: Ctx, allocationId: string, pre: Vitals): Promise<void> {
    const { a, r, u } = await this.allocation(tx, allocationId);
    await this.expectSafe(tx, ctx, a, r, u);
    await tx.clinicBloodAllocation.update({
      where: { id: a.id },
      data: {
        checkedBy: ctx.userId,
        checkedAt: new Date(),
        preTemperature: pre.temperature,
        prePulse: pre.pulse,
        preBp: pre.bp,
      },
    });
    await audit(tx, ctx, 'blood.check', 'clinic_blood_request', r.id, { unit: u.id });
  }

  /** The second, from their own sign-in, and the transfusion begins. */
  async start(tx: TenantTx, ctx: Ctx, allocationId: string): Promise<void> {
    const { a, r, u } = await this.allocation(tx, allocationId);
    await this.expectSafe(tx, ctx, a, r, u);
    if (!a.checkedBy) throw new ConflictException({ code: 'BEDSIDE_CHECK_FIRST' });
    if (a.checkedBy === ctx.userId) throw new ConflictException({ code: 'SECOND_PERSON' });
    const now = new Date();
    await tx.clinicBloodAllocation.update({
      where: { id: a.id },
      data: { secondBy: ctx.userId, startedAt: now },
    });
    await tx.clinicBloodUnit.update({ where: { id: u.id }, data: { status: 'transfused' } });
    await audit(tx, ctx, 'blood.start', 'clinic_blood_request', r.id, { unit: u.id });
  }

  async finish(
    tx: TenantTx,
    ctx: Ctx,
    allocationId: string,
    input: { post: Vitals; note?: string },
  ): Promise<void> {
    const { a, r, u } = await this.allocation(tx, allocationId);
    if (!a.startedAt || a.endedAt) throw new ConflictException({ code: 'ALLOCATION_STATE' });
    await tx.clinicBloodAllocation.update({
      where: { id: a.id },
      data: {
        endedAt: new Date(),
        endedBy: ctx.userId,
        postTemperature: input.post.temperature,
        postPulse: input.post.pulse,
        postBp: input.post.bp,
        endNote: input.note ?? null,
      },
    });
    await audit(tx, ctx, 'blood.finish', 'clinic_blood_request', r.id, { unit: u.id });
  }

  /** A reaction, during or after: it opens an incident for the quality officer. */
  async react(
    tx: TenantTx,
    ctx: Ctx,
    allocationId: string,
    input: {
      symptoms: string;
      severity: 'no_harm' | 'minor' | 'moderate' | 'severe' | 'sentinel';
      action?: string;
    },
  ): Promise<void> {
    const { a, r, u } = await this.allocation(tx, allocationId);
    if (!a.startedAt || a.reaction !== null) {
      throw new ConflictException({ code: 'ALLOCATION_STATE' });
    }
    const now = await companyNow(tx, ctx.tenantId);
    const incident = await this.quality.report(tx, ctx, {
      branchId: r.branchId,
      date: now.date,
      minute: now.minute,
      place: 'نقل الدم',
      type: 'transfusion',
      severity: input.severity,
      patientId: r.patientId,
      description: `تفاعل نقل دم، الوحدة ${u.unitNo}، الطلب ${requestNo(r.number)}: ${input.symptoms}`,
      immediateAction: input.action ?? null,
    });
    await tx.clinicBloodAllocation.update({
      where: { id: a.id },
      data: { reaction: input.symptoms, incidentId: incident.id },
    });
    await audit(tx, ctx, 'blood.reaction', 'clinic_blood_request', r.id, { unit: u.id });
  }

  /** On the patient's bill only when staff say so, as a priced service, and once. */
  async bill(tx: TenantTx, ctx: Ctx, allocationId: string, serviceId: string): Promise<void> {
    const { a, r } = await this.allocation(tx, allocationId);
    // A cancelled charge does not count: the unit may be billed again.
    const charged =
      a.orderId !== null &&
      (await tx.clinicOrder.count({ where: { id: a.orderId, status: { not: 'cancelled' } } }));
    if (!a.startedAt || charged) throw new ConflictException({ code: 'ALLOCATION_STATE' });
    let made: string[];
    const stay =
      r.admissionId &&
      (await tx.clinicAdmission.count({ where: { id: r.admissionId, status: 'admitted' } }));
    if (stay) {
      made = await this.lab.recordStayServices(tx, ctx, r.admissionId!, [serviceId]);
    } else {
      const visit = await tx.booking.findFirst({
        where: {
          patientId: r.patientId,
          status: { in: ['arrived', 'in_room'] },
          date: toDate(await companyDay(tx, ctx.tenantId)),
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (!visit) throw new ConflictException({ code: 'BLOOD_NOTHING_TO_BILL' });
      made = await this.lab.recordServices(tx, ctx, visit.id, [serviceId]);
    }
    await tx.clinicBloodAllocation.update({ where: { id: a.id }, data: { orderId: made[0]! } });
    await audit(tx, ctx, 'blood.bill', 'clinic_blood_request', r.id);
  }
}

const vitals = (temperature: { toFixed(): string } | null, pulse: number, bp: string | null) => ({
  temperature: temperature?.toFixed() ?? '',
  pulse,
  bp: bp ?? '',
});
