import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { z } from 'zod';
import { fmt, toDate } from '../accounting/dates.js';
import { audit, companyDateOf, companyDay, isDuplicate, type Ctx } from './common.js';
import { byPosition } from './diagnoses.service.js';
import { addDays, HOUR, LATE_MS } from './doses.js';
import { isCritical } from './lab-flags.js';
import { names } from './stay.service.js';
import { ageYears, newsOf, OVERDUE_MS, unrecorded } from './watch.js';

export type Team = 'nursing' | 'doctors';
export type Severity = 'stable' | 'watch' | 'critical';

export interface NewHandover {
  branchId: string;
  /** Null: the emergency observation of the branch. */
  ward: string | null;
  team: Team;
  shift: string;
  date: string;
  minute: number;
}

export interface Note {
  situation: string | null;
  severity: Severity | null;
  tasks: { text: string; dueAt?: string | null }[];
}

/** What the file said, kept as it was at handing over: checked before it is written. */
const Snapshot = z.strictObject({
  patient: z.strictObject({ name: z.string(), fileNo: z.string() }),
  bed: z.string().nullable(),
  doctor: z.string().nullable(),
  reason: z.string().nullable(),
  diagnoses: z.array(z.string()),
  allergies: z.string().nullable(),
  triage: z.number().int().nullable(),
  vitals: z
    .strictObject({
      at: z.string(),
      bp: z.string().nullable(),
      pulse: z.number().nullable(),
      temperature: z.number().nullable(),
      oxygen: z.number().nullable(),
      respiration: z.number().nullable(),
      score: z.number().nullable(),
      risk: z.string().nullable(),
    })
    .nullable(),
  meds: z.array(
    z.strictObject({
      drug: z.string(),
      dose: z.string(),
      route: z.string(),
      late: z.number().int(),
      next: z.string().nullable(),
    }),
  ),
  pendingTests: z.array(z.string()),
  critical: z.array(z.string()),
  operations: z.array(
    z.strictObject({
      name: z.string(),
      date: z.string(),
      startMinute: z.number().nullable(),
      status: z.string(),
    }),
  ),
  referrals: z.array(
    z.strictObject({ kind: z.string(), urgency: z.string(), to: z.string(), status: z.string() }),
  ),
  taskIds: z.array(z.string()),
});
type Snapshot = z.infer<typeof Snapshot>;
const Tasks = z.array(
  z.strictObject({ text: z.string().min(1).max(500), dueAt: z.string().nullable() }),
);

/** How far ahead a dose is told to the next shift. */
const DUE_AHEAD_MS = 12 * HOUR;

type Row = Prisma.ClinicHandoverPatientGetPayload<object>;
type Head = Prisma.ClinicHandoverGetPayload<object>;
/** A patient on a handover: a stay or an emergency case. */
interface Ref {
  admissionId: string | null;
  emergencyId: string | null;
}
const keyOf = (r: Ref): string => r.admissionId ?? r.emergencyId!;

/** The doctors' handover is the doctor's to write; the nurses' is theirs or a doctor's. */
export interface Writer {
  nursing: boolean;
  doctors: boolean;
}
function expectWriter(w: Writer, team: Team): void {
  if (w[team]) return;
  throw new ForbiddenException({
    code: 'PERMISSION_DENIED',
    permission: team === 'doctors' ? 'clinic.records.write' : 'clinic.nursing.write',
  });
}

const vitalsView = (
  v: {
    bpSystolic: number | null;
    bpDiastolic: number | null;
    pulse: number | null;
    temperature: { toNumber(): number } | null;
    oxygen: number | null;
    respiration: number | null;
  },
  at: Date,
  news: { score: number | null; risk: string | null },
) => ({
  at: at.toISOString(),
  bp: v.bpSystolic === null ? null : `${v.bpSystolic}/${v.bpDiastolic ?? '-'}`,
  pulse: v.pulse,
  temperature: v.temperature?.toNumber() ?? null,
  oxygen: v.oxygen,
  respiration: v.respiration,
  score: news.score,
  risk: news.risk,
});

const unseenCritical = (o: { criticalSeenAt: Date | null; lines: { flag: string | null }[] }) =>
  o.criticalSeenAt === null && o.lines.some((l) => isCritical(l.flag as never));

const orderSelect = {
  name: true,
  status: true,
  criticalSeenAt: true,
  lines: { select: { flag: true } },
} as const;

