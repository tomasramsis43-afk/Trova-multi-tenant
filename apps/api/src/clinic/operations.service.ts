import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { z } from 'zod';
import { fmt, toDate } from '../accounting/dates.js';
import { lockSterilization, notSterile, takeBackSets } from './sterilization.service.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { CHECKLIST, complete, STAGES, type Answers, type Stage } from './checklist.js';
import { audit, companyDateOf, companyNow, expectBranch, isDuplicate, type Ctx } from './common.js';
import { consentRequired, consentState, lockTheatre } from './consents.service.js';
import { addDays, localParts } from './doses.js';
import { absolute, dayOfMinute, minuteOfDay, overlaps, spanOf, type Span } from './occupancy.js';
import { names } from './stay.service.js';
import { zoneOf } from './watch.js';

export interface RoomInput {
  branchId?: string;
  name?: string;
  turnoverMinutes?: number;
  isActive?: boolean;
  outOfServiceNote?: string | null;
}

export interface Member {
  role: Prisma.ClinicOperationTeamCreateManyInput['role'];
  providerId?: string;
  name?: string;
}

export interface PlanInput {
  procedureId?: string;
  surgeonId?: string;
  date?: string;
  startMinute?: number | null;
  durationMinutes?: number | null;
  roomId?: string | null;
  anesthesia?: Prisma.ClinicOperationUncheckedCreateInput['anesthesia'];
  side?: Prisma.ClinicOperationUncheckedCreateInput['side'];
  urgent?: boolean;
  team?: Member[];
  /** The surgeon's own appointments in that time were seen and accepted. */
  ack?: boolean;
}

export interface ReportInput {
  report?: string | null;
  findings?: string | null;
  complications?: string | null;
  bloodLossMl?: number | null;
  specimens?: string | null;
  postop?: string | null;
  startedAt?: string;
  endedAt?: string;
}

type Operation = Prisma.ClinicOperationGetPayload<object>;

/** An urgent operation without its consents: two doctors confirmed the need, and why. */
export interface Override {
  doctorIds: [string, string];
  reason: string;
}

const Kept = z.strictObject({
  doctors: z.array(z.string()).length(2),
  reason: z.string().min(1).max(1000),
  missing: z.array(z.enum(['procedure', 'anesthesia'])).min(1),
  at: z.string(),
  by: z.string(),
});

/** A clock a little ahead of the server's is not "in the future". */
const SKEW_MS = 2 * 60_000;
const LIVE = ['scheduled', 'in_progress'] as const;

const conflictInclude = {
  room: { select: { name: true, turnoverMinutes: true } },
  surgeon: { select: { name: true } },
  team: { select: { providerId: true, provider: { select: { name: true } } } },
} as const;

/** Company wall clock: now, and how a stored moment reads on it. */
async function wallClock(tx: TenantTx, tenantId: string) {
  const zone = await zoneOf(tx, tenantId);
  const { date, minute } = await companyNow(tx, tenantId);
  const at = (d: Date | null): number | null => {
    if (!d) return null;
    const p = localParts(d, zone);
    return absolute(toDate(p.date), p.minute);
  };
  return { today: date, now: absolute(toDate(date), minute), at };
}
type Clock = Awaited<ReturnType<typeof wallClock>>;

const held = (o: Operation, clock: Clock): Span | null =>
  spanOf({ ...o, started: clock.at(o.startedAt), ended: clock.at(o.endedAt) }, clock.now);

/**
 * Operating rooms and the operations in them: booking without overlaps, the surgical team,
 * the safety checklist and the report. Who is busy is judged across all branches.
 */
@Injectable()
export class OperationsService {
  /**
   * One lock for every change that can occupy a room or a person, so two of them never work
   * from the same picture. Always taken after the stay's row lock.
   */
  private async lock(tx: TenantTx, ctx: Ctx): Promise<void> {
    await lockTheatre(tx, ctx.tenantId);
  }

