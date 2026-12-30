import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { isZero, roundToCurrency } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { StockService } from '../inventory/stock.service.js';
import { controlAccount, costAdjustmentLines } from '../sales/posting.js';
import { audit, companyDay, isDuplicate, type Ctx, expectNotMerged } from './common.js';
import { LabService } from './lab.service.js';
import { names } from './stay.service.js';
import {
  CHILD_YEARS,
  doseState,
  dueDate,
  pastChildhood,
  tooClose,
  type DoseRule,
  type Given,
} from './vaccine-dates.js';

const SOURCE = 'clinic.immunizations';
const MEMO = 'تطعيمات';
/** A dose this close to its date is already worth a call. */
const CALL_AHEAD_DAYS = 7;

export interface VaccineInput {
  name: string;
  itemId?: string | null;
  isActive?: boolean;
  doses: DoseRule[];
}

export interface DoseInput {
  id: string;
  vaccineId: string;
  doseNo: number;
  givenOn: string;
  lotNo?: string | null;
  expiry?: string | null;
  site?: string | null;
  givenBy: string;
  here: boolean;
  outsidePlace?: string | null;
  note?: string | null;
  allergyAck?: boolean;
  earlyAck?: boolean;
  expiredAck?: boolean;
  warehouseId?: string;
  bill?: { appointmentId: string; serviceId: string };
}

export interface Correction {
  reason: string;
  givenOn?: string;
  lotNo?: string | null;
  expiry?: string | null;
  site?: string | null;
  givenBy?: string;
  outsidePlace?: string | null;
  note?: string | null;
  earlyAck?: boolean;
  expiredAck?: boolean;
}

const day = (d: Date | null) => (d ? fmt(d) : null);

const activeDoses = {
  doses: { where: { isActive: true }, orderBy: { doseNo: 'asc' } },
} satisfies Prisma.ClinicVaccineInclude;

/**
 * The vaccine schedule the facility keeps, and what each patient was given. A record is never
 * deleted: a correction keeps what was there before, and one entered by mistake is voided.
 */
