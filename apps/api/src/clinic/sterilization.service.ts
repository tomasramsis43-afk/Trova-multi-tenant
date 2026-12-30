import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import { audit, companyDay, companyNow, isDuplicate, type Ctx } from './common.js';
import { addDays } from './doses.js';
import { QualityService } from './quality.service.js';
import { names } from './stay.service.js';

export interface SetInput {
  code?: string;
  name?: string;
  contents?: string;
  place?: string | null;
  sterileDays?: number;
  isActive?: boolean;
}
export interface SterilizerInput {
  name?: string;
  place?: string | null;
  biologicalRequired?: boolean;
  isActive?: boolean;
}
export interface LoadResult {
  temperature: string;
  minutes: number;
  pressureKpa?: number;
  physicalPass: boolean;
  chemicalPass: boolean;
}

type Load = Prisma.ClinicSterilizationLoadGetPayload<object>;
type InstrumentSet = Prisma.ClinicInstrumentSetGetPayload<{ include: { load: true } }>;

/** Why a set may not be given out; null: it may. */
export function notSterile(
  set: { state: string; sterileUntil: Date | null; load: Load | null },
  today: string,
): 'SET_NOT_STERILE' | 'LOAD_FAILED' | 'BIOLOGICAL_PENDING' | 'STERILITY_EXPIRED' | null {
  const { load, sterileUntil } = set;
  if (!load || !sterileUntil) return 'SET_NOT_STERILE';
  if (load.status === 'failed') return 'LOAD_FAILED';
  if (load.status !== 'passed') return 'SET_NOT_STERILE';
  if (load.biologicalRequired && load.biologicalPass === null) return 'BIOLOGICAL_PENDING';
  return fmt(sterileUntil) < today ? 'STERILITY_EXPIRED' : null;
}

