import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, mul, compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { liveInvoices } from '../projects/billed.js';
import { ClinicBillingService } from './billing.service.js';
import { byPosition, diagnosisView } from './diagnoses.service.js';
import { audit, companyDay, expectBranch, isDuplicate, type Ctx } from './common.js';
import { stopAll } from './stay.service.js';
import { stayWatch } from './watch.js';
import { lockSterilization, takeBackSets } from './sterilization.service.js';

export interface BedInput {
  branchId?: string;
  ward?: string;
  name?: string;
  dailyPrice?: string;
  isActive?: boolean;
}
export interface ProcedureInput {
  name?: string;
  price?: string;
  isActive?: boolean;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const nights = (from: Date, to: Date) =>
  Math.max(0, Math.round((to.getTime() - from.getTime()) / 86_400_000));

/**
 * Beds, stays and operations. The reception sees who is in which bed; why they are there, the
 * notes and the operations need the records permissions.
 */
@Injectable()
export class InpatientService {
  constructor(private readonly billing: ClinicBillingService) {}

  private async today(tx: TenantTx, ctx: Ctx): Promise<Date> {
    return toDate(await companyDay(tx, ctx.tenantId));
  }

  /**
   * Without the right to admit, a bed is only taken or free: no names. The latest vital signs
   * and the late doses are for who reads medical files.
   */
  async beds(tx: TenantTx, ctx: Ctx, names: boolean, records: boolean) {
    const rows = await tx.clinicBed.findMany({
      include: {
        branch: { select: { id: true, nameAr: true } },
        admissions: {
          where: { status: 'admitted' },
          select: {
            id: true,
            admittedDay: true,
            patient: { select: { name: true, fileNo: true } },
            provider: { select: { name: true } },
          },
        },
      },
      orderBy: [{ branchId: 'asc' }, { ward: 'asc' }, { name: 'asc' }],
    });
    const watch = records
      ? await stayWatch(
          tx,
          ctx.tenantId,
          rows.flatMap((b) => b.admissions.map((a) => a.id)),
        )
      : null;
    return rows.map((b) => {
      const a = b.admissions[0];
      return {
        id: b.id,
        ward: b.ward,
        name: b.name,
        branch: { id: b.branch.id, name: b.branch.nameAr },
        dailyPrice: b.dailyPrice.toFixed(),
        isActive: b.isActive,
        taken: Boolean(a),
        occupant:
          a && names
            ? {
                admissionId: a.id,
                patient: a.patient.name,
                fileNo: a.patient.fileNo,
                doctor: a.provider.name,
                since: day(a.admittedDay),
                watch: watch?.get(a.id) ?? null,
              }
            : null,
      };
    });
  }