@Injectable()
export class ImmunizationsService {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
    private readonly lab: LabService,
  ) {}

  async vaccines(tx: TenantTx) {
    const rows = await tx.clinicVaccine.findMany({
      include: { ...activeDoses, item: { select: { nameAr: true } } },
      orderBy: { name: 'asc' },
    });
    return rows.map((v) => ({
      id: v.id,
      name: v.name,
      itemId: v.itemId,
      item: v.item?.nameAr ?? null,
      isActive: v.isActive,
      doses: v.doses.map((d) => ({
        doseNo: d.doseNo,
        dueAge: d.dueAge,
        dueUnit: d.dueUnit,
        minIntervalDays: d.minIntervalDays,
      })),
    }));
  }

  items(tx: TenantTx, q: string) {
    const contains = { contains: q, mode: 'insensitive' } as const;
    return tx.item.findMany({
      where: { isStocked: true, isActive: true, OR: [{ nameAr: contains }, { sku: contains }] },
      select: { id: true, nameAr: true },
      orderBy: { nameAr: 'asc' },
      take: 20,
    });
  }

  async saveVaccine(tx: TenantTx, ctx: Ctx, id: string | null, input: VaccineInput) {
    const { doses, ...fields } = input;
    if (fields.itemId) {
      const stocked = await tx.item.count({ where: { id: fields.itemId, isStocked: true } });
      if (!stocked) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    }
    if (id && !(await tx.clinicVaccine.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'VACCINE_NOT_FOUND' });
    }
    let vaccineId: string;
    try {
      const row = id
        ? await tx.clinicVaccine.update({ where: { id }, data: fields, select: { id: true } })
        : await tx.clinicVaccine.create({
            data: { ...fields, tenantId: ctx.tenantId },
            select: { id: true },
          });
      vaccineId = row.id;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'VACCINE_EXISTS' });
      throw err;
    }
    for (const d of doses) {
      const values = { ...d, isActive: true };
      await tx.clinicVaccineDose.upsert({
        where: {
          tenantId_vaccineId_doseNo: { tenantId: ctx.tenantId, vaccineId, doseNo: d.doseNo },
        },
        create: { ...values, tenantId: ctx.tenantId, vaccineId },
        update: values,
      });
    }
    await tx.clinicVaccineDose.updateMany({
      where: { vaccineId, doseNo: { notIn: doses.map((d) => d.doseNo) } },
      data: { isActive: false },
    });
    await audit(tx, ctx, 'vaccine.save', 'clinic_vaccine', vaccineId);
    return { id: vaccineId };
  }

  private async patient(tx: TenantTx, id: string) {
    await expectNotMerged(tx, id);
    const p = await tx.clinicPatient.findUnique({
      where: { id },
      select: { id: true, name: true, fileNo: true, birthDate: true, allergies: true },
    });
    if (!p) throw new NotFoundException({ code: 'PATIENT_NOT_FOUND' });
    return p;
  }

  /** The record of one patient with the doses the schedule still expects. */
  async file(tx: TenantTx, ctx: Ctx, patientId: string) {
    const p = await this.patient(tx, patientId);
    const today = await companyDay(tx, ctx.tenantId);
    const rows = await tx.clinicImmunization.findMany({
      where: { patientId },
      include: {
        vaccine: { select: { name: true } },
        history: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
      orderBy: [{ givenOn: 'asc' }, { createdAt: 'asc' }],
    });
    const name = await names(tx, [
      ...rows.map((r) => r.voidedBy),
      ...rows.flatMap((r) => r.history.map((h) => h.createdBy)),
    ]);
    const birth = day(p.birthDate);
    const vaccines = await tx.clinicVaccine.findMany({
      where: { isActive: true },
      include: activeDoses,
      orderBy: { name: 'asc' },
    });
    const schedule = vaccines.flatMap((v) => {
      const given = rows
        .filter((r) => r.vaccineId === v.id && !r.voidedAt)
        .map((r) => ({ doseNo: r.doseNo, givenOn: fmt(r.givenOn) }));
      return v.doses.map((d) => {
        const done = given.find((g) => g.doseNo === d.doseNo);
        const date = birth && !pastChildhood(birth, d, today) ? dueDate(birth, d, given) : null;
        return {
          vaccineId: v.id,
          vaccine: v.name,
          doseNo: d.doseNo,
          dueDate: date,
          givenOn: done?.givenOn ?? null,
          state: done ? 'given' : date ? doseState(date, today) : null,
        };
      });
    });
    await audit(tx, ctx, 'immunization.view', 'clinic_patient', patientId);
    return {
      today,
      patient: { name: p.name, fileNo: p.fileNo, birthDate: birth, allergies: p.allergies },
      schedule,
      records: rows.map((r) => ({
        id: r.id,
        vaccineId: r.vaccineId,
        vaccine: r.vaccine.name,
        doseNo: r.doseNo,
        givenOn: fmt(r.givenOn),
        lotNo: r.lotNo,
        expiry: day(r.expiry),
        site: r.site,
        givenBy: r.givenBy,
        here: r.here,
        outsidePlace: r.outsidePlace,
        note: r.note,
        allergyAck: r.allergyAck,
        earlyAck: r.earlyAck,
        expiredAck: r.expiredAck,
        fromStock: r.warehouseId !== null,
        billed: r.bookingId !== null,
        voided: r.voidedAt
          ? { at: r.voidedAt.toISOString(), by: name(r.voidedBy), reason: r.voidReason }
          : null,
        history: r.history.map((h) => ({
          at: h.createdAt.toISOString(),
          by: name(h.createdBy),
          reason: h.reason,
          before: h.before,
        })),
      })),
    };
  }

  /** What giving this vaccine can take from the shelf, and what it can be billed on. */
  async options(tx: TenantTx, ctx: Ctx, patientId: string, vaccineId: string) {
    const vaccine = await tx.clinicVaccine.findUnique({
      where: { id: vaccineId },
      include: { item: { select: { tracking: true } } },
    });
    if (!vaccine) throw new NotFoundException({ code: 'VACCINE_NOT_FOUND' });
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const warehouses = vaccine.itemId
      ? await tx.warehouse.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true },
          orderBy: { createdAt: 'asc' },
        })
      : [];
    const lots =
      vaccine.itemId && vaccine.item!.tracking !== 'none'
        ? await tx.$queryRaw<
            { warehouseId: string; lotCode: string; expiry: Date | null; qty: string }[]
          >`
            SELECT m.warehouse_id AS "warehouseId", m.lot_code AS "lotCode",
                   (SELECT max(e.expiry_date) FROM stock_moves e
                     WHERE e.item_id = m.item_id AND e.lot_code = m.lot_code) AS expiry,
                   sum(m.qty)::text AS qty
              FROM stock_moves m
             WHERE m.tenant_id = ${ctx.tenantId}::uuid AND m.item_id = ${vaccine.itemId}::uuid
               AND m.lot_code IS NOT NULL
             GROUP BY m.item_id, m.warehouse_id, m.lot_code
            HAVING sum(m.qty) > 0
             ORDER BY 3 NULLS LAST, 2`
        : [];
    const visits = await tx.booking.findMany({
      where: { patientId, date: today, status: { in: ['arrived', 'in_room'] } },
      select: { id: true, provider: { select: { name: true } } },
    });
    const services = await tx.clinicTest.findMany({
      where: { kind: 'service', isActive: true },
      select: { id: true, name: true, price: true },
      orderBy: { name: 'asc' },
    });
    return {
      fromStock: vaccine.itemId !== null,
      tracked: vaccine.item !== null && vaccine.item.tracking !== 'none',
      warehouses,
      lots: lots.map((l) => ({ ...l, expiry: day(l.expiry) })),
      visits: visits.map((v) => ({ id: v.id, doctor: v.provider.name })),
      services: services.map((s) => ({ id: s.id, name: s.name, price: s.price.toFixed() })),
    };
  }

  /** What has to be acknowledged before a dose is written down. */
  private async expectAcks(
    tx: TenantTx,
    at: { patientId: string; vaccineId: string; doseNo: number; givenOn: string },
    expiry: string | null,
    acks: { earlyAck?: boolean; expiredAck?: boolean },
    birth: string | null,
  ) {
    const rules = await tx.clinicVaccineDose.findMany({
      where: {
        vaccineId: at.vaccineId,
        doseNo: { in: [at.doseNo, at.doseNo + 1] },
        isActive: true,
      },
    });
    const near: Given[] = (
      await tx.clinicImmunization.findMany({
        where: {
          patientId: at.patientId,
          vaccineId: at.vaccineId,
          doseNo: { in: [at.doseNo - 1, at.doseNo + 1] },
          voidedAt: null,
        },
      })
    ).map((g) => ({ doseNo: g.doseNo, givenOn: fmt(g.givenOn) }));
    const early = tooClose(at, rules, near, birth);
    if (early && !acks.earlyAck) throw new ConflictException({ code: 'VACCINE_TOO_EARLY' });
    const expired = expiry !== null && expiry < at.givenOn;
    if (expired && !acks.expiredAck) throw new ConflictException({ code: 'VACCINE_EXPIRED_LOT' });
    return { earlyAck: early, expiredAck: expired };
  }

  private async expectDay(tx: TenantTx, ctx: Ctx, givenOn: string, birth: string | null) {
    if (givenOn > (await companyDay(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'DATE_IN_FUTURE' });
    }
    if (birth && givenOn < birth) throw new BadRequestException({ code: 'DATE_BEFORE_BIRTH' });
  }

  private async currency(tx: TenantTx, tenantId: string) {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  async record(tx: TenantTx, ctx: Ctx, patientId: string, input: DoseInput) {
    // Two presses for one patient are taken one after the other.
    await tx.$executeRaw`SELECT 1 FROM clinic_patients WHERE id = ${patientId}::uuid FOR UPDATE`;
    const p = await this.patient(tx, patientId);
    const earlier = await tx.clinicImmunization.findUnique({ where: { id: input.id } });
    if (earlier) {
      const same =
        earlier.patientId === patientId &&
        earlier.vaccineId === input.vaccineId &&
        earlier.doseNo === input.doseNo;
      if (!same) throw new ConflictException({ code: 'VACCINE_DOSE_RECORDED' });
      return { id: earlier.id };
    }
    const vaccine = await tx.clinicVaccine.findFirst({
      where: { id: input.vaccineId, isActive: true },
      include: { item: true },
    });
    if (!vaccine) throw new BadRequestException({ code: 'VACCINE_NOT_FOUND' });
    const taken = await tx.clinicImmunization.count({
      where: { patientId, vaccineId: vaccine.id, doseNo: input.doseNo, voidedAt: null },
    });
    if (taken) throw new ConflictException({ code: 'VACCINE_DOSE_RECORDED' });
    const birth = day(p.birthDate);
    await this.expectDay(tx, ctx, input.givenOn, birth);
    if (p.allergies && !input.allergyAck) {
      throw new ConflictException({ code: 'ALLERGY_ACK_REQUIRED' });
    }
    const item = input.here ? vaccine.item : null;
    let warehouse = null;
    const lotNo = input.lotNo ?? null;
    let expiry = input.expiry ?? null;
    if (item) {
      warehouse = await tx.warehouse.findFirst({
        where: { id: input.warehouseId ?? '00000000-0000-0000-0000-000000000000', isActive: true },
      });
      if (!warehouse) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
      if (item.tracking !== 'none' && lotNo) {
        const lot = await tx.stockMove.findFirst({
          where: { itemId: item.id, lotCode: lotNo, expiryDate: { not: null } },
          select: { expiryDate: true },
        });
        expiry = day(lot?.expiryDate ?? null) ?? expiry;
        // The store never hands out an expired lot, acknowledged or not.
        if (expiry && expiry < input.givenOn) {
          throw new ConflictException({ code: 'LOT_EXPIRED' });
        }
      }
    }
    const acks = await this.expectAcks(
      tx,
      { patientId, vaccineId: vaccine.id, doseNo: input.doseNo, givenOn: input.givenOn },
      expiry,
      input,
      birth,
    );
    let bookingId: string | null = null;
    if (input.bill) {
      const visit = await tx.booking.count({
        where: { id: input.bill.appointmentId, patientId },
      });
      if (!input.here || !visit) {
        throw new BadRequestException({ code: 'APPOINTMENT_NOT_FOUND' });
      }
      await this.lab.recordServices(tx, ctx, input.bill.appointmentId, [input.bill.serviceId]);
      bookingId = input.bill.appointmentId;
    }
    const currency = await this.currency(tx, ctx.tenantId);
    await tx.clinicImmunization.create({
      data: {
        id: input.id,
        tenantId: ctx.tenantId,
        patientId,
        vaccineId: vaccine.id,
        doseNo: input.doseNo,
        givenOn: toDate(input.givenOn),
        lotNo,
        expiry: expiry ? toDate(expiry) : null,
        site: input.site ?? null,
        givenBy: input.givenBy,
        here: input.here,
        outsidePlace: input.here ? null : (input.outsidePlace ?? null),
        note: input.note ?? null,
        allergyAck: !!p.allergies,
        ...acks,
        itemId: item?.id ?? null,
        warehouseId: warehouse?.id ?? null,
        bookingId,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (item && warehouse) {
      const date = toDate(await companyDay(tx, ctx.tenantId));
      const r = await this.stock.issue(tx, ctx, {
        kind: 'internal_use',
        itemId: item.id,
        warehouseId: warehouse.id,
        date,
        sourceType: SOURCE,
        sourceId: input.id,
        qty: '1',
        // An untracked item takes no lot: the number stays on the dose record alone.
        lotCode: item.tracking === 'none' ? undefined : (lotNo ?? undefined),
        idempotencyKey: `clinic:imm:${input.id}:out`,
      });
      await tx.clinicImmunization.update({ where: { id: input.id }, data: { cost: r.totalCost } });
      const cost = roundToCurrency(r.totalCost, currency);
      if (!isZero(cost)) {
        const sales = await tx.salesSettings.findUnique({
          where: { tenantId: ctx.tenantId },
          select: { cogsAccountId: true },
        });
        if (!sales) throw new ConflictException({ code: 'SALES_SETTINGS_MISSING' });
        await this.journal.postSystemEntry(tx, ctx, {
          date,
          branchId: warehouse.branchId,
          sourceType: SOURCE,
          sourceId: input.id,
          memo: MEMO,
          lines: [
            { accountId: sales.cogsAccountId, debit: cost },
            { accountId: await controlAccount(tx, 'inventory'), credit: cost },
          ],
        });
      }
    }
    // On the record alone: the audit log must not tie a stock move to a patient.
    await audit(tx, ctx, 'immunization.record', 'clinic_immunization', input.id);
    return { id: input.id };
  }

  private async standing(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_immunizations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.clinicImmunization.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'IMMUNIZATION_NOT_FOUND' });
    if (r.voidedAt) throw new ConflictException({ code: 'IMMUNIZATION_VOIDED' });
    return r;
  }

  async correct(tx: TenantTx, ctx: Ctx, id: string, input: Correction): Promise<void> {
    const r = await this.standing(tx, id);
    const { reason, earlyAck, expiredAck, ...changes } = input;
    // The lot that left the shelf is what stock says: a wrong one is voided and entered again.
    if (r.warehouseId && (changes.lotNo !== undefined || changes.expiry !== undefined)) {
      throw new ConflictException({ code: 'IMMUNIZATION_LOT_FIXED' });
    }
    const p = await this.patient(tx, r.patientId);
    const birth = day(p.birthDate);
    const givenOn = changes.givenOn ?? fmt(r.givenOn);
    await this.expectDay(tx, ctx, givenOn, birth);
    const expiry = changes.expiry === undefined ? day(r.expiry) : changes.expiry;
    // A correction elsewhere asks nothing again.
    const moved = givenOn !== fmt(r.givenOn) || expiry !== day(r.expiry);
    const acks = moved
      ? await this.expectAcks(
          tx,
          { patientId: r.patientId, vaccineId: r.vaccineId, doseNo: r.doseNo, givenOn },
          expiry,
          { earlyAck: earlyAck || r.earlyAck, expiredAck: expiredAck || r.expiredAck },
          birth,
        )
      : {};
    await tx.clinicImmunizationHistory.create({
      data: {
        tenantId: ctx.tenantId,
        immunizationId: id,
        reason,
        createdBy: ctx.userId,
        before: {
          givenOn: fmt(r.givenOn),
          lotNo: r.lotNo,
          expiry: day(r.expiry),
          site: r.site,
          givenBy: r.givenBy,
          outsidePlace: r.outsidePlace,
          note: r.note,
        },
      },
      select: { id: true },
    });
    await tx.clinicImmunization.update({
      where: { id },
      data: {
        ...changes,
        ...acks,
        givenOn: toDate(givenOn),
        expiry: expiry ? toDate(expiry) : null,
      },
    });
    await audit(tx, ctx, 'immunization.correct', 'clinic_immunization', id);
  }

  /** Entered by mistake: the record stays, marked, and what left the shelf goes back. */
  async void(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    const r = await this.standing(tx, id);
    await tx.clinicImmunization.update({
      where: { id },
      data: { voidedAt: new Date(), voidedBy: ctx.userId, voidReason: reason },
    });
    if (r.warehouseId) {
      const date = toDate(await companyDay(tx, ctx.tenantId));
      const currency = await this.currency(tx, ctx.tenantId);
      const { tracking } = await tx.item.findUniqueOrThrow({
        where: { id: r.itemId! },
        select: { tracking: true },
      });
      const back = await this.stock.receive(tx, ctx, {
        kind: 'return_in',
        itemId: r.itemId!,
        warehouseId: r.warehouseId,
        date,
        sourceType: SOURCE,
        sourceId: id,
        qty: '1',
        totalCost: r.cost!.toFixed(),
        lotCode: tracking === 'none' ? undefined : (r.lotNo ?? undefined),
        idempotencyKey: `clinic:imm:${id}:back`,
      });
      const cost = roundToCurrency(r.cost!.toFixed(), currency);
      const lines = await costAdjustmentLines(tx, ctx.tenantId, back.costAdjustment, currency);
      if (!isZero(cost)) {
        const debited = await tx.journalLine.findFirst({
          where: {
            debitBase: { gt: 0 },
            entry: { sourceType: SOURCE, sourceId: id, purpose: 'main' },
          },
          select: { accountId: true },
        });
        lines.push(
          { accountId: await controlAccount(tx, 'inventory'), debit: cost },
          { accountId: debited!.accountId, credit: cost },
        );
      }
      if (lines.length) {
        const warehouse = await tx.warehouse.findUniqueOrThrow({ where: { id: r.warehouseId } });
        await this.journal.postSystemEntry(tx, ctx, {
          date,
          branchId: warehouse.branchId,
          sourceType: SOURCE,
          sourceId: id,
          purpose: 'reverse',
          memo: MEMO,
          lines,
        });
      }
    }
    await audit(tx, ctx, 'immunization.void', 'clinic_immunization', id);
  }

  /**
   * Children with a dose late or nearly due: for each vaccine the first one they lack, since
   * the later ones wait for it.
   */
  async due(tx: TenantTx, ctx: Ctx) {
    const today = await companyDay(tx, ctx.tenantId);
    const oldest = toDate(today);
    oldest.setUTCFullYear(oldest.getUTCFullYear() - CHILD_YEARS);
    const horizon = toDate(today);
    horizon.setUTCDate(horizon.getUTCDate() + CALL_AHEAD_DAYS);
    const vaccines = await tx.clinicVaccine.findMany({
      where: { isActive: true },
      include: activeDoses,
      orderBy: { name: 'asc' },
    });
    if (!vaccines.some((v) => v.doses.length)) return { today, total: 0, rows: [] };
    const patients = await tx.clinicPatient.findMany({
      where: { isActive: true, birthDate: { gt: oldest } },
      select: {
        id: true,
        name: true,
        fileNo: true,
        phone: true,
        birthDate: true,
        immunizations: {
          where: { voidedAt: null },
          select: { vaccineId: true, doseNo: true, givenOn: true },
        },
      },
    });
    const rows = patients.flatMap((p) => {
      const birth = fmt(p.birthDate!);
      const doses = vaccines.flatMap((v) => {
        const given = p.immunizations
          .filter((g) => g.vaccineId === v.id)
          .map((g) => ({ doseNo: g.doseNo, givenOn: fmt(g.givenOn) }));
        const next = v.doses.find((d) => !given.some((g) => g.doseNo === d.doseNo));
        if (!next) return [];
        const date = dueDate(birth, next, given);
        if (date > fmt(horizon)) return [];
        return [
          { vaccine: v.name, doseNo: next.doseNo, dueDate: date, state: doseState(date, today) },
        ];
      });
      if (!doses.length) return [];
      return [{ patientId: p.id, name: p.name, fileNo: p.fileNo, phone: p.phone, doses }];
    });
    // The ones that fell due last come first: they are the likeliest still to be caught.
    const latest = (r: (typeof rows)[number]) =>
      r.doses.reduce((max, d) => (d.dueDate > max ? d.dueDate : max), '');
    rows.sort((a, b) => latest(b).localeCompare(latest(a)) || a.fileNo.localeCompare(b.fileNo));
    await audit(tx, ctx, 'immunization.due', 'clinic_patient', ctx.tenantId);
    return { today, total: rows.length, rows: rows.slice(0, 200) };
  }
}