/** One change to loads and sets at a time within the company. */
export async function lockSterilization(tx: TenantTx, ctx: Ctx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`clinic_cssd:${ctx.tenantId}`}, 0))`;
}

/**
 * The unopened sets of cancelled operations are taken back: to the shelf, or to be processed
 * again if their load has failed. The caller holds the lock.
 */
export async function takeBackSets(tx: TenantTx, ctx: Ctx, operationIds: string[]) {
  const uses = await tx.clinicSetUse.findMany({
    where: { operationId: { in: operationIds }, closedAt: null, usedAt: null },
    include: { load: true },
  });
  for (const u of uses) {
    await tx.clinicSetUse.update({
      where: { id: u.id },
      data: { returnedUnused: true, closedAt: new Date(), closedBy: ctx.userId },
    });
    await tx.clinicInstrumentSet.update({ where: { id: u.setId }, data: backUnopened(u.load) });
    await audit(tx, ctx, 'cssd.return', 'clinic_instrument_set', u.setId);
  }
}

const backUnopened = (load: Load | null) =>
  load?.status === 'failed'
    ? { state: 'dirty' as const, loadId: null, sterileUntil: null }
    : { state: 'sterile' as const };

const setView = (s: InstrumentSet, today: string) => ({
  id: s.id,
  code: s.code,
  name: s.name,
  contents: s.contents,
  place: s.place,
  sterileDays: s.sterileDays,
  isActive: s.isActive,
  state: s.state,
  sterileUntil: s.sterileUntil ? fmt(s.sterileUntil) : null,
  loadId: s.loadId,
  cycle: s.load ? s.load.cycleNo : null,
  /** Set for one waiting on the shelf or sent out and not yet opened. */
  blocked: s.state === 'sterile' || s.state === 'issued' ? notSterile(s, today) : null,
});

const loadView = (l: Load & { sterilizer: { name: string } }) => ({
  id: l.id,
  sterilizer: l.sterilizer.name,
  cycleNo: l.cycleNo,
  date: fmt(l.date),
  programme: l.programme,
  status: l.status,
  biologicalRequired: l.biologicalRequired,
  biologicalPass: l.biologicalPass,
});

/**
 * Sterile services: instrument sets, sterilizer loads and their indicators, and where each set
 * went. A set from a failed load, an unread one that needs its biological result, or past its
 * date does not leave.
 */
@Injectable()
export class SterilizationService {
  constructor(private readonly quality: QualityService) {}

  private async set(tx: TenantTx, id: string): Promise<InstrumentSet> {
    const s = await tx.clinicInstrumentSet.findUnique({ where: { id }, include: { load: true } });
    if (!s) throw new NotFoundException({ code: 'SET_NOT_FOUND' });
    return s;
  }

  private async duplicate<T>(code: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code });
      throw err;
    }
  }

  // ---------- Sets ----------

  async sets(tx: TenantTx, ctx: Ctx) {
    const today = await companyDay(tx, ctx.tenantId);
    const rows = await tx.clinicInstrumentSet.findMany({
      include: {
        load: true,
        setUses: { where: { closedAt: null, usedAt: null }, include: useInclude },
      },
      orderBy: { code: 'asc' },
    });
    return rows.map((s) => {
      const use = s.setUses[0];
      const o = use?.operation;
      return {
        ...setView(s, today),
        /** Where it is now, so that it can be closed from here. */
        use: use
          ? {
              id: use.id,
              ward: use.ward,
              patient: o?.admission.patient.name ?? null,
              fileNo: o?.admission.patient.fileNo ?? null,
            }
          : null,
      };
    });
  }

  /** The set and every place it went: the way from an instrument to the patients. */
  async history(tx: TenantTx, ctx: Ctx, id: string) {
    const s = await this.set(tx, id);
    const uses = await tx.clinicSetUse.findMany({
      where: { setId: id },
      include: useInclude,
      orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
    });
    const loads = await tx.clinicLoadSet.findMany({
      where: { setId: id },
      include: { load: { include: { sterilizer: { select: { name: true } } } } },
    });
    await audit(tx, ctx, 'cssd.set_view', 'clinic_instrument_set', id);
    return {
      ...setView(s, await companyDay(tx, ctx.tenantId)),
      uses: await this.uses(tx, uses),
      loads: loads
        .map((l) => loadView(l.load))
        .sort((a, b) => b.date.localeCompare(a.date) || b.cycleNo - a.cycleNo),
    };
  }

  async addSet(
    tx: TenantTx,
    ctx: Ctx,
    input: SetInput & { code: string; name: string; contents: string; sterileDays: number },
  ) {
    const row = await this.duplicate('SET_EXISTS', () =>
      tx.clinicInstrumentSet.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      }),
    );
    await audit(tx, ctx, 'cssd.set_add', 'clinic_instrument_set', row.id);
    return row;
  }

  async updateSet(tx: TenantTx, ctx: Ctx, id: string, input: SetInput): Promise<void> {
    await lockSterilization(tx, ctx);
    const s = await this.set(tx, id);
    if (input.isActive === false && ['in_load', 'issued', 'used'].includes(s.state)) {
      throw new ConflictException({ code: 'SET_STATE' });
    }
    await this.duplicate('SET_EXISTS', () =>
      tx.clinicInstrumentSet.update({ where: { id }, data: input }),
    );
    await audit(tx, ctx, 'cssd.set_update', 'clinic_instrument_set', id);
  }

  /** Received back dirty, washed, packed: each only from the step before it. */
  async step(tx: TenantTx, ctx: Ctx, id: string, to: 'dirty' | 'washed' | 'packed') {
    await lockSterilization(tx, ctx);
    const s = await this.set(tx, id);
    const from = { dirty: ['used', 'sterile'], washed: ['dirty'], packed: ['washed'] }[to];
    if (!from.includes(s.state)) throw new ConflictException({ code: 'SET_STATE' });
    if (to === 'dirty') {
      await tx.clinicSetUse.updateMany({
        where: { setId: id, closedAt: null },
        data: { closedAt: new Date(), closedBy: ctx.userId },
      });
    }
    await tx.clinicInstrumentSet.update({
      where: { id },
      data: { state: to, ...(to === 'dirty' ? { loadId: null, sterileUntil: null } : {}) },
    });
    await audit(tx, ctx, `cssd.${to}`, 'clinic_instrument_set', id);
  }

  // ---------- Sterilizers and loads ----------

  async sterilizers(tx: TenantTx) {
    const rows = await tx.clinicSterilizer.findMany({ orderBy: { name: 'asc' } });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      place: r.place,
      biologicalRequired: r.biologicalRequired,
      isActive: r.isActive,
    }));
  }

  async addSterilizer(tx: TenantTx, ctx: Ctx, input: SterilizerInput & { name: string }) {
    const row = await this.duplicate('STERILIZER_EXISTS', () =>
      tx.clinicSterilizer.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      }),
    );
    await audit(tx, ctx, 'cssd.sterilizer_add', 'clinic_sterilizer', row.id);
    return row;
  }

  async updateSterilizer(tx: TenantTx, ctx: Ctx, id: string, input: SterilizerInput) {
    await lockSterilization(tx, ctx);
    if (!(await tx.clinicSterilizer.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'STERILIZER_NOT_FOUND' });
    }
    await this.duplicate('STERILIZER_EXISTS', () =>
      tx.clinicSterilizer.update({ where: { id }, data: input }),
    );
    await audit(tx, ctx, 'cssd.sterilizer_update', 'clinic_sterilizer', id);
  }

  async loads(tx: TenantTx) {
    const rows = await tx.clinicSterilizationLoad.findMany({
      include: { sterilizer: { select: { name: true } } },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });
    return rows.map(loadView);
  }

  async createLoad(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      sterilizerId: string;
      cycleNo?: number;
      programme: string;
      setIds: string[];
      biologicalRequired?: boolean;
    },
  ) {
    await lockSterilization(tx, ctx);
    const sterilizer = await tx.clinicSterilizer.findUnique({
      where: { id: input.sterilizerId },
    });
    if (!sterilizer?.isActive) throw new ConflictException({ code: 'STERILIZER_STOPPED' });
    const ids = [...new Set(input.setIds)];
    const ready = await tx.clinicInstrumentSet.count({
      where: { id: { in: ids }, state: 'packed', isActive: true },
    });
    if (ready !== ids.length) throw new ConflictException({ code: 'SET_STATE' });
    const last = await tx.clinicSterilizationLoad.aggregate({
      where: { sterilizerId: sterilizer.id },
      _max: { cycleNo: true },
    });
    const row = await this.duplicate('CYCLE_EXISTS', async () =>
      tx.clinicSterilizationLoad.create({
        data: {
          tenantId: ctx.tenantId,
          sterilizerId: sterilizer.id,
          cycleNo: input.cycleNo ?? (last._max.cycleNo ?? 0) + 1,
          date: toDate(await companyDay(tx, ctx.tenantId)),
          createdAt: new Date(),
          programme: input.programme,
          // A load may ask for more than its sterilizer does, never for less.
          biologicalRequired: sterilizer.biologicalRequired || Boolean(input.biologicalRequired),
          operatorId: ctx.userId,
        },
        select: { id: true },
      }),
    );
    await tx.clinicLoadSet.createMany({
      data: ids.map((setId) => ({ tenantId: ctx.tenantId, loadId: row.id, setId })),
    });
    await tx.clinicInstrumentSet.updateMany({
      where: { id: { in: ids } },
      data: { state: 'in_load', loadId: row.id },
    });
    await audit(tx, ctx, 'cssd.load', 'clinic_sterilization_load', row.id);
    return row;
  }

  private async findLoad(tx: TenantTx, id: string): Promise<Load> {
    const l = await tx.clinicSterilizationLoad.findUnique({ where: { id } });
    if (!l) throw new NotFoundException({ code: 'LOAD_NOT_FOUND' });
    return l;
  }

  /** The cycle's readings and its physical and chemical indicators. */
  async result(tx: TenantTx, ctx: Ctx, id: string, input: LoadResult): Promise<void> {
    await lockSterilization(tx, ctx);
    const load = await this.findLoad(tx, id);
    if (load.resultAt || load.status !== 'running') {
      throw new ConflictException({ code: 'LOAD_STATE' });
    }
    const passed = input.physicalPass && input.chemicalPass;
    // A stopped sterilizer may still have a failure written, never a pass.
    if (
      passed &&
      !(await tx.clinicSterilizer.count({ where: { id: load.sterilizerId, isActive: true } }))
    ) {
      throw new ConflictException({ code: 'STERILIZER_STOPPED' });
    }
    await tx.clinicSterilizationLoad.update({
      where: { id },
      data: {
        ...input,
        status: passed ? 'passed' : 'failed',
        resultBy: ctx.userId,
        resultAt: new Date(),
      },
    });
    if (passed) {
      const today = await companyDay(tx, ctx.tenantId);
      const sets = await tx.clinicInstrumentSet.findMany({ where: { loadId: id } });
      for (const s of sets) {
        await tx.clinicInstrumentSet.update({
          where: { id: s.id },
          data: { state: 'sterile', sterileUntil: toDate(addDays(today, s.sterileDays)) },
        });
      }
    } else {
      await this.recall(tx, id);
    }
    await audit(tx, ctx, 'cssd.result', 'clinic_sterilization_load', id, { passed });
  }

  /** A failed biological indicator recalls the load and stops its sterilizer. */
  async biological(tx: TenantTx, ctx: Ctx, id: string, pass: boolean): Promise<void> {
    await lockSterilization(tx, ctx);
    const load = await this.findLoad(tx, id);
    if (load.biologicalPass !== null) throw new ConflictException({ code: 'LOAD_STATE' });
    await tx.clinicSterilizationLoad.update({
      where: { id },
      data: {
        biologicalPass: pass,
        biologicalBy: ctx.userId,
        biologicalAt: new Date(),
        ...(pass ? {} : { status: 'failed' }),
      },
    });
    if (!pass) {
      await this.recall(tx, id);
      // Nothing run on it since the last pass is proven either.
      for (const other of await this.unproven(tx, load, new Date())) {
        await tx.clinicSterilizationLoad.update({
          where: { id: other.id },
          data: { status: 'failed' },
        });
        await this.recall(tx, other.id);
        await audit(tx, ctx, 'cssd.recall', 'clinic_sterilization_load', other.id, { from: id });
      }
      await tx.clinicSterilizer.update({
        where: { id: load.sterilizerId },
        data: { isActive: false },
      });
    }
    await audit(tx, ctx, 'cssd.biological', 'clinic_sterilization_load', id, { pass });
  }

  /**
   * Loads of the same sterilizer, run after its last passed biological indicator before this
   * one and up to `until`, that have no reading of their own.
   */
  private async unproven(tx: TenantTx, load: Load, until: Date) {
    const last = await tx.clinicSterilizationLoad.findFirst({
      where: {
        sterilizerId: load.sterilizerId,
        biologicalPass: true,
        createdAt: { lt: load.createdAt },
      },
      orderBy: { createdAt: 'desc' },
    });
    return tx.clinicSterilizationLoad.findMany({
      where: {
        id: { not: load.id },
        sterilizerId: load.sterilizerId,
        biologicalPass: null,
        createdAt: { lte: until, ...(last ? { gt: last.createdAt } : {}) },
      },
      include: { sterilizer: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Those still on the shelf or in the machine go back to be processed again. */
  private async recall(tx: TenantTx, loadId: string): Promise<void> {
    await tx.clinicInstrumentSet.updateMany({
      where: { loadId, state: { in: ['in_load', 'sterile'] } },
      data: { state: 'dirty', loadId: null, sterileUntil: null },
    });
  }

  /** The load with its sets and, for a failed one, everywhere they went. */
  async load(tx: TenantTx, ctx: Ctx, id: string, records: boolean) {
    const l = await tx.clinicSterilizationLoad.findUnique({
      where: { id },
      include: {
        sterilizer: { select: { name: true } },
        loadSets: { include: { set: { include: { load: true } } } },
      },
    });
    if (!l) throw new NotFoundException({ code: 'LOAD_NOT_FOUND' });
    const recalled =
      l.biologicalPass === false && l.biologicalAt
        ? (await this.unproven(tx, l, l.biologicalAt)).filter((x) => x.status === 'failed')
        : [];
    const uses = await tx.clinicSetUse.findMany({
      where: { loadId: { in: [id, ...recalled.map((x) => x.id)] } },
      include: useInclude,
      orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
    });
    const name = await names(tx, [l.operatorId, l.resultBy, l.biologicalBy]);
    const today = await companyDay(tx, ctx.tenantId);
    await audit(tx, ctx, 'cssd.load_view', 'clinic_sterilization_load', id);
    return {
      ...loadView(l),
      operator: name(l.operatorId),
      temperature: l.temperature?.toFixed() ?? null,
      minutes: l.minutes,
      pressureKpa: l.pressureKpa,
      physicalPass: l.physicalPass,
      chemicalPass: l.chemicalPass,
      resultBy: name(l.resultBy),
      resultAt: l.resultAt?.toISOString() ?? null,
      biologicalBy: name(l.biologicalBy),
      biologicalAt: l.biologicalAt?.toISOString() ?? null,
      /** Failed only because another load of the same sterilizer did. */
      recalledByOther:
        l.status === 'failed' &&
        l.biologicalPass !== false &&
        l.physicalPass !== false &&
        l.chemicalPass !== false,
      recalled: recalled.map(loadView),
      sets: l.loadSets
        .map((x) => setView(x.set, today))
        .sort((a, b) => a.code.localeCompare(b.code)),
      uses: await this.uses(tx, uses, records),
    };
  }

  // ---------- Issue and use ----------

  /** The operation is named only to who reads medical files; the patient always, for a recall. */
  private async uses(tx: TenantTx, rows: Use[], records = false) {
    const name = await names(
      tx,
      rows.flatMap((u) => [u.issuedBy, u.usedBy]),
    );
    return rows.map((u) => ({
      id: u.id,
      setId: u.setId,
      set: u.set.code,
      cycle: u.load.cycleNo,
      failed: u.load.status === 'failed',
      ward: u.ward,
      operation: u.operation && {
        id: u.operation.id,
        date: fmt(u.operation.date),
        name: records ? u.operation.name : null,
        patient: u.operation.admission.patient.name,
        fileNo: u.operation.admission.patient.fileNo,
      },
      issuedAt: u.issuedAt.toISOString(),
      issuedBy: name(u.issuedBy),
      usedAt: u.usedAt?.toISOString() ?? null,
      usedBy: name(u.usedBy),
      returnedUnused: u.returnedUnused,
      open: u.closedAt === null,
    }));
  }

  /** The operations a set can be sent to. */
  async operations(tx: TenantTx, ctx: Ctx) {
    const today = await companyDay(tx, ctx.tenantId);
    const rows = await tx.clinicOperation.findMany({
      where: { status: { in: ['scheduled', 'in_progress'] }, date: { gte: toDate(today) } },
      include: {
        room: { select: { name: true } },
        admission: { select: { patient: { select: { name: true, fileNo: true } } } },
      },
      orderBy: [{ date: 'asc' }, { startMinute: 'asc' }],
      take: 200,
    });
    return rows.map((o) => ({
      id: o.id,
      date: fmt(o.date),
      startMinute: o.startMinute,
      room: o.room?.name ?? null,
      patient: o.admission.patient.name,
      fileNo: o.admission.patient.fileNo,
    }));
  }

  async forOperation(tx: TenantTx, ctx: Ctx, operationId: string) {
    const rows = await tx.clinicSetUse.findMany({
      where: { operationId },
      include: useInclude,
      orderBy: [{ issuedAt: 'asc' }, { id: 'asc' }],
    });
    const today = await companyDay(tx, ctx.tenantId);
    const views = await this.uses(tx, rows);
    return views.map((v, i) => ({
      ...v,
      name: rows[i]!.set.name,
      /** Why it must not be opened, though it is out. */
      problem: v.open && !v.usedAt ? notSterile(rows[i]!.set, today) : null,
    }));
  }

  async issue(tx: TenantTx, ctx: Ctx, setId: string, to: { operationId?: string; ward?: string }) {
    if (Boolean(to.operationId) === Boolean(to.ward)) {
      throw new BadRequestException({ code: 'ISSUE_TARGET' });
    }
    await lockSterilization(tx, ctx);
    const s = await this.set(tx, setId);
    if (s.state !== 'sterile' || !s.isActive) {
      throw new ConflictException({ code: 'SET_NOT_STERILE' });
    }
    const why = notSterile(s, await companyDay(tx, ctx.tenantId));
    if (why) throw new ConflictException({ code: why });
    if (to.operationId) {
      const o = await tx.clinicOperation.findUnique({ where: { id: to.operationId } });
      if (!o) throw new NotFoundException({ code: 'OPERATION_NOT_FOUND' });
      if (o.status !== 'scheduled' && o.status !== 'in_progress') {
        throw new ConflictException({ code: 'OPERATION_CLOSED' });
      }
    }
    await tx.clinicSetUse.create({
      data: {
        tenantId: ctx.tenantId,
        setId,
        loadId: s.loadId!,
        operationId: to.operationId ?? null,
        ward: to.ward ?? null,
        issuedBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.clinicInstrumentSet.update({ where: { id: setId }, data: { state: 'issued' } });
    await audit(tx, ctx, 'cssd.issue', 'clinic_instrument_set', setId);
  }

  private async openUse(tx: TenantTx, ctx: Ctx, id: string) {
    await lockSterilization(tx, ctx);
    const u = await tx.clinicSetUse.findUnique({ where: { id } });
    if (!u) throw new NotFoundException({ code: 'SET_USE_NOT_FOUND' });
    const s = await this.set(tx, u.setId);
    if (u.closedAt || u.usedAt || s.state !== 'issued') {
      throw new ConflictException({ code: 'SET_STATE' });
    }
    return { u, s };
  }

  /**
   * A set opened on a patient. One whose load has failed is refused; if it was opened anyway
   * that is written only with `exposure`, and opens an incident for the quality officer.
   */
  async used(tx: TenantTx, ctx: Ctx, useId: string, exposure = false): Promise<void> {
    const { u, s } = await this.openUse(tx, ctx, useId);
    const o = u.operationId
      ? await tx.clinicOperation.findUnique({
          where: { id: u.operationId },
          include: { admission: { select: { branchId: true, patientId: true } } },
        })
      : null;
    if (o?.status === 'cancelled') throw new ConflictException({ code: 'OPERATION_CLOSED' });
    const failed = s.load?.status === 'failed';
    if (failed && !exposure) throw new ConflictException({ code: 'SET_RECALLED' });
    let incidentId: string | undefined;
    if (failed) {
      // A ward has no branch of its own: the company's first takes its report.
      const branchId =
        o?.admission.branchId ??
        (
          await tx.branch.findFirstOrThrow({
            where: { isActive: true },
            orderBy: { createdAt: 'asc' },
          })
        ).id;
      const now = await companyNow(tx, ctx.tenantId);
      incidentId = (
        await this.quality.report(tx, ctx, {
          branchId,
          date: now.date,
          minute: now.minute,
          place: u.ward ?? 'غرفة العمليات',
          type: 'equipment',
          severity: 'moderate',
          patientId: o?.admission.patientId,
          description: `فُتح طقم الأدوات ${s.code} من دورة تعقيم فاشلة رقم ${s.load!.cycleNo}.`,
        })
      ).id;
    }
    await tx.clinicSetUse.update({
      where: { id: useId },
      data: { usedAt: new Date(), usedBy: ctx.userId },
    });
    await tx.clinicInstrumentSet.update({ where: { id: u.setId }, data: { state: 'used' } });
    await audit(tx, ctx, 'cssd.used', 'clinic_instrument_set', u.setId, { incidentId });
  }

  /** Back unopened: to the shelf, unless its load has failed meanwhile. */
  async returnUnused(tx: TenantTx, ctx: Ctx, useId: string): Promise<void> {
    const { u, s } = await this.openUse(tx, ctx, useId);
    await tx.clinicSetUse.update({
      where: { id: useId },
      data: { returnedUnused: true, closedAt: new Date(), closedBy: ctx.userId },
    });
    await tx.clinicInstrumentSet.update({ where: { id: u.setId }, data: backUnopened(s.load) });
    await audit(tx, ctx, 'cssd.return', 'clinic_instrument_set', u.setId);
  }
}

const useInclude = {
  set: { include: { load: true } },
  load: true,
  operation: {
    include: { admission: { select: { patient: { select: { name: true, fileNo: true } } } } },
  },
} satisfies Prisma.ClinicSetUseInclude;
type Use = Prisma.ClinicSetUseGetPayload<{ include: typeof useInclude }>;