const referralView = (r: {
  kind: string;
  urgency: string;
  status: string;
  outsideFacility: string | null;
  toProvider: { name: string } | null;
  toDepartment: { name: string } | null;
}) => ({
  kind: r.kind,
  urgency: r.urgency,
  status: r.status,
  to: r.toProvider?.name ?? r.toDepartment?.name ?? r.outsideFacility!,
});

const referralsOpen = {
  where: { status: { in: ['sent', 'accepted'] } },
  include: {
    toProvider: { select: { name: true } },
    toDepartment: { select: { name: true } },
  },
  orderBy: { createdAt: 'asc' },
} satisfies Prisma.ClinicReferralFindManyArgs;

/** What the file says now about each patient of a handover. */
async function liveSnapshots(
  tx: TenantTx,
  tenantId: string,
  refs: Ref[],
): Promise<Map<string, Omit<Snapshot, 'taskIds'>>> {
  const out = new Map<string, Omit<Snapshot, 'taskIds'>>();
  const today = await companyDay(tx, tenantId);
  const now = Date.now();
  const stayIds = refs.flatMap((r) => r.admissionId ?? []);
  if (stayIds.length) {
    const stays = await tx.clinicAdmission.findMany({
      where: { id: { in: stayIds } },
      include: {
        patient: true,
        provider: { select: { name: true } },
        bed: { select: { ward: true, name: true } },
        diagnoses: byPosition,
        vitals: {
          where: { voidedAt: null },
          orderBy: [{ takenAt: 'desc' }, { id: 'desc' }],
          take: 1,
        },
        medOrders: {
          where: { stoppedAt: null },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
        orders: { where: { status: { not: 'cancelled' } }, select: orderSelect },
        operations: {
          where: {
            status: { in: ['scheduled', 'in_progress'] },
            date: { lte: toDate(addDays(today, 1)) },
          },
          orderBy: [{ date: 'asc' }, { startMinute: 'asc' }],
        },
        referrals: referralsOpen,
      },
    });
    const late = await unrecorded(
      tx,
      tenantId,
      stayIds,
      new Date(now - OVERDUE_MS),
      new Date(now - LATE_MS),
    );
    const due = await unrecorded(
      tx,
      tenantId,
      stayIds,
      new Date(now - LATE_MS),
      new Date(now + DUE_AHEAD_MS),
    );
    for (const a of stays) {
      const v = a.vitals[0];
      const left = a.diagnoses.filter((d) => d.stage === 'discharge');
      const age = v
        ? ageYears(a.patient.birthDate, await companyDateOf(tx, tenantId, v.takenAt))
        : null;
      out.set(a.id, {
        patient: { name: a.patient.name, fileNo: a.patient.fileNo },
        bed: `${a.bed.ward} · ${a.bed.name}`,
        doctor: a.provider.name,
        reason: a.reason,
        diagnoses: (left.length ? left : a.diagnoses).map((d) => d.name),
        allergies: a.patient.allergies,
        triage: null,
        vitals: v ? vitalsView(v, v.takenAt, newsOf(v, age)) : null,
        meds: a.medOrders
          .filter((o) => !o.endAt || o.endAt.getTime() > now)
          .map((o) => ({
            drug: o.drug,
            dose: o.dose,
            route: o.route,
            late: late.filter((l) => l.order.id === o.id).length,
            next:
              due
                .filter((d) => d.order.id === o.id)
                .map((d) => d.dueAt.toISOString())
                .sort()[0] ?? null,
          })),
        pendingTests: a.orders.filter((o) => o.status === 'requested').map((o) => o.name),
        critical: a.orders.filter(unseenCritical).map((o) => o.name),
        operations: a.operations.map((o) => ({
          name: o.name,
          date: fmt(o.date),
          startMinute: o.startMinute,
          status: o.status,
        })),
        referrals: a.referrals.map(referralView),
      });
    }
  }
  const caseIds = refs.flatMap((r) => r.emergencyId ?? []);
  if (caseIds.length) {
    const cases = await tx.clinicEmergency.findMany({
      where: { id: { in: caseIds } },
      include: {
        patient: true,
        triages: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 },
        booking: {
          include: {
            provider: { select: { name: true } },
            visit: { include: { diagnoses: byPosition } },
            orders: { where: { status: { not: 'cancelled' } }, select: orderSelect },
            referrals: referralsOpen,
          },
        },
      },
    });
    for (const e of cases) {
      const t = e.triages[0];
      const orders = e.booking?.orders ?? [];
      out.set(e.id, {
        patient: { name: e.patient.name, fileNo: e.patient.fileNo },
        bed: null,
        doctor: e.booking?.provider.name ?? null,
        reason: e.complaint,
        diagnoses: e.booking?.visit?.diagnoses.map((d) => d.name) ?? [],
        allergies: e.patient.allergies,
        triage: e.level,
        vitals: t
          ? vitalsView(
              t,
              t.createdAt,
              // Triage records no oxygen given: scored as room air.
              newsOf({ ...t, onOxygen: false }, ageYears(e.patient.birthDate, today)),
            )
          : null,
        meds: [],
        pendingTests: orders.filter((o) => o.status === 'requested').map((o) => o.name),
        critical: orders.filter(unseenCritical).map((o) => o.name),
        operations: [],
        referrals: e.booking?.referrals.map(referralView) ?? [],
      });
    }
  }
  return out;
}

