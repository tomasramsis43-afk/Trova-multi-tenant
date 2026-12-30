import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { liveInvoices } from '../projects/billed.js';
import { loginName } from '../auth/staff.js';
import { audit, companyDateOf, isDuplicate, type Ctx, expectNotMerged } from './common.js';
import {
  ageInDays,
  badBounds,
  flagOf,
  isCritical,
  overlapping,
  pickRange,
  readValue,
  type Flag,
  type Range,
  type Who,
} from './lab-flags.js';

export interface TestInput {
  name?: string;
  kind?: 'lab' | 'imaging' | 'service';
  price?: string;
  isActive?: boolean;
}

export interface ItemInput {
  name: string;
  unit?: string | null;
  kind: 'number' | 'text';
  normalText?: string | null;
  ranges: Partial<Range>[];
}

export interface ResultInput {
  result?: string;
  lines?: { itemId: string; value: string; abnormal?: boolean }[];
  verify?: boolean;
  /** The version of the result the screen showed; a newer one is not overwritten. */
  resultAt?: string | null;
}

export type QueueStatus = 'requested' | 'unverified' | 'done';

type Decimalish = { toFixed(): string } | null;
const fixed = (d: Decimalish): string | null => d?.toFixed() ?? null;
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

const bounds = (r: {
  low: Decimalish;
  high: Decimalish;
  criticalLow: Decimalish;
  criticalHigh: Decimalish;
}) => ({
  low: fixed(r.low),
  high: fixed(r.high),
  criticalLow: fixed(r.criticalLow),
  criticalHigh: fixed(r.criticalHigh),
});

const range = (
  r: Parameters<typeof bounds>[0] & Pick<Range, 'gender' | 'minDays' | 'maxDays'>,
) => ({
  gender: r.gender,
  minDays: r.minDays,
  maxDays: r.maxDays,
  ...bounds(r),
});

const lineView = (l: {
  name: string;
  unit: string | null;
  value: string;
  low: Decimalish;
  high: Decimalish;
  normalText: string | null;
  flag: string | null;
}) => ({
  name: l.name,
  unit: l.unit,
  value: l.value,
  low: fixed(l.low),
  high: fixed(l.high),
  normalText: l.normalText,
  flag: l.flag as Flag | null,
});

/** Who asked: the doctor of the visit, or of the stay with its bed. */
const asker = {
  booking: { select: { provider: { select: { name: true } } } },
  admission: {
    select: {
      status: true,
      provider: { select: { name: true } },
      bed: { select: { ward: true, name: true } },
    },
  },
} as const;
const withLines = { lines: { orderBy: { position: 'asc' } }, ...asker } as const;

const askedBy = (o: {
  booking: { provider: { name: string } } | null;
  admission: {
    status: string;
    provider: { name: string };
    bed: { ward: string; name: string };
  } | null;
}) => ({
  doctor: (o.booking ?? o.admission)!.provider.name,
  bed: o.admission ? `${o.admission.bed.ward} · ${o.admission.bed.name}` : null,
  inpatient: o.admission?.status === 'admitted',
});

/**
 * The lab and imaging list, what a doctor asked for, and the results. Requests and results are
 * medical: the doctor's side needs the records permissions, the technician's `clinic.lab.manage`,
 * which shows the request and no more of the file.
 */