  async createBed(
    tx: TenantTx,
    ctx: Ctx,
    input: BedInput & { branchId: string; ward: string; name: string },
  ) {
    await expectBranch(tx, input.branchId);
    try {
      const row = await tx.clinicBed.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'bed.create', 'clinic_bed', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'BED_EXISTS' });
      throw err;
    }
  }

  async updateBed(tx: TenantTx, ctx: Ctx, id: string, input: Omit<BedInput, 'branchId'>) {
    await this.lockBed(tx, id);
    if (input.isActive === false) {
      const busy = await tx.clinicAdmission.count({ where: { bedId: id, status: 'admitted' } });
      if (busy) throw new ConflictException({ code: 'BED_OCCUPIED' });
    }
    try {
      await tx.clinicBed.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'BED_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'bed.update', 'clinic_bed', id);
  }

  async procedures(tx: TenantTx) {
    const rows = await tx.clinicProcedure.findMany({ orderBy: { name: 'asc' } });
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price.toFixed(),
      isActive: p.isActive,
    }));
  }

  async createProcedure(tx: TenantTx, ctx: Ctx, input: ProcedureInput & { name: string }) {
    try {
      const row = await tx.clinicProcedure.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'procedure.create', 'clinic_procedure', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PROCEDURE_EXISTS' });
      throw err;
    }
  }

  async updateProcedure(tx: TenantTx, ctx: Ctx, id: string, input: ProcedureInput) {
    if (!(await tx.clinicProcedure.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'PROCEDURE_NOT_FOUND' });
    }
    try {
      await tx.clinicProcedure.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'PROCEDURE_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'procedure.update', 'clinic_procedure', id);
  }

  /** Who is in, or who left and may still owe. */
  async list(tx: TenantTx, ctx: Ctx, status: 'admitted' | 'discharged', records: boolean) {
    const include = {
      extraClaims: { select: { invoiceId: true } },
      patient: { select: { name: true, fileNo: true } },
      provider: { select: { name: true } },
      bed: { select: { ward: true, name: true } },
    } as const;
    const latest = await tx.clinicAdmission.findMany({
      where: { status },
      include,
      orderBy:
        status === 'admitted'
          ? { admittedDay: 'asc' }
          : [{ dischargedDay: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    let due = new Set<string>();
    let older: typeof latest = [];
    if (status === 'discharged') {
      // An old debt never drops off the list behind newer discharges.
      const all = await tx.clinicAdmission.findMany({ where: { status }, select: { id: true } });
      due = await this.billing.staysDue(
        tx,
        all.map((a) => a.id),
      );
      const shown = new Set(latest.map((a) => a.id));
      older = await tx.clinicAdmission.findMany({
        where: { id: { in: [...due].filter((id) => !shown.has(id)) } },
        include,
        orderBy: [{ dischargedDay: 'desc' }, { id: 'desc' }],
      });
    }
    const rows = [...latest, ...older];
    const watch =
      records && status === 'admitted'
        ? await stayWatch(
            tx,
            ctx.tenantId,
            rows.map((a) => a.id),
          )
        : null;
    const live = await liveInvoices(
      tx,
      rows.flatMap((a) => [a.invoiceId, ...a.extraClaims.map((c) => c.invoiceId)]),
    );
    return rows.map((a) => ({
      id: a.id,
      status: a.status,
      patient: a.patient.name,
      fileNo: a.patient.fileNo,
      doctor: a.provider.name,
      bed: `${a.bed.ward} · ${a.bed.name}`,
      admittedDay: day(a.admittedDay),
      dischargedDay: a.dischargedDay ? day(a.dischargedDay) : null,
      due: due.has(a.id),
      watch: watch?.get(a.id) ?? null,
      total: a.total?.toFixed() ?? null,
      adjustable:
        status === 'discharged' &&
        !live.has(a.invoiceId ?? '') &&
        !a.extraClaims.some((c) => live.has(c.invoiceId)),
    }));
  }

  /** The stay as the doctor reads it. */
  async get(tx: TenantTx, ctx: Ctx, id: string) {
    const a = await tx.clinicAdmission.findUnique({
      where: { id },
      include: {
        patient: { select: { id: true, name: true, fileNo: true, allergies: true } },
        provider: { select: { name: true } },
        bed: { select: { id: true, ward: true, name: true } },
        notes: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 200 },
        operations: {
          where: { status: { not: 'cancelled' } },
          include: { surgeon: { select: { name: true } }, room: { select: { name: true } } },
          orderBy: [{ date: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
        },
        diagnoses: byPosition,
        supplies: { where: { returned: false }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    await audit(tx, ctx, 'admission.view', 'clinic_admission', id);
    const authors = new Map(
      (
        await tx.user.findMany({
          where: { id: { in: a.notes.map((n) => n.createdBy) } },
          select: { id: true, email: true },
        })
      ).map((u) => [u.id, u.email]),
    );
    return {
      id: a.id,
      status: a.status,
      patient: a.patient,
      doctor: a.provider.name,
      bed: { id: a.bed.id, name: `${a.bed.ward} · ${a.bed.name}` },
      branchId: a.branchId,
      reason: a.reason,
      summary: a.summary,
      condition: a.condition,
      instructions: a.instructions,
      dischargeMeds: a.dischargeMeds,
      followUpDate: a.followUpDate ? day(a.followUpDate) : null,
      diagnoses: {
        admission: a.diagnoses.filter((d) => d.stage === 'admission').map(diagnosisView),
        discharge: a.diagnoses.filter((d) => d.stage === 'discharge').map(diagnosisView),
      },
      admittedDay: day(a.admittedDay),
      dischargedDay: a.dischargedDay ? day(a.dischargedDay) : null,
      watch: (await stayWatch(tx, ctx.tenantId, [id])).get(id)!,
      supplies: a.supplies.map((s) => ({
        id: s.id,
        name: s.name,
        qty: s.qty.toFixed(),
        amount: s.amount.toFixed(),
      })),
      notes: a.notes.map((n) => ({
        id: n.id,
        text: n.text,
        at: n.createdAt.toISOString(),
        by: authors.get(n.createdBy) ?? '',
      })),
      operations: a.operations.map((o) => ({
        id: o.id,
        name: o.name,
        surgeon: o.surgeon.name,
        date: day(o.date),
        startMinute: o.startMinute,
        durationMinutes: o.durationMinutes,
        room: o.room?.name ?? null,
        urgent: o.urgent,
        status: o.status,
        report: o.report,
      })),
    };
  }

  private async lockBed(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_beds WHERE id = ${id}::uuid FOR UPDATE`;
    const bed = await tx.clinicBed.findUnique({ where: { id } });
    if (!bed) throw new NotFoundException({ code: 'BED_NOT_FOUND' });
    return bed;
  }

  private async freeBed(tx: TenantTx, id: string) {
    const bed = await this.lockBed(tx, id);
    if (!bed.isActive) throw new BadRequestException({ code: 'BED_NOT_FOUND' });
    if (await tx.clinicAdmission.count({ where: { bedId: id, status: 'admitted' } })) {
      throw new ConflictException({ code: 'BED_OCCUPIED' });
    }
    return bed;
  }

  private async doctor(tx: TenantTx, providerId: string): Promise<void> {
    const ok = await tx.clinicDoctor.count({
      where: { providerId, provider: { isActive: true } },
    });
    if (!ok) throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
  }

  async admit(
    tx: TenantTx,
    ctx: Ctx,
    input: {
      patientId: string;
      doctorId: string;
      bedId: string;
      reason?: string;
      /** The emergency board is closing the patient's case into this bed. */
      fromEmergency?: boolean;
    },
  ) {
    await this.doctor(tx, input.doctorId);
    if (
      !input.fromEmergency &&
      (await tx.clinicEmergency.count({
        where: { patientId: input.patientId, status: { in: ['waiting', 'treating'] } },
      }))
    ) {
      throw new ConflictException({ code: 'ADMIT_FROM_EMERGENCY' });
    }
    if (!(await tx.clinicPatient.count({ where: { id: input.patientId, isActive: true } }))) {
      throw new BadRequestException({ code: 'PATIENT_NOT_FOUND' });
    }
    const bed = await this.freeBed(tx, input.bedId);
    const today = await this.today(tx, ctx);
    if (
      await tx.clinicAdmission.count({
        where: { patientId: input.patientId, status: 'admitted' },
      })
    ) {
      throw new ConflictException({ code: 'PATIENT_ADMITTED' });
    }
    try {
      const row = await tx.clinicAdmission.create({
        data: {
          tenantId: ctx.tenantId,
          patientId: input.patientId,
          providerId: input.doctorId,
          bedId: bed.id,
          branchId: bed.branchId,
          reason: input.reason,
          admittedDay: today,
          segmentDay: today,
          dailyPrice: bed.dailyPrice,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      await audit(tx, ctx, 'admission.create', 'clinic_admission', row.id);
      return row;
    } catch (err) {
      // The same patient admitted by two desks at once.
      if (isDuplicate(err)) throw new ConflictException({ code: 'PATIENT_ADMITTED' });
      throw err;
    }
  }

  /** The stay, locked, while the patient is still in. */
  private async open(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({ where: { id } });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    return a;
  }

  /** The nights so far stay at the old bed's price. */
  async transfer(tx: TenantTx, ctx: Ctx, id: string, bedId: string): Promise<void> {
    const a = await this.open(tx, id);
    const bed = await this.freeBed(tx, bedId);
    if (bed.branchId !== a.branchId) throw new BadRequestException({ code: 'BED_OTHER_BRANCH' });
    const today = await this.today(tx, ctx);
    const n = nights(a.segmentDay, today);
    await tx.clinicAdmission.update({
      where: { id },
      data: {
        bedId,
        dailyPrice: bed.dailyPrice,
        segmentDay: today,
        nightsBefore: a.nightsBefore + n,
        billedBefore: add(a.billedBefore.toFixed(), mul(a.dailyPrice.toFixed(), String(n))),
      },
    });
    await audit(tx, ctx, 'admission.transfer', 'clinic_admission', id);
  }

  /**
   * The discharge summary: drafted while the patient is in, finished before or after leaving.
   * Someone who died or left against advice has no follow-up.
   */
  async saveSummary(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: {
      summary?: string | null;
      condition?: Prisma.ClinicAdmissionUpdateInput['condition'];
      instructions?: string | null;
      dischargeMeds?: string | null;
      followUpDate?: string | null;
    },
  ): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({ where: { id } });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status === 'cancelled') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    const condition = input.condition === undefined ? a.condition : input.condition;
    const noReturn = condition === 'deceased' || condition === 'against_advice';
    const { followUpDate, ...fields } = input;
    await tx.clinicAdmission.update({
      where: { id },
      data: {
        ...fields,
        followUpDate: noReturn ? null : followUpDate ? toDate(followUpDate) : followUpDate,
      },
    });
    await audit(tx, ctx, 'admission.summary', 'clinic_admission', id);
  }

  async discharge(tx: TenantTx, ctx: Ctx, id: string, summary?: string): Promise<void> {
    const a = await this.open(tx, id);
    const operations = await tx.clinicOperation.findMany({ where: { admissionId: id } });
    if (operations.some((o) => o.status === 'scheduled' || o.status === 'in_progress')) {
      throw new ConflictException({ code: 'OPERATION_PENDING' });
    }
    const today = await this.today(tx, ctx);
    let n = nights(a.segmentDay, today);
    // In and out on one day is still a day.
    if (a.nightsBefore + n === 0) n = 1;
    const supplies = await tx.clinicSupply.findMany({
      where: { admissionId: id, returned: false },
      select: { amount: true },
    });
    // Tests and services of the stay, those still awaiting a result among them.
    const orders = await tx.clinicOrder.findMany({
      where: { admissionId: id, status: { not: 'cancelled' } },
      select: { price: true },
    });
    const total = add(
      ...orders.map((o) => o.price.toFixed()),
      ...supplies.map((s) => s.amount.toFixed()),
      a.billedBefore.toFixed(),
      mul(a.dailyPrice.toFixed(), String(n)),
      ...operations.filter((o) => o.status === 'done').map((o) => o.price.toFixed()),
    );
    await tx.clinicAdmission.update({
      where: { id },
      data: { status: 'discharged', dischargedDay: today, summary, total },
    });
    await stopAll(tx, ctx, id, 'خروج المريض');
    await audit(tx, ctx, 'admission.discharge', 'clinic_admission', id);
  }

  /** An admission made by mistake: nothing was done in it. */
  async cancel(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await lockSterilization(tx, ctx);
    const a = await this.open(tx, id);
    // A stay that has begun is discharged and billed, never wiped.
    const notes = await tx.clinicAdmissionNote.count({ where: { admissionId: id } });
    const given = await tx.clinicSupply.count({ where: { admissionId: id, returned: false } });
    if (given || notes || a.nightsBefore + nights(a.segmentDay, await this.today(tx, ctx)) > 0) {
      throw new ConflictException({ code: 'STAY_STARTED' });
    }
    const operated = await tx.clinicOperation.count({
      where: { admissionId: id, status: { in: ['in_progress', 'done'] } },
    });
    if (operated) {
      throw new ConflictException({ code: 'OPERATION_DONE' });
    }
    // A paper already handed to the patient names this stay: it is cancelled first.
    if (await tx.clinicMedicalReport.count({ where: { admissionId: id, cancelledAt: null } })) {
      throw new ConflictException({ code: 'REPORT_ISSUED' });
    }
    // A sample, a result or a given dose is part of the file: that stay is discharged instead.
    const worked = await tx.clinicOrder.count({
      where: {
        admissionId: id,
        status: { not: 'cancelled' },
        OR: [{ status: 'done' }, { sampledAt: { not: null } }],
      },
    });
    if (worked) throw new ConflictException({ code: 'ORDERS_STARTED' });
    // Doses lock their order: a record being written is waited for.
    await tx.$executeRaw`SELECT 1 FROM clinic_med_orders WHERE admission_id = ${id}::uuid FOR UPDATE`;
    const doses = await tx.clinicMedDose.count({
      where: { order: { admissionId: id }, status: 'given', voidedAt: null },
    });
    if (doses) throw new ConflictException({ code: 'DOSES_GIVEN' });
    // Money taken ahead is given back from the accounts first.
    if (compare(await this.billing.depositLeft(tx, id), '0') > 0) {
      throw new ConflictException({ code: 'DEPOSIT_HELD' });
    }
    const planned = await tx.clinicOperation.findMany({
      where: { admissionId: id, status: 'scheduled' },
      select: { id: true },
    });
    await takeBackSets(
      tx,
      ctx,
      planned.map((o) => o.id),
    );
    await tx.clinicOperation.updateMany({
      where: { admissionId: id, status: 'scheduled' },
      data: { status: 'cancelled', cancelReason: 'إلغاء الإدخال' },
    });
    await tx.clinicOrder.updateMany({
      where: { admissionId: id, status: 'requested' },
      data: { status: 'cancelled' },
    });
    await stopAll(tx, ctx, id, 'إلغاء الإدخال');
    await tx.clinicAdmission.update({ where: { id }, data: { status: 'cancelled' } });
    await audit(tx, ctx, 'admission.cancel', 'clinic_admission', id);
  }

  /** A wrong or forgiven bill: a new total, only while no invoice counts. */
  async adjust(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { total: string; reason: string },
  ): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({ where: { id } });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'discharged') throw new ConflictException({ code: 'NOT_DISCHARGED' });
    // An insurer billed for part of it counts too.
    const claims = await tx.clinicExtraClaim.findMany({
      where: { admissionId: id },
      select: { invoiceId: true },
    });
    if ((await liveInvoices(tx, [a.invoiceId, ...claims.map((c) => c.invoiceId)])).size) {
      throw new ConflictException({ code: 'FEE_REFUND_FIRST' });
    }
    await tx.clinicAdmission.update({
      where: { id },
      data: { total: input.total, totalReason: input.reason },
    });
    await audit(tx, ctx, 'admission.adjust', 'clinic_admission', id, {
      from: a.total?.toFixed() ?? null,
      to: input.total,
    });
  }

  async note(tx: TenantTx, ctx: Ctx, id: string, text: string): Promise<void> {
    await this.open(tx, id);
    await tx.clinicAdmissionNote.create({
      data: { tenantId: ctx.tenantId, admissionId: id, text, createdBy: ctx.userId },
    });
    await audit(tx, ctx, 'admission.note', 'clinic_admission', id);
  }
}