/**
 * The shift handover of a ward or of the emergency observation. A draft shows the file as it is
 * now; handing over keeps it as it was, and what follows is receipt, ticks and addenda.
 */
@Injectable()
export class HandoverService {
  /** Who is in the ward now. */
  private async census(tx: TenantTx, branchId: string, ward: string | null): Promise<Ref[]> {
    if (ward === null) {
      const rows = await tx.clinicEmergency.findMany({
        where: { branchId, status: 'treating' },
        select: { id: true },
        orderBy: { caseNo: 'asc' },
      });
      return rows.map((r) => ({ admissionId: null, emergencyId: r.id }));
    }
    const rows = await tx.clinicAdmission.findMany({
      where: { branchId, status: 'admitted', bed: { ward } },
      select: { id: true },
      orderBy: { bed: { name: 'asc' } },
    });
    return rows.map((r) => ({ admissionId: r.id, emergencyId: null }));
  }

  /** The wards of each branch, its emergency observation, and any draft open on them. */
  async wards(tx: TenantTx, ctx: Ctx) {
    const beds = await tx.clinicBed.findMany({
      where: { OR: [{ isActive: true }, { admissions: { some: { status: 'admitted' } } }] },
      select: { ward: true, branch: { select: { id: true, nameAr: true } } },
      orderBy: [{ branchId: 'asc' }, { ward: 'asc' }],
    });
    const list = new Map<string, { branchId: string; branch: string; ward: string | null }>();
    for (const b of beds) {
      list.set(`${b.branch.id}:${b.ward}`, {
        branchId: b.branch.id,
        branch: b.branch.nameAr,
        ward: b.ward,
      });
    }
    const emergencies = await tx.clinicEmergency.findMany({
      distinct: ['branchId'],
      select: { branch: { select: { id: true, nameAr: true } } },
    });
    for (const e of emergencies) {
      list.set(`${e.branch.id}:`, { branchId: e.branch.id, branch: e.branch.nameAr, ward: null });
    }
    return { today: await companyDay(tx, ctx.tenantId), wards: [...list.values()] };
  }