  /**
   * Where the facility asks for it, the operation does not begin without its signed consents.
   * Returns what to keep on an urgent one that begins without them.
   */
  private async consent(
    tx: TenantTx,
    ctx: Ctx,
    o: Operation,
    day: string,
    override?: Override,
  ): Promise<{ consentOverride?: z.infer<typeof Kept> }> {
    if (!(await consentRequired(tx))) return {};
    const { missing } = (await consentState(tx, [o], day)).get(o.id)!;
    if (!missing.length) return {};
    if (!override || !o.urgent) throw new ConflictException({ code: 'CONSENT_REQUIRED', missing });
    const found = await tx.clinicDoctor.findMany({
      where: { providerId: { in: override.doctorIds }, provider: { isActive: true } },
      select: { provider: { select: { name: true } } },
    });
    if (found.length !== 2) throw new BadRequestException({ code: 'TWO_DOCTORS_REQUIRED' });
    return {
      consentOverride: Kept.parse({
        doctors: found.map((d) => d.provider.name),
        reason: override.reason,
        missing,
        at: new Date().toISOString(),
        by: ctx.userId,
      }),
    };
  }

  // ---------- Rooms ----------

  async rooms(tx: TenantTx) {
    const rows = await tx.clinicOperatingRoom.findMany({
      include: { branch: { select: { id: true, nameAr: true } } },
      orderBy: [{ branchId: 'asc' }, { name: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      branch: { id: r.branch.id, name: r.branch.nameAr },
      turnoverMinutes: r.turnoverMinutes,
      isActive: r.isActive,
      outOfServiceNote: r.outOfServiceNote,
    }));
  }

  async createRoom(
    tx: TenantTx,
    ctx: Ctx,
    input: RoomInput & { branchId: string; name: string },
  ): Promise<{ id: string }> {
    await expectBranch(tx, input.branchId);
    try {
      const row = await tx.clinicOperatingRoom.create({
        data: { ...input, tenantId: ctx.tenantId },
        select: { id: true },
      });
      await audit(tx, ctx, 'room.create', 'clinic_operating_room', row.id);
      return row;
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROOM_EXISTS' });
      throw err;
    }
  }

  async updateRoom(tx: TenantTx, ctx: Ctx, id: string, input: Omit<RoomInput, 'branchId'>) {
    await this.lock(tx, ctx);
    if (!(await tx.clinicOperatingRoom.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'ROOM_NOT_FOUND' });
    }
    if (input.isActive === false) {
      const busy = await tx.clinicOperation.count({ where: { roomId: id, status: 'in_progress' } });
      if (busy) throw new ConflictException({ code: 'ROOM_IN_USE' });
    }
    try {
      await tx.clinicOperatingRoom.update({ where: { id }, data: input });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROOM_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'room.update', 'clinic_operating_room', id);
  }

  // ---------- Planning ----------

  /** The stay, locked, while the patient is still in: a discharge in progress is waited for. */
  private async stay(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM clinic_admissions WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.clinicAdmission.findUnique({ where: { id } });
    if (!a) throw new NotFoundException({ code: 'ADMISSION_NOT_FOUND' });
    if (a.status !== 'admitted') throw new ConflictException({ code: 'ADMISSION_CLOSED' });
    return a;
  }

  private async find(tx: TenantTx, id: string) {
    const found = await tx.clinicOperation.findUnique({
      where: { id },
      select: { admissionId: true },
    });
    if (!found) throw new NotFoundException({ code: 'OPERATION_NOT_FOUND' });
    return found;
  }

  /** The operation of a patient still in, with the stay and the schedule locked. */
  private async open(tx: TenantTx, ctx: Ctx, id: string, allowed: readonly Operation['status'][]) {
    const stay = await this.stay(tx, (await this.find(tx, id)).admissionId);
    await this.lock(tx, ctx);
    const o = await tx.clinicOperation.findUniqueOrThrow({
      where: { id },
      include: { team: true },
    });
    if (!allowed.includes(o.status)) {
      throw new ConflictException({
        code: o.status === 'in_progress' ? 'OPERATION_STARTED' : 'OPERATION_CLOSED',
      });
    }
    return { o, stay };
  }