@Injectable()
export class LabService {
  async tests(tx: TenantTx) {
    const rows = await tx.clinicTest.findMany({
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { items: true } } },
    });
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      kind: t.kind,
      price: t.price.toFixed(),
      isActive: t.isActive,
      items: t._count.items,
    }));
  }

  private async itemsOf(tx: TenantTx, testId: string) {
    return tx.clinicTestItem.findMany({
      where: { testId },
      orderBy: { position: 'asc' },
      include: { ranges: { orderBy: [{ minDays: 'asc' }, { id: 'asc' }] } },
    });
  }

  async items(tx: TenantTx, testId: string) {
    if (!(await tx.clinicTest.count({ where: { id: testId } }))) {
      throw new NotFoundException({ code: 'TEST_NOT_FOUND' });
    }
    return (await this.itemsOf(tx, testId)).map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      kind: i.kind,
      normalText: i.normalText,
      ranges: i.ranges.map(range),
    }));
  }

  /** Replaces the whole list. Results already written keep their own copy. */
  async saveItems(tx: TenantTx, ctx: Ctx, testId: string, items: ItemInput[]): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_tests WHERE id = ${testId}::uuid FOR UPDATE`;
    const test = await tx.clinicTest.findUnique({
      where: { id: testId },
      select: { kind: true },
    });
    if (!test) throw new NotFoundException({ code: 'TEST_NOT_FOUND' });
    // A service has no result, so nothing to measure.
    if (test.kind === 'service') throw new BadRequestException({ code: 'SERVICE_NO_ITEMS' });
    // The earlier value of an item is found by its name, so a name is used once.
    if (new Set(items.map((i) => i.name.toLowerCase())).size !== items.length) {
      throw new BadRequestException({ code: 'ITEM_DUPLICATE' });
    }
    const all = items.map((item) => {
      const ranges: Range[] = item.ranges.map((r) => ({
        gender: r.gender ?? null,
        minDays: r.minDays ?? null,
        maxDays: r.maxDays ?? null,
        low: r.low ?? null,
        high: r.high ?? null,
        criticalLow: r.criticalLow ?? null,
        criticalHigh: r.criticalHigh ?? null,
      }));
      if (ranges.length && item.kind === 'text') {
        throw new BadRequestException({ code: 'RANGE_INVALID', item: item.name });
      }
      if (ranges.some(badBounds)) {
        throw new BadRequestException({ code: 'RANGE_INVALID', item: item.name });
      }
      if (overlapping(ranges)) {
        throw new BadRequestException({ code: 'RANGE_OVERLAP', item: item.name });
      }
      return { ...item, ranges };
    });
    await tx.clinicTestItem.deleteMany({ where: { testId } });
    for (const [position, item] of all.entries()) {
      await tx.clinicTestItem.create({
        data: {
          tenantId: ctx.tenantId,
          testId,
          position,
          name: item.name,
          unit: item.unit ?? null,
          kind: item.kind,
          normalText: item.normalText ?? null,
          // The company is filled in from the item the range hangs on.
          ranges: { createMany: { data: item.ranges } },
        },
      });
    }
    await audit(tx, ctx, 'test.items', 'clinic_test', testId);
  }

  async createTest(
    tx: TenantTx,
    ctx: Ctx,
    input: TestInput & { name: string; kind: 'lab' | 'imaging' | 'service' },
  ) {
    try {
      const row = await tx.clinicTest.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'test.create', 'clinic_test', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'TEST_EXISTS' });
      throw err;
    }
  }

  async updateTest(tx: TenantTx, ctx: Ctx, id: string, input: TestInput): Promise<void> {
    if (!(await tx.clinicTest.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'TEST_NOT_FOUND' });
    }
    try {
      await tx.clinicTest.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'TEST_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'test.update', 'clinic_test', id);
  }

  /** Orders as the doctor's side reads them. */
  private async views(
    tx: TenantTx,
    where: { bookingId?: string; admissionId?: string; patientId?: string },
    order: 'asc' | 'desc',
    take?: number,
  ) {
    const rows = await tx.clinicOrder.findMany({
      // Services have no result: they are listed on their own.
      where: { ...where, status: { not: 'cancelled' }, kind: { not: 'service' } },
      include: withLines,
      orderBy: [{ createdAt: order }, { id: order }],
      ...(take ? { take } : {}),
    });
    const files = await tx.attachment.groupBy({
      by: ['parentId'],
      where: { parentType: 'clinic_order', parentId: { in: rows.map((o) => o.id) } },
      _count: { _all: true },
    });
    const count = new Map(files.map((f) => [f.parentId, f._count._all]));
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      status: o.status,
      requestedAt: o.createdAt.toISOString(),
      ...askedBy(o),
      sampleNo: o.sampledAt ? o.sampleNo : null,
      sampledAt: iso(o.sampledAt),
      result: o.result,
      resultAt: iso(o.resultAt),
      lines: o.lines.map(lineView),
      verifiedAt: iso(o.verifiedAt),
      correctedAt: iso(o.correctedAt),
      critical: o.lines.some((l) => isCritical(l.flag)),
      criticalSeenAt: iso(o.criticalSeenAt),
      attachments: count.get(o.id) ?? 0,
    }));
  }

  /** What was asked for at one appointment, with the results in. */
  async ofAppointment(tx: TenantTx, ctx: Ctx, bookingId: string) {
    // Who read results is kept, like who read the visit.
    await audit(tx, ctx, 'order.view', 'booking', bookingId);
    return this.views(tx, { bookingId }, 'asc');
  }

  /** The patient's orders across visits, newest first. */
  async ofPatient(tx: TenantTx, ctx: Ctx, patientId: string) {
    if (!(await tx.clinicPatient.count({ where: { id: patientId } }))) {
      throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
    }
    await expectNotMerged(tx, patientId);
    await audit(tx, ctx, 'order.view', 'clinic_patient', patientId);
    return this.views(tx, { patientId }, 'desc', 100);
  }

  /** The visit, locked, while the patient is at the clinic. */
  private async visit(tx: TenantTx, bookingId: string, here: string[]) {
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id = ${bookingId}::uuid FOR UPDATE`;
    const b = await tx.booking.findUnique({
      where: { id: bookingId },
      select: { status: true, patientId: true },
    });
    if (!b?.patientId) throw new NotFoundException({ code: 'APPOINTMENT_NOT_FOUND' });
    if (!here.includes(b.status)) throw new ConflictException({ code: 'PATIENT_NOT_HERE' });
    return { bookingId, patientId: b.patientId };
  }

  /** The stay, locked, while the patient is in. */
  private async stay(tx: TenantTx, admissionId: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${admissionId}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({
      where: { id: admissionId },
      select: { status: true, patientId: true },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    return { admissionId, patientId: a.patientId };
  }

  /** Lab and imaging requests, or services given: the latter are done the moment recorded. */
  private async add(
    tx: TenantTx,
    ctx: Ctx,
    at: { bookingId?: string; admissionId?: string; patientId: string },
    testIds: string[],
    service: boolean,
  ): Promise<string[]> {
    const tests = await tx.clinicTest.findMany({
      where: {
        id: { in: testIds },
        isActive: true,
        kind: service ? 'service' : { not: 'service' },
      },
    });
    if (tests.length !== testIds.length) {
      throw new BadRequestException({ code: 'TEST_NOT_FOUND' });
    }
    // Asked twice by two presses: once is enough while the first still waits.
    const { patientId, ...parent } = at;
    if (
      !service &&
      (await tx.clinicOrder.count({
        where: { ...parent, testId: { in: testIds }, status: 'requested' },
      }))
    ) {
      throw new ConflictException({ code: 'TEST_ALREADY_REQUESTED' });
    }
    const given = service
      ? { status: 'done' as const, resultBy: ctx.userId, resultAt: new Date() }
      : {};
    const made = await tx.clinicOrder.createManyAndReturn({
      data: tests.map((t) => ({
        ...parent,
        ...given,
        tenantId: ctx.tenantId,
        patientId,
        testId: t.id,
        name: t.name,
        kind: t.kind,
        price: t.price,
        createdBy: ctx.userId,
      })),
      select: { id: true },
    });
    await audit(
      tx,
      ctx,
      service ? 'order.service' : 'order.request',
      at.bookingId ? 'booking' : 'clinic_admission',
      (at.bookingId ?? at.admissionId)!,
    );
    return made.map((m) => m.id);
  }

  async request(tx: TenantTx, ctx: Ctx, bookingId: string, testIds: string[]): Promise<void> {
    const at = await this.visit(tx, bookingId, ['arrived', 'in_room', 'done']);
    await this.add(tx, ctx, at, testIds, false);
  }

  /** What was asked for during one stay, with the results in. */
  async ofStay(tx: TenantTx, ctx: Ctx, admissionId: string) {
    await audit(tx, ctx, 'order.view', 'clinic_admission', admissionId);
    return this.views(tx, { admissionId }, 'asc');
  }

  async requestForStay(tx: TenantTx, ctx: Ctx, admissionId: string, testIds: string[]) {
    await this.add(tx, ctx, await this.stay(tx, admissionId), testIds, false);
  }

  private async serviceRows(tx: TenantTx, where: { bookingId?: string; admissionId?: string }) {
    const rows = await tx.clinicOrder.findMany({
      where: { ...where, kind: 'service', status: { not: 'cancelled' } },
      include: {
        claim: { select: { invoiceId: true } },
        admission: { select: { status: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const live = await liveInvoices(
      tx,
      rows.flatMap((o) => [o.invoiceId, o.claim?.invoiceId ?? null]),
    );
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      price: o.price.toFixed(),
      at: o.createdAt.toISOString(),
      // A stay's services are on its bill from the discharge on.
      billed: o.admission
        ? o.admission.status !== 'admitted'
        : live.has(o.invoiceId ?? '') || live.has(o.claim?.invoiceId ?? ''),
    }));
  }

  /** The treatment services of one appointment, and whether each is on a bill already. */
  async services(tx: TenantTx, bookingId: string) {
    return this.serviceRows(tx, { bookingId });
  }

  async stayServices(tx: TenantTx, admissionId: string) {
    return this.serviceRows(tx, { admissionId });
  }

  /** A service given: billed like a test, and done the moment it is recorded. */
  async recordServices(tx: TenantTx, ctx: Ctx, bookingId: string, testIds: string[]) {
    const at = await this.visit(tx, bookingId, ['arrived', 'in_room']);
    return this.add(tx, ctx, at, testIds, true);
  }

  async recordStayServices(tx: TenantTx, ctx: Ctx, admissionId: string, testIds: string[]) {
    return this.add(tx, ctx, await this.stay(tx, admissionId), testIds, true);
  }

  /** A lab or imaging order, locked. A service has no sample and no result. */
  private async locked(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.clinicOrder.findUnique({ where: { id } });
    if (!o || o.kind === 'service') throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    return o;
  }

  /** `mayTests`: may cancel what a doctor asked for; without it, a service only. */
  async cancel(tx: TenantTx, ctx: Ctx, id: string, mayTests: boolean): Promise<void> {
    // The appointment or the stay first: a collection or a discharge in progress is waited for.
    await tx.$executeRaw`SELECT 1 FROM bookings WHERE id =
      (SELECT booking_id FROM clinic_orders WHERE id = ${id}::uuid) FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id =
      (SELECT admission_id FROM clinic_orders WHERE id = ${id}::uuid) FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM clinic_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const o = await tx.clinicOrder.findUnique({ where: { id } });
    if (!o) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const service = o.kind === 'service';
    if (!service && !mayTests) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'clinic.records.write',
      });
    }
    // What a finished stay was billed for is not taken off it here.
    if (
      o.admissionId &&
      !(await tx.clinicAdmission.count({ where: { id: o.admissionId, status: 'admitted' } }))
    ) {
      throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    }
    if (o.status !== (service ? 'done' : 'requested')) {
      throw new ConflictException({ code: 'ORDER_CLOSED' });
    }
    // Billed to the patient or to an insurer: either way the money comes back first.
    const claim = o.claimId
      ? await tx.clinicExtraClaim.findUnique({
          where: { id: o.claimId },
          select: { invoiceId: true },
        })
      : null;
    if ((await liveInvoices(tx, [o.invoiceId, claim?.invoiceId ?? null])).size) {
      throw new ConflictException({ code: 'FEE_REFUND_FIRST' });
    }
    await tx.clinicOrder.update({ where: { id }, data: { status: 'cancelled' } });
    await audit(tx, ctx, 'order.cancel', 'clinic_order', id);
  }

  /** The bench: what waits, what is to be verified, or what was answered lately. */
  async queue(tx: TenantTx, ctx: Ctx, status: QueueStatus, kind?: 'lab' | 'imaging') {
    const waiting = status === 'requested';
    const rows = await tx.clinicOrder.findMany({
      where: {
        kind: kind ?? { not: 'service' },
        status: waiting ? 'requested' : 'done',
        ...(status === 'unverified' ? { verifiedAt: null } : {}),
      },
      include: {
        patient: { select: { fileNo: true, name: true } },
        ...asker,
        lines: { select: { flag: true } },
      },
      // Newest first: a full list never hides what was just asked for.
      orderBy: waiting ? { createdAt: 'desc' } : { resultAt: 'desc' },
      take: 200,
    });
    await audit(tx, ctx, 'order.list', 'tenant', ctx.tenantId);
    return rows.map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind,
      status: o.status,
      result: o.result,
      requestedAt: o.createdAt.toISOString(),
      patient: o.patient.name,
      fileNo: o.patient.fileNo,
      ...askedBy(o),
      sampleNo: o.sampledAt ? o.sampleNo : null,
      sampledAt: iso(o.sampledAt),
      sampleRejected: o.sampleRejected,
      resultAt: iso(o.resultAt),
      verifiedAt: iso(o.verifiedAt),
      correctedAt: iso(o.correctedAt),
      critical: o.lines.some((l) => isCritical(l.flag)),
    }));
  }

  /** Age is counted on the day the sample was taken, else the day of the request. */
  private async who(
    tx: TenantTx,
    ctx: Ctx,
    o: { patientId: string; sampledAt: Date | null; createdAt: Date },
  ) {
    const p = await tx.clinicPatient.findUniqueOrThrow({
      where: { id: o.patientId },
      select: { name: true, fileNo: true, gender: true, birthDate: true },
    });
    const on = await companyDateOf(tx, ctx.tenantId, o.sampledAt ?? o.createdAt);
    const who: Who = {
      gender: p.gender,
      ageDays: ageInDays(p.birthDate?.toISOString().slice(0, 10) ?? null, on),
    };
    return { who, patient: { name: p.name, fileNo: p.fileNo, ...who } };
  }

  /**
   * One order with what is needed to fill and to print it. Of the medical file it gives the
   * name, number, gender and age only, and the earlier value of the same measurement.
   */
  async detail(tx: TenantTx, ctx: Ctx, id: string) {
    const o = await tx.clinicOrder.findUnique({ where: { id }, include: withLines });
    if (!o || o.kind === 'service') throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    await audit(tx, ctx, 'order.view', 'clinic_order', id);
    const { who, patient } = await this.who(tx, ctx, o);
    const items = await this.itemsOf(tx, o.testId);
    const earlier = items.length
      ? await tx.clinicResultLine.findMany({
          where: {
            name: { in: items.map((i) => i.name) },
            order: {
              patientId: o.patientId,
              testId: o.testId,
              status: 'done',
              verifiedAt: { not: null },
              createdAt: { lt: o.createdAt },
            },
          },
          include: { order: { select: { sampledAt: true, createdAt: true } } },
          orderBy: { order: { createdAt: 'desc' } },
          take: 500,
        })
      : [];
    const by = o.verifiedBy
      ? await tx.user.findUnique({ where: { id: o.verifiedBy }, select: { email: true } })
      : null;
    const signer = o.verifiedBy
      ? await tx.bookingProvider.findFirst({
          where: { userId: o.verifiedBy },
          select: { name: true },
        })
      : null;
    return {
      id: o.id,
      name: o.name,
      kind: o.kind,
      status: o.status,
      requestedAt: o.createdAt.toISOString(),
      ...askedBy(o),
      patient,
      sampleNo: o.sampledAt ? o.sampleNo : null,
      sampledAt: iso(o.sampledAt),
      sampleRejected: o.sampleRejected,
      result: o.result,
      resultAt: iso(o.resultAt),
      verifiedAt: iso(o.verifiedAt),
      // Printed for the patient: a name, and never somebody's whole address.
      verifiedBy: signer?.name ?? (by ? loginName(by.email).split('@')[0]! : null),
      correctedAt: iso(o.correctedAt),
      critical: o.lines.some((l) => isCritical(l.flag)),
      criticalSeenAt: iso(o.criticalSeenAt),
      lines: o.lines.map(lineView),
      items: items.map((i) => {
        const fit = pickRange(i.ranges.map(range), who);
        const previous = earlier.find((l) => l.name === i.name && l.unit === i.unit);
        return {
          id: i.id,
          name: i.name,
          unit: i.unit,
          kind: i.kind,
          normalText: i.normalText,
          range: fit
            ? {
                low: fit.low,
                high: fit.high,
                criticalLow: fit.criticalLow,
                criticalHigh: fit.criticalHigh,
              }
            : null,
          previous: previous
            ? {
                value: previous.value,
                at: (previous.order.sampledAt ?? previous.order.createdAt).toISOString(),
              }
            : null,
        };
      }),
    };
  }

  async sample(tx: TenantTx, ctx: Ctx, id: string): Promise<{ sampleNo: number }> {
    const o = await this.locked(tx, id);
    if (o.kind !== 'lab') throw new BadRequestException({ code: 'NOT_LAB_ORDER' });
    if (o.status !== 'requested') throw new ConflictException({ code: 'ORDER_CLOSED' });
    if (o.sampledAt) throw new ConflictException({ code: 'SAMPLE_TAKEN' });
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_samples:${ctx.tenantId}`}, 0))`;
    const last = await tx.clinicOrder.aggregate({ _max: { sampleNo: true } });
    const sampleNo = (last._max.sampleNo ?? 0) + 1;
    await tx.clinicOrder.update({
      where: { id },
      data: { sampleNo, sampledAt: new Date(), sampledBy: ctx.userId, sampleRejected: null },
    });
    await audit(tx, ctx, 'order.sample', 'clinic_order', id, { sampleNo });
    return { sampleNo };
  }

  /** The sample is no good: another is taken, under another number. */
  async rejectSample(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const o = await this.locked(tx, id);
    if (o.status !== 'requested') throw new ConflictException({ code: 'ORDER_CLOSED' });
    if (!o.sampledAt) throw new ConflictException({ code: 'NO_SAMPLE' });
    await tx.clinicOrder.update({
      where: { id },
      data: { sampledAt: null, sampledBy: null, sampleRejected: reason },
    });
    await audit(tx, ctx, 'order.sample_reject', 'clinic_order', id, { sampleNo: o.sampleNo });
  }

  private expectRead(stored: Date | null, read: string | null | undefined): void {
    if (read !== undefined && iso(stored) !== read) {
      throw new ConflictException({ code: 'RESULT_CHANGED' });
    }
  }

  /** The values as typed, each with the range that applies to this patient now. */
  private async snapshot(
    tx: TenantTx,
    ctx: Ctx,
    o: { patientId: string; sampledAt: Date | null; createdAt: Date },
    items: Awaited<ReturnType<LabService['itemsOf']>>,
    lines: NonNullable<ResultInput['lines']>,
  ) {
    const given = new Map(lines.map((l) => [l.itemId, l]));
    if (given.size !== lines.length || lines.some((l) => !items.some((i) => i.id === l.itemId))) {
      throw new BadRequestException({ code: 'TEST_ITEM_NOT_FOUND' });
    }
    const { who } = await this.who(tx, ctx, o);
    return items.flatMap((item) => {
      const line = given.get(item.id);
      if (!line) return [];
      const fit = pickRange(item.ranges.map(range), who);
      let flag: Flag | null = null;
      if (item.kind === 'number') {
        const reading = readValue(line.value);
        if (!reading) {
          throw new BadRequestException({ code: 'VALUE_NOT_NUMBER', item: item.name });
        }
        flag = fit ? flagOf(reading, fit) : null;
      }
      // Marked by hand: never weakens what the range already says.
      if (line.abnormal && (flag === null || flag === 'normal')) flag = 'abnormal';
      return {
        tenantId: ctx.tenantId,
        position: item.position,
        name: item.name,
        unit: item.unit,
        value: line.value,
        low: fit?.low ?? null,
        high: fit?.high ?? null,
        normalText: item.normalText,
        flag,
      };
    });
  }

  /** Writing a result again corrects it; the audit log keeps who and when. */
  async result(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: ResultInput,
    mayVerify: boolean,
  ): Promise<void> {
    const o = await this.locked(tx, id);
    if (o.status === 'cancelled') throw new ConflictException({ code: 'ORDER_CLOSED' });
    this.expectRead(o.resultAt, input.resultAt);
    const wasVerified = o.verifiedAt !== null;
    if (wasVerified && !mayVerify) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: 'clinic.lab.verify' });
    }
    const items = await this.itemsOf(tx, o.testId);
    const measured = o.kind === 'lab' && items.length > 0;
    if (measured && !input.lines?.length) {
      throw new BadRequestException({ code: 'RESULT_VALUES_REQUIRED' });
    }
    if (!measured && !input.result) throw new BadRequestException({ code: 'RESULT_REQUIRED' });
    // Not sent: what was reported before stays, even if the catalogue no longer lists it.
    if (input.lines) {
      const lines = await this.snapshot(tx, ctx, o, items, input.lines);
      await tx.clinicResultLine.deleteMany({ where: { orderId: id } });
      await tx.clinicResultLine.createMany({ data: lines.map((l) => ({ ...l, orderId: id })) });
    }
    const now = new Date();
    await tx.clinicOrder.update({
      where: { id },
      data: {
        status: 'done',
        result: input.result ?? null,
        resultBy: ctx.userId,
        resultAt: now,
        verifiedAt: input.verify ? now : null,
        verifiedBy: input.verify ? ctx.userId : null,
        ...(wasVerified ? { correctedAt: now } : {}),
        // What the doctor acknowledged is no longer what is written.
        criticalSeenAt: null,
        criticalSeenBy: null,
      },
    });
    await audit(tx, ctx, wasVerified ? 'order.correct' : 'order.result', 'clinic_order', id);
    if (input.verify) await audit(tx, ctx, 'order.verify', 'clinic_order', id);
  }

  async verify(tx: TenantTx, ctx: Ctx, id: string, resultAt: string): Promise<void> {
    const o = await this.locked(tx, id);
    if (o.status !== 'done') throw new ConflictException({ code: 'NO_RESULT' });
    this.expectRead(o.resultAt, resultAt);
    if (o.verifiedAt) throw new ConflictException({ code: 'ALREADY_VERIFIED' });
    await tx.clinicOrder.update({
      where: { id },
      data: { verifiedAt: new Date(), verifiedBy: ctx.userId },
    });
    await audit(tx, ctx, 'order.verify', 'clinic_order', id);
  }

  /** The doctor says they have seen a critical value. The first to say it is kept. */
  async criticalSeen(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const o = await this.locked(tx, id);
    const lines = await tx.clinicResultLine.findMany({
      where: { orderId: id },
      select: { flag: true },
    });
    if (o.status !== 'done' || !lines.some((l) => isCritical(l.flag))) {
      throw new ConflictException({ code: 'NOT_CRITICAL' });
    }
    if (o.criticalSeenAt) return;
    await tx.clinicOrder.update({
      where: { id },
      data: { criticalSeenAt: new Date(), criticalSeenBy: ctx.userId },
    });
    await audit(tx, ctx, 'order.critical_seen', 'clinic_order', id);
  }
}