  async list(
    tx: TenantTx,
    ctx: Ctx,
    q: { branchId?: string; ward?: string; emergency?: boolean; from?: string; to?: string },
  ) {
    const rows = await tx.clinicHandover.findMany({
      where: {
        branchId: q.branchId,
        ward: q.emergency ? null : q.ward,
        date: {
          gte: q.from ? toDate(q.from) : undefined,
          lte: q.to ? toDate(q.to) : undefined,
        },
      },
      include: { branch: { select: { nameAr: true } } },
      orderBy: [{ date: 'desc' }, { minute: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });
    const name = await names(
      tx,
      rows.flatMap((r) => [r.writerId, r.receivedBy]),
    );
    await audit(tx, ctx, 'handover.list', 'clinic_handover', ctx.userId);
    return rows.map((r) => ({
      id: r.id,
      branch: r.branch.nameAr,
      ward: r.ward,
      team: r.team,
      shift: r.shift,
      date: fmt(r.date),
      minute: r.minute,
      status: r.status,
      writer: name(r.writerId),
      receiver: name(r.receivedBy),
    }));
  }

  async create(tx: TenantTx, ctx: Ctx, input: NewHandover, w: Writer): Promise<{ id: string }> {
    expectWriter(w, input.team);
    if (!(await tx.branch.count({ where: { id: input.branchId } }))) {
      throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
    }
    if (
      input.ward !== null &&
      !(await tx.clinicBed.count({ where: { branchId: input.branchId, ward: input.ward } }))
    ) {
      throw new BadRequestException({ code: 'WARD_NOT_FOUND' });
    }
    const patients = await this.census(tx, input.branchId, input.ward);
    let row;
    try {
      row = await tx.clinicHandover.create({
        data: {
          ...input,
          date: toDate(input.date),
          tenantId: ctx.tenantId,
          writerId: ctx.userId,
        },
        select: { id: true },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'HANDOVER_DRAFT_OPEN' });
      throw err;
    }
    await tx.clinicHandoverPatient.createMany({
      data: patients.map((p) => ({ ...p, tenantId: ctx.tenantId, handoverId: row.id })),
    });
    await audit(tx, ctx, 'handover.create', 'clinic_handover', row.id);
    return row;
  }

  private async locked(tx: TenantTx, id: string): Promise<Head> {
    await tx.$executeRaw`SELECT 1 FROM clinic_handovers WHERE id = ${id}::uuid FOR UPDATE`;
    const h = await tx.clinicHandover.findUnique({ where: { id } });
    if (!h) throw new NotFoundException({ code: 'HANDOVER_NOT_FOUND' });
    return h;
  }

  /** The draft, locked, for its writer. */
  private async draft(tx: TenantTx, ctx: Ctx, id: string, w: Writer): Promise<Head> {
    const h = await this.locked(tx, id);
    expectWriter(w, h.team);
    if (h.status !== 'draft') throw new ConflictException({ code: 'HANDOVER_CLOSED' });
    if (h.writerId !== ctx.userId) throw new ForbiddenException({ code: 'HANDOVER_NOT_WRITER' });
    return h;
  }

  /** Those admitted or moved in since, added; those gone, marked. */
  async refresh(tx: TenantTx, ctx: Ctx, id: string, w: Writer): Promise<void> {
    const h = await this.draft(tx, ctx, id, w);
    const rows = await this.complete(tx, ctx, h);
    const here = new Set((await this.census(tx, h.branchId, h.ward)).map(keyOf));
    await this.mark(tx, rows, here);
    await audit(tx, ctx, 'handover.refresh', 'clinic_handover', id);
  }

  /** Adds those in the ward now who are not on the draft, and returns its rows. */
  private async complete(
    tx: TenantTx,
    ctx: Ctx,
    h: { id: string; branchId: string; ward: string | null },
  ): Promise<Row[]> {
    const now = await this.census(tx, h.branchId, h.ward);
    const listed = new Set(
      (await tx.clinicHandoverPatient.findMany({ where: { handoverId: h.id } })).map(keyOf),
    );
    await tx.clinicHandoverPatient.createMany({
      data: now
        .filter((p) => !listed.has(keyOf(p)))
        .map((p) => ({ ...p, tenantId: ctx.tenantId, handoverId: h.id })),
    });
    return tx.clinicHandoverPatient.findMany({ where: { handoverId: h.id } });
  }

  /** The emergency cases behind these stays, so that what was left to do follows the patient. */
  private async cameFrom(tx: TenantTx, rows: Ref[]): Promise<Map<string, string>> {
    const cases = await tx.clinicEmergency.findMany({
      where: { admissionId: { in: rows.flatMap((r) => r.admissionId ?? []) } },
      select: { id: true, admissionId: true },
    });
    return new Map(cases.map((c) => [c.id, c.admissionId!]));
  }

  private async mark(tx: TenantTx, rows: Row[], here: Set<string>): Promise<void> {
    for (const departed of [true, false]) {
      await tx.clinicHandoverPatient.updateMany({
        where: {
          id: { in: rows.filter((r) => here.has(keyOf(r)) !== departed).map((r) => r.id) },
        },
        data: { departed },
      });
    }
  }

  async write(tx: TenantTx, ctx: Ctx, id: string, rowId: string, input: Note, w: Writer) {
    await this.draft(tx, ctx, id, w);
    const tasks = Tasks.parse(input.tasks.map((t) => ({ text: t.text, dueAt: t.dueAt ?? null })));
    const { count } = await tx.clinicHandoverPatient.updateMany({
      where: { id: rowId, handoverId: id },
      data: { situation: input.situation, severity: input.severity, newTasks: tasks },
    });
    if (!count) throw new NotFoundException({ code: 'HANDOVER_PATIENT_NOT_FOUND' });
    await audit(tx, ctx, 'handover.write', 'clinic_handover', id);
  }

  /** Another writer takes up a draft whose writer has left it. */
  async takeOver(tx: TenantTx, ctx: Ctx, id: string, w: Writer): Promise<void> {
    const h = await this.locked(tx, id);
    expectWriter(w, h.team);
    if (h.status !== 'draft') throw new ConflictException({ code: 'HANDOVER_CLOSED' });
    await tx.clinicHandover.update({ where: { id }, data: { writerId: ctx.userId } });
    await audit(tx, ctx, 'handover.take_over', 'clinic_handover', id, { from: h.writerId });
  }

  async handOver(tx: TenantTx, ctx: Ctx, id: string, w: Writer) {
    const h = await this.draft(tx, ctx, id, w);
    // Whoever came in after the draft was opened is on the paper too, though without a note.
    const rows = await this.complete(tx, ctx, h);
    const here = new Set((await this.census(tx, h.branchId, h.ward)).map(keyOf));
    await this.mark(tx, rows, here);
    const live = await liveSnapshots(tx, ctx.tenantId, rows);
    const cases = await this.cameFrom(tx, rows);
    let withoutNote = 0;
    for (const r of rows) {
      const written = Tasks.parse(r.newTasks);
      await tx.clinicHandoverTask.createMany({
        data: written.map((t) => ({
          tenantId: ctx.tenantId,
          handoverId: id,
          team: h.team,
          admissionId: r.admissionId,
          emergencyId: r.emergencyId,
          text: t.text,
          dueAt: t.dueAt ? new Date(t.dueAt) : null,
          createdBy: ctx.userId,
        })),
      });
      // What is still to do, from this shift and every one before it.
      const before = [...cases].filter(([, a]) => a === r.admissionId).map(([e]) => e);
      const open = await tx.clinicHandoverTask.findMany({
        where: {
          team: h.team,
          doneAt: null,
          OR: [
            { admissionId: r.admissionId, emergencyId: r.emergencyId },
            { emergencyId: { in: before } },
          ],
        },
        select: { id: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      await tx.clinicHandoverPatient.update({
        where: { id: r.id },
        data: {
          snapshot: Snapshot.parse({ ...live.get(keyOf(r))!, taskIds: open.map((t) => t.id) }),
        },
      });
      if (here.has(keyOf(r)) && !r.situation) withoutNote += 1;
    }
    await tx.clinicHandover.update({
      where: { id },
      data: { status: 'handed_over', handedAt: new Date() },
    });
    await audit(tx, ctx, 'handover.hand_over', 'clinic_handover', id, { withoutNote });
    return { withoutNote };
  }

  async receive(tx: TenantTx, ctx: Ctx, id: string, note: string | null, w: Writer) {
    const h = await this.locked(tx, id);
    expectWriter(w, h.team);
    if (h.status !== 'handed_over') {
      throw new ConflictException({
        code: h.status === 'draft' ? 'HANDOVER_NOT_HANDED' : 'HANDOVER_RECEIVED',
      });
    }
    if (h.writerId === ctx.userId) throw new ConflictException({ code: 'HANDOVER_OWN' });
    await tx.clinicHandover.update({
      where: { id },
      data: {
        status: 'received',
        receivedBy: ctx.userId,
        receivedAt: new Date(),
        receiveNote: note,
      },
    });
    await audit(tx, ctx, 'handover.receive', 'clinic_handover', id);
  }

  async addendum(tx: TenantTx, ctx: Ctx, id: string, text: string, w: Writer): Promise<void> {
    const h = await this.locked(tx, id);
    expectWriter(w, h.team);
    if (h.status === 'draft') throw new ConflictException({ code: 'HANDOVER_NOT_HANDED' });
    await tx.clinicHandoverAddendum.create({
      data: { tenantId: ctx.tenantId, handoverId: id, text, createdBy: ctx.userId },
    });
    await audit(tx, ctx, 'handover.addendum', 'clinic_handover', id);
  }

  async done(tx: TenantTx, ctx: Ctx, taskId: string, w: Writer): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM clinic_handover_tasks WHERE id = ${taskId}::uuid FOR UPDATE`;
    const t = await tx.clinicHandoverTask.findUnique({ where: { id: taskId } });
    if (!t) throw new NotFoundException({ code: 'HANDOVER_TASK_NOT_FOUND' });
    expectWriter(w, t.team);
    if (t.doneAt) throw new ConflictException({ code: 'HANDOVER_TASK_DONE' });
    await tx.clinicHandoverTask.update({
      where: { id: taskId },
      data: { doneAt: new Date(), doneBy: ctx.userId },
    });
    await audit(tx, ctx, 'handover.task_done', 'clinic_handover_task', taskId);
  }

  async get(tx: TenantTx, ctx: Ctx, id: string, w: Writer) {
    const h = await tx.clinicHandover.findUnique({
      where: { id },
      include: {
        branch: { select: { nameAr: true } },
        patients: true,
        addenda: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
      },
    });
    if (!h) throw new NotFoundException({ code: 'HANDOVER_NOT_FOUND' });
    await audit(tx, ctx, 'handover.view', 'clinic_handover', id);
    const draft = h.status === 'draft';
    const live = draft ? await liveSnapshots(tx, ctx.tenantId, h.patients) : null;
    const census = draft ? (await this.census(tx, h.branchId, h.ward)).map(keyOf) : [];
    const here = new Set(census);
    const listed = new Set(h.patients.map(keyOf));
    const kept = new Map(
      draft ? [] : h.patients.map((r) => [keyOf(r), Snapshot.parse(r.snapshot)] as const),
    );
    const cases = draft ? await this.cameFrom(tx, h.patients) : new Map<string, string>();
    const tasks = await tx.clinicHandoverTask.findMany({
      where: draft
        ? {
            team: h.team,
            doneAt: null,
            OR: [
              { admissionId: { in: h.patients.flatMap((r) => r.admissionId ?? []) } },
              {
                emergencyId: {
                  in: [...h.patients.flatMap((r) => r.emergencyId ?? []), ...cases.keys()],
                },
              },
            ],
          }
        : { id: { in: [...kept.values()].flatMap((s) => s.taskIds) } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const name = await names(tx, [
      h.writerId,
      h.receivedBy,
      ...tasks.map((t) => t.doneBy),
      ...h.addenda.map((a) => a.createdBy),
    ]);
    const mine = h.writerId === ctx.userId;
    const writes = w[h.team];
    const patients = h.patients
      .map((r) => {
        const auto = draft ? live!.get(keyOf(r))! : kept.get(keyOf(r))!;
        const own = draft
          ? tasks.filter(
              (t) =>
                keyOf(t) === keyOf(r) ||
                (r.admissionId !== null && cases.get(t.emergencyId ?? '') === r.admissionId),
            )
          : tasks.filter((t) => kept.get(keyOf(r))!.taskIds.includes(t.id));
        const shown = { ...auto } as typeof auto & { taskIds?: string[] };
        delete shown.taskIds;
        return {
          rowId: r.id,
          admissionId: r.admissionId,
          emergencyId: r.emergencyId,
          departed: draft ? !here.has(keyOf(r)) : r.departed,
          auto: shown,
          situation: r.situation,
          severity: r.severity,
          newTasks: draft ? Tasks.parse(r.newTasks) : [],
          tasks: own.map((t) => ({
            id: t.id,
            text: t.text,
            dueAt: t.dueAt?.toISOString() ?? null,
            doneAt: t.doneAt?.toISOString() ?? null,
            doneBy: name(t.doneBy),
          })),
        };
      })
      .sort((a, b) =>
        (a.auto.bed ?? a.auto.patient.name).localeCompare(b.auto.bed ?? b.auto.patient.name, 'ar', {
          numeric: true,
        }),
      );
    return {
      id: h.id,
      branch: h.branch.nameAr,
      ward: h.ward,
      team: h.team,
      shift: h.shift,
      date: fmt(h.date),
      minute: h.minute,
      status: h.status,
      writer: name(h.writerId),
      handedAt: h.handedAt?.toISOString() ?? null,
      receiver: name(h.receivedBy),
      receivedAt: h.receivedAt?.toISOString() ?? null,
      receiveNote: h.receiveNote,
      /** In the ward now and not on the draft yet. */
      notListed: census.filter((k) => !listed.has(k)).length,
      patients,
      addenda: h.addenda.map((a) => ({
        text: a.text,
        at: a.createdAt.toISOString(),
        by: name(a.createdBy),
      })),
      can: {
        edit: draft && writes && mine,
        takeOver: draft && writes && !mine,
        receive: h.status === 'handed_over' && writes && !mine,
        addend: !draft && writes,
        tick: writes,
      },
    };
  }
}