  private async doctors(tx: TenantTx, ids: string[]): Promise<void> {
    const found = await tx.clinicDoctor.count({
      where: { providerId: { in: ids }, provider: { isActive: true } },
    });
    if (found !== new Set(ids).size) throw new BadRequestException({ code: 'PROVIDER_NOT_FOUND' });
  }

  /** The surgeon is no member of the team, and no doctor is in it twice. */
  private team(surgeonId: string, members: readonly { providerId?: string | null }[]): string[] {
    const ids = members.flatMap((m) => m.providerId ?? []);
    if (new Set([surgeonId, ...ids]).size !== ids.length + 1) {
      throw new ConflictException({ code: 'TEAM_REPEATED' });
    }
    return ids;
  }

  private async room(tx: TenantTx, roomId: string, branchId: string): Promise<void> {
    const room = await tx.clinicOperatingRoom.findUnique({ where: { id: roomId } });
    if (!room || room.branchId !== branchId || !room.isActive || room.outOfServiceNote !== null) {
      throw new ConflictException({ code: 'ROOM_NOT_AVAILABLE' });
    }
  }

  /**
   * Refuses a time in which the room, the surgeon or a doctor of the team is taken. Every
   * operation not yet ended counts, of any branch and in any role.
   */
  private async expectFree(
    tx: TenantTx,
    clock: Clock,
    wanted: { id?: string; span: Span | null; roomId: string | null; people: string[] },
    surgeonId: string,
  ): Promise<void> {
    const { span } = wanted;
    if (!span) return;
    const day = dayOfMinute(span.from);
    const others = await tx.clinicOperation.findMany({
      where: {
        id: wanted.id ? { not: wanted.id } : undefined,
        status: { in: [...LIVE] },
        OR: [
          // Two days either side covers the longest operation and the longest cleaning.
          { date: { gte: toDate(addDays(day, -2)), lte: toDate(addDays(day, 2)) } },
          { status: 'in_progress' },
        ],
      },
      include: conflictInclude,
      orderBy: [{ date: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
    });
    const taken = others.flatMap((o) => {
      const s = held(o, clock);
      return s ? [{ o, s }] : [];
    });
    const refuse = (code: string, who: string, t: (typeof taken)[number]) =>
      new ConflictException({
        code,
        who,
        date: dayOfMinute(t.s.from),
        from: minuteOfDay(t.s.from),
        to: minuteOfDay(t.s.to),
        room: t.o.room?.name ?? null,
        turnoverMinutes: t.o.room?.turnoverMinutes ?? 0,
      });
    for (const t of taken) {
      if (
        wanted.roomId &&
        t.o.roomId === wanted.roomId &&
        overlaps(span, t.s, t.o.room!.turnoverMinutes)
      ) {
        throw refuse('ROOM_BUSY', t.o.room!.name, t);
      }
    }
    const clashing = taken.filter((t) => overlaps(span, t.s));
    const inIt = (t: (typeof taken)[number], id: string) =>
      t.o.surgeonId === id
        ? t.o.surgeon.name
        : t.o.team.find((m) => m.providerId === id)?.provider?.name;
    for (const person of [surgeonId, ...wanted.people.filter((p) => p !== surgeonId)]) {
      for (const t of clashing) {
        const name = inIt(t, person);
        if (name !== undefined) {
          throw refuse(person === surgeonId ? 'SURGEON_BUSY' : 'TEAM_BUSY', name, t);
        }
      }
    }
  }

  /** The surgeon's booked appointments in that time, until the caller says it has seen them. */
  private async expectNoAppointments(tx: TenantTx, surgeonId: string, span: Span): Promise<void> {
    const day = dayOfMinute(span.from);
    const booked = await tx.booking.findMany({
      where: {
        providerId: surgeonId,
        status: { in: ['booked', 'arrived', 'in_room'] },
        startMinute: { not: null },
        date: { gte: toDate(addDays(day, -1)), lte: toDate(addDays(day, 1)) },
      },
      select: { date: true, startMinute: true, duration: true },
    });
    const count = booked.filter((b) => {
      const from = absolute(b.date, b.startMinute!);
      return overlaps(span, { from, to: from + b.duration });
    }).length;
    if (count) throw new ConflictException({ code: 'SURGEON_HAS_APPOINTMENTS', count });
  }

  private async saveTeam(tx: TenantTx, ctx: Ctx, operationId: string, team: Member[]) {
    await tx.clinicOperationTeam.deleteMany({ where: { operationId } });
    await tx.clinicOperationTeam.createMany({
      data: team.map((m) => ({
        tenantId: ctx.tenantId,
        operationId,
        role: m.role,
        providerId: m.providerId ?? null,
        name: m.providerId ? null : (m.name ?? null),
      })),
    });
  }

  /** Schedules (no `id`) or changes a scheduled operation. */
  private async plan(tx: TenantTx, ctx: Ctx, admissionId: string, input: PlanInput, id?: string) {
    let old: (Operation & { team: { providerId: string | null }[] }) | null = null;
    let stay;
    if (id) {
      ({ o: old, stay } = await this.open(tx, ctx, id, ['scheduled']));
    } else {
      stay = await this.stay(tx, admissionId);
      await this.lock(tx, ctx);
    }
    const pick = <T>(next: T | undefined, before: T): T => (next === undefined ? before : next);
    const next = {
      procedureId: pick(input.procedureId, old?.procedureId)!,
      surgeonId: pick(input.surgeonId, old?.surgeonId)!,
      date: input.date ? toDate(input.date) : old!.date,
      startMinute: pick(input.startMinute, old?.startMinute ?? null),
      durationMinutes: pick(input.durationMinutes, old?.durationMinutes ?? null),
      roomId: pick(input.roomId, old?.roomId ?? null),
    };
    const team = input.team ?? old?.team ?? [];
    const people = this.team(next.surgeonId, team);
    // A doctor stopped since joining stays in the team; only who joins now must be active.
    const before = new Set(old?.team.map((m) => m.providerId));
    const joining = people.filter((p) => !before.has(p));
    const changed = (...keys: (keyof typeof next)[]) =>
      !old || keys.some((k) => String(next[k]) !== String(old![k]));
    if (changed('surgeonId') || input.team) {
      await this.doctors(tx, [
        ...(changed('surgeonId') ? [next.surgeonId] : []),
        ...(input.team ? joining : []),
      ]);
    }
    let fromList: { name: string; price: Prisma.Decimal } | undefined;
    if (changed('procedureId')) {
      const p = await tx.clinicProcedure.findUnique({ where: { id: next.procedureId } });
      if (!p?.isActive) throw new BadRequestException({ code: 'PROCEDURE_NOT_FOUND' });
      fromList = { name: p.name, price: p.price };
    }
    if (next.date < stay.admittedDay) {
      throw new BadRequestException({ code: 'OPERATION_BEFORE_ADMISSION' });
    }
    const rooms = await tx.clinicOperatingRoom.count({
      where: { branchId: stay.branchId, isActive: true },
    });
    if (
      (rooms || next.roomId) &&
      (!next.roomId || next.startMinute === null || next.durationMinutes === null)
    ) {
      throw new BadRequestException({ code: 'OPERATION_ROOM_REQUIRED' });
    }
    const moved = changed('date', 'startMinute', 'durationMinutes', 'roomId', 'surgeonId');
    if (next.roomId && moved) await this.room(tx, next.roomId, stay.branchId);
    if (moved || input.team) {
      const clock = await wallClock(tx, ctx.tenantId);
      const span = spanOf({ ...next, status: 'scheduled', started: null, ended: null }, clock.now);
      await this.expectFree(tx, clock, { id, span, roomId: next.roomId, people }, next.surgeonId);
      if (span && moved && !input.ack) await this.expectNoAppointments(tx, next.surgeonId, span);
    }
    const data = {
      ...next,
      ...fromList,
      anesthesia: input.anesthesia,
      side: input.side,
      urgent: input.urgent,
    };
    let operationId = id;
    if (old) {
      // The stages already signed were about another day, room, procedure or side.
      const unsigned =
        changed('date', 'roomId', 'procedureId') ||
        (input.side !== undefined && input.side !== old.side);
      await tx.clinicOperation.update({
        where: { id },
        data: { ...data, ...(unsigned ? { revision: { increment: 1 } } : {}) },
      });
    } else {
      const row = await tx.clinicOperation.create({
        data: {
          ...data,
          name: fromList!.name,
          price: fromList!.price,
          tenantId: ctx.tenantId,
          admissionId,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      operationId = row.id;
    }
    if (input.team) await this.saveTeam(tx, ctx, operationId!, input.team);
    await audit(
      tx,
      ctx,
      old ? 'operation.reschedule' : 'operation.schedule',
      'clinic_operation',
      operationId!,
      { admissionId: stay.id },
    );
    return { id: operationId! };
  }

  schedule(
    tx: TenantTx,
    ctx: Ctx,
    admissionId: string,
    input: PlanInput & { procedureId: string; surgeonId: string; date: string },
  ) {
    return this.plan(tx, ctx, admissionId, input);
  }

  async reschedule(tx: TenantTx, ctx: Ctx, id: string, input: PlanInput) {
    await this.plan(tx, ctx, (await this.find(tx, id)).admissionId, input, id);
  }

  async setTeam(tx: TenantTx, ctx: Ctx, id: string, team: Member[]): Promise<void> {
    const { o } = await this.open(tx, ctx, id, LIVE);
    const people = this.team(o.surgeonId, team);
    // Only those who join are checked: the rest were active and free when they were put here.
    const before = new Set(o.team.map((m) => m.providerId));
    const joining = people.filter((p) => !before.has(p));
    await this.doctors(tx, joining);
    const clock = await wallClock(tx, ctx.tenantId);
    await this.expectFree(
      tx,
      clock,
      {
        id,
        span: held(o, clock),
        roomId: null,
        people: joining,
      },
      '',
    );
    await this.saveTeam(tx, ctx, id, team);
    await audit(tx, ctx, 'operation.team', 'clinic_operation', id);
  }

  // ---------- Checklist, start, end ----------

  private async signed(tx: TenantTx, o: Operation): Promise<Set<Stage>> {
    const rows = await tx.clinicOperationCheck.findMany({
      where: { operationId: o.id, revision: o.revision },
      select: { stage: true },
    });
    return new Set(rows.map((r) => r.stage));
  }

  async check(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { stage: Stage; answers: Answers; note?: string },
  ): Promise<void> {
    const { o } = await this.open(tx, ctx, id, LIVE);
    const wants = input.stage === 'sign_out' ? 'in_progress' : 'scheduled';
    if (o.status !== wants) {
      throw new ConflictException({
        code: wants === 'in_progress' ? 'OPERATION_NOT_STARTED' : 'OPERATION_STARTED',
      });
    }
    if (input.stage === 'time_out' && !(await this.signed(tx, o)).has('sign_in')) {
      throw new ConflictException({ code: 'SIGN_IN_REQUIRED' });
    }
    if (!complete(input.stage, input.answers)) {
      throw new BadRequestException({ code: 'CHECK_INCOMPLETE' });
    }
    await tx.clinicOperationCheck.create({
      data: {
        tenantId: ctx.tenantId,
        operationId: id,
        stage: input.stage,
        revision: o.revision,
        answers: input.answers,
        note: input.note ?? null,
        signedBy: ctx.userId,
        signedAt: new Date(),
      },
    });
    await audit(tx, ctx, 'operation.check', 'clinic_operation', id, { stage: input.stage });
  }

  async start(tx: TenantTx, ctx: Ctx, id: string, override?: Override): Promise<void> {
    const { o, stay } = await this.open(tx, ctx, id, ['scheduled']);
    const clock = await wallClock(tx, ctx.tenantId);
    if (fmt(o.date) !== clock.today) throw new ConflictException({ code: 'OPERATION_NOT_TODAY' });
    const signed = await this.signed(tx, o);
    if (!signed.has('sign_in') || !signed.has('time_out')) {
      throw new ConflictException({ code: 'CHECKS_MISSING' });
    }
    if (o.roomId) {
      await this.room(tx, o.roomId, stay.branchId);
      const busy = await tx.clinicOperation.count({
        where: { roomId: o.roomId, status: 'in_progress' },
      });
      if (busy) throw new ConflictException({ code: 'ROOM_IN_USE' });
    }
    // Whoever is still in another theatre cannot be in this one.
    const running = await tx.clinicOperation.findMany({
      where: { status: 'in_progress' },
      include: conflictInclude,
    });
    for (const person of [o.surgeonId, ...o.team.flatMap((m) => m.providerId ?? [])]) {
      for (const other of running) {
        const name =
          other.surgeonId === person
            ? other.surgeon.name
            : other.team.find((m) => m.providerId === person)?.provider?.name;
        if (name === undefined) continue;
        const span = held(other, clock)!;
        throw new ConflictException({
          code: person === o.surgeonId ? 'SURGEON_BUSY' : 'TEAM_BUSY',
          who: name,
          date: dayOfMinute(span.from),
          from: minuteOfDay(span.from),
          to: minuteOfDay(span.to),
          room: other.room?.name ?? null,
        });
      }
    }
    // A set sent here whose load has failed since, or whose date has passed, is not opened.
    const sets = await tx.clinicSetUse.findMany({
      where: { operationId: id, closedAt: null, usedAt: null },
      include: { set: { include: { load: true } } },
    });
    if (sets.some((u) => notSterile(u.set, clock.today))) {
      throw new ConflictException({ code: 'SETS_NOT_STERILE' });
    }
    const kept = await this.consent(tx, ctx, o, clock.today, override);
    await tx.clinicOperation.update({
      where: { id },
      data: { status: 'in_progress', startedAt: new Date(), ...kept },
    });
    await audit(tx, ctx, 'operation.start', 'clinic_operation', id, {
      withoutConsent: Boolean(kept.consentOverride),
    });
  }

  /** Actual times as written or corrected: never ahead of the clock, the end after the start. */
  private times(o: Operation, input: { startedAt?: string; endedAt?: string }, ending?: Date) {
    const startedAt = input.startedAt ? new Date(input.startedAt) : o.startedAt;
    const endedAt = input.endedAt ? new Date(input.endedAt) : (o.endedAt ?? ending ?? null);
    const latest = Date.now() + SKEW_MS;
    if ([startedAt, endedAt].some((d) => d && d.getTime() > latest)) {
      throw new BadRequestException({ code: 'TIME_IN_FUTURE' });
    }
    if (startedAt && endedAt && endedAt <= startedAt) {
      throw new BadRequestException({ code: 'OPERATION_TIMES' });
    }
    return { startedAt, endedAt };
  }

  /** One that was started ends after its sign out; one with no room may be written as done. */
  async done(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { report?: string; startedAt?: string; endedAt?: string; override?: Override },
  ): Promise<void> {
    const { o } = await this.open(tx, ctx, id, LIVE);
    let kept = {};
    const running = o.status === 'in_progress';
    if (running) {
      if (!(await this.signed(tx, o)).has('sign_out')) {
        throw new ConflictException({ code: 'SIGN_OUT_REQUIRED' });
      }
    } else {
      if (o.roomId) throw new ConflictException({ code: 'OPERATION_NOT_STARTED' });
      const { date } = await companyNow(tx, ctx.tenantId);
      if (fmt(o.date) > date) throw new ConflictException({ code: 'OPERATION_NOT_YET' });
      // Written as done without a start: asked for here as the start would.
      kept = await this.consent(tx, ctx, o, fmt(o.date), input.override);
    }
    await tx.clinicOperation.update({
      where: { id },
      data: {
        status: 'done',
        ...kept,
        ...this.times(o, input, running ? new Date() : undefined),
        ...(input.report
          ? { report: input.report, reportBy: ctx.userId, reportAt: new Date() }
          : {}),
      },
    });
    await audit(tx, ctx, 'operation.done', 'clinic_operation', id);
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string): Promise<void> {
    // Before the operation's own locks: a set being sent to it is waited for.
    await lockSterilization(tx, ctx);
    await this.open(tx, ctx, id, ['scheduled']);
    await tx.clinicOperation.update({
      where: { id },
      data: { status: 'cancelled', cancelReason: reason },
    });
    await takeBackSets(tx, ctx, [id]);
    await audit(tx, ctx, 'operation.cancel', 'clinic_operation', id);
  }

  /** Written from the start on, and still after the discharge: who and when are kept. */
  async report(tx: TenantTx, ctx: Ctx, id: string, input: ReportInput): Promise<void> {
    await this.find(tx, id);
    await this.lock(tx, ctx);
    const o = await tx.clinicOperation.findUniqueOrThrow({ where: { id } });
    if (o.status === 'scheduled') throw new ConflictException({ code: 'OPERATION_NOT_STARTED' });
    if (o.status === 'cancelled') throw new ConflictException({ code: 'OPERATION_CLOSED' });
    if (input.endedAt && o.status !== 'done') {
      throw new ConflictException({ code: 'OPERATION_NOT_ENDED' });
    }
    const corrected = Boolean(input.startedAt || input.endedAt);
    await tx.clinicOperation.update({
      where: { id },
      data: {
        report: input.report ?? null,
        findings: input.findings ?? null,
        complications: input.complications ?? null,
        bloodLossMl: input.bloodLossMl ?? null,
        specimens: input.specimens ?? null,
        postop: input.postop ?? null,
        ...(corrected ? this.times(o, input) : {}),
        reportBy: ctx.userId,
        reportAt: new Date(),
      },
    });
    await audit(tx, ctx, 'operation.report', 'clinic_operation', id, { times: corrected });
  }

  // ---------- Reading ----------

  /** One operation as the theatre reads it: all of it is medical. */
  async get(tx: TenantTx, ctx: Ctx, id: string) {
    const o = await tx.clinicOperation.findUnique({
      where: { id },
      include: {
        room: { select: { id: true, name: true } },
        surgeon: { select: { id: true, name: true } },
        team: {
          include: { provider: { select: { name: true } } },
          orderBy: [{ role: 'asc' }, { id: 'asc' }],
        },
        checks: { orderBy: [{ signedAt: 'asc' }, { id: 'asc' }] },
        admission: {
          select: {
            id: true,
            status: true,
            admittedDay: true,
            branchId: true,
            patient: {
              select: {
                id: true,
                name: true,
                fileNo: true,
                allergies: true,
                gender: true,
                birthDate: true,
              },
            },
            bed: { select: { ward: true, name: true } },
          },
        },
      },
    });
    if (!o) throw new NotFoundException({ code: 'OPERATION_NOT_FOUND' });
    await audit(tx, ctx, 'operation.view', 'clinic_operation', id);
    const name = await names(tx, [o.reportBy, ...o.checks.map((c) => c.signedBy)]);
    const { date } = await companyNow(tx, ctx.tenantId);
    const newest = new Map(
      o.checks.filter((c) => c.revision === o.revision).map((c) => [c.stage, c.id]),
    );
    const a = o.admission;
    // An operation already begun is judged on the day it began.
    const day = o.startedAt ? await companyDateOf(tx, ctx.tenantId, o.startedAt) : date;
    const consent = (await consentState(tx, [o], day)).get(o.id)!;
    const override = o.consentOverride as z.infer<typeof Kept> | null;
    return {
      id: o.id,
      consent: {
        required: await consentRequired(tx),
        needed: consent.needed,
        missing: consent.missing,
        override: override && {
          doctors: override.doctors,
          reason: override.reason,
          missing: override.missing,
          at: override.at,
          by: (await names(tx, [override.by]))(override.by),
        },
      },
      today: date,
      status: o.status,
      name: o.name,
      procedureId: o.procedureId,
      surgeon: o.surgeon,
      date: fmt(o.date),
      startMinute: o.startMinute,
      durationMinutes: o.durationMinutes,
      room: o.room,
      anesthesia: o.anesthesia,
      side: o.side,
      urgent: o.urgent,
      startedAt: o.startedAt?.toISOString() ?? null,
      endedAt: o.endedAt?.toISOString() ?? null,
      cancelReason: o.cancelReason,
      report: o.report,
      findings: o.findings,
      complications: o.complications,
      bloodLossMl: o.bloodLossMl,
      specimens: o.specimens,
      postop: o.postop,
      reportBy: name(o.reportBy),
      reportAt: o.reportAt?.toISOString() ?? null,
      patient: {
        ...a.patient,
        birthDate: a.patient.birthDate ? fmt(a.patient.birthDate) : null,
      },
      stay: { id: a.id, status: a.status, admittedDay: fmt(a.admittedDay), branchId: a.branchId },
      bed: `${a.bed.ward} · ${a.bed.name}`,
      team: o.team.map((m) => ({
        role: m.role,
        providerId: m.providerId,
        name: m.provider?.name ?? m.name ?? '',
      })),
      checklist: CHECKLIST,
      /** Every signing; `current` marks the one that counts for its stage. */
      checks: o.checks.map((c) => ({
        id: c.id,
        stage: c.stage,
        answers: c.answers as Answers,
        note: c.note,
        by: name(c.signedBy),
        at: c.signedAt.toISOString(),
        current: newest.get(c.stage) === c.id,
      })),
      missing: STAGES.filter((s) => !newest.has(s)),
    };
  }

  /**
   * The day room by room, an operation running past midnight on both days. Without the right
   * to medical files (`records`) only time, room, surgeon, status and the patient's file.
   */
  async board(
    tx: TenantTx,
    ctx: Ctx,
    query: { date: string; branchId?: string },
    scope: BranchScope,
    records: BranchScope,
  ) {
    const day = toDate(query.date);
    const clock = await wallClock(tx, ctx.tenantId);
    const inScope = (branchId: string) =>
      inBranchScope(scope, branchId) && (!query.branchId || query.branchId === branchId);
    const rooms = (await this.rooms(tx)).filter((r) => inScope(r.branch.id));
    const rows = await tx.clinicOperation.findMany({
      where: {
        OR: [
          { date: { gte: toDate(addDays(query.date, -1)), lte: day } },
          { status: 'in_progress' },
        ],
      },
      include: {
        surgeon: { select: { name: true } },
        admission: {
          select: {
            id: true,
            branchId: true,
            patient: { select: { name: true, fileNo: true } },
          },
        },
      },
    });
    const start = absolute(day, 0);
    const required = await consentRequired(tx);
    const consents = await consentState(
      tx,
      rows.filter((o) => o.status === 'scheduled'),
      clock.today > query.date ? clock.today : query.date,
    );
    const shown = rows
      .filter((o) => inScope(o.admission.branchId))
      .flatMap((o) => {
        const span = held(o, clock);
        const today = o.date.getTime() === day.getTime();
        const runsInto =
          o.status !== 'cancelled' &&
          span !== null &&
          overlaps(span, { from: start, to: start + 1440 });
        if (!today && !runsInto) return [];
        const medical = inBranchScope(records, o.admission.branchId);
        const consent = consents.get(o.id);
        return [
          {
            roomId: o.roomId,
            at: span?.from ?? (o.startMinute === null ? Infinity : absolute(o.date, o.startMinute)),
            card: {
              id: o.id,
              admissionId: o.admission.id,
              date: fmt(o.date),
              startMinute: o.startMinute,
              durationMinutes: o.durationMinutes,
              status: o.status,
              surgeon: o.surgeon.name,
              // Whether the signed forms are there, without saying of what.
              consent:
                consent && (required || consent.any)
                  ? consent.missing.length
                    ? ('missing' as const)
                    : ('ok' as const)
                  : null,
              patient: o.admission.patient.name,
              fileNo: o.admission.patient.fileNo,
              medical: medical
                ? { name: o.name, anesthesia: o.anesthesia, side: o.side, urgent: o.urgent }
                : null,
            },
          },
        ];
      })
      .sort((a, b) => a.at - b.at || a.card.id.localeCompare(b.card.id));
    const of = (roomId: string | null) =>
      shown.filter((o) => o.roomId === roomId).map((o) => o.card);
    return {
      date: query.date,
      today: clock.today,
      rooms: rooms
        .map((r) => ({ ...r, operations: of(r.id) }))
        .filter((r) => r.isActive || r.operations.length),
      unassigned: of(null),
    };
  }
}
