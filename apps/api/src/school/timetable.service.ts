// Subjects, teachers and the weekly timetable. One class, one teacher and one room hold one lesson
// at a time.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { people } from '../maintenance/common.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { inBranchScope } from '../authz/branch-scope.js';
import type { Ctx } from '../restaurant/common.js';
import type { Classes } from './access.js';
import { audit, findGroup, lockGroup, requireClassKind } from './common.js';

export interface PeriodInput {
  subjectId: string;
  teacherId?: string | null;
  weekday: number;
  /** 'HH:MM' */
  starts: string;
  ends: string;
  room?: string | null;
}
export interface TeacherInput {
  name: string;
  userId?: string | null;
}

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const clock = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Writers of the timetable take turns, so two lessons are never added into one slot at once. */
export async function lockTimetable(tx: TenantTx, tenantId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sc_timetable:${tenantId}`}, 0))`;
}

interface Dated {
  id: string;
  branchId: string;
  name: string;
  startsOn: Date;
  endsOn: Date | null;
}
const runTogether = (a: Dated, b: Dated) =>
  (!b.endsOn || a.startsOn <= b.endsOn) && (!a.endsOn || b.startsOn <= a.endsOn);

interface Slot {
  id?: string;
  teacherId: string | null;
  weekday: number;
  startsMin: number;
  endsMin: number;
  room: string | null;
}

/**
 * Refuses a lesson that would put its class, teacher or room in two places at once. Only classes
 * that are on and whose dates meet count.
 */
export async function checkSlot(tx: TenantTx, group: Dated, slot: Slot): Promise<void> {
  const near = await tx.scPeriod.findMany({
    where: {
      weekday: slot.weekday,
      startsMin: { lt: slot.endsMin },
      endsMin: { gt: slot.startsMin },
      ...(slot.id ? { id: { not: slot.id } } : {}),
    },
  });
  if (!near.length) return;
  const groups = new Map(
    (
      await tx.scGroup.findMany({
        where: { id: { in: near.map((p) => p.groupId) }, isActive: true },
        select: { id: true, branchId: true, name: true, startsOn: true, endsOn: true },
      })
    ).map((g) => [g.id, g]),
  );
  const room = slot.room?.trim().toLowerCase();
  for (const p of near) {
    const other = groups.get(p.groupId);
    const same = p.groupId === group.id;
    if (!same && (!other || !runTogether(group, other))) continue;
    const info = {
      group: (other ?? group).name,
      starts: clock(p.startsMin),
      ends: clock(p.endsMin),
    };
    if (same) throw new ConflictException({ code: 'PERIOD_CLASS_BUSY', ...info });
    if (slot.teacherId && p.teacherId === slot.teacherId) {
      throw new ConflictException({ code: 'PERIOD_TEACHER_BUSY', ...info });
    }
    if (room && other!.branchId === group.branchId && p.room?.trim().toLowerCase() === room) {
      throw new ConflictException({ code: 'PERIOD_ROOM_BUSY', ...info });
    }
  }
}

/** Every lesson of a class checked again, after its dates or its state changed. */
export async function recheckGroup(tx: TenantTx, groupId: string): Promise<void> {
  const group = await tx.scGroup.findUniqueOrThrow({ where: { id: groupId } });
  if (!group.isActive) return;
  for (const p of await tx.scPeriod.findMany({ where: { groupId } })) {
    await checkSlot(tx, group, p);
  }
}

export async function checkTeacher(tx: TenantTx, teacherId: string): Promise<void> {
  const teacher = await tx.scTeacher.findUnique({
    where: { id: teacherId },
    select: { isActive: true },
  });
  if (!teacher?.isActive) throw new BadRequestException({ code: 'TEACHER_NOT_FOUND' });
}

@Injectable()
export class TimetableService {
  async subjects(tx: TenantTx) {
    return tx.scSubject.findMany({
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      select: { id: true, name: true, isActive: true },
    });
  }

  private async freeName(tx: TenantTx, name: string, id?: string) {
    const taken = await tx.scSubject.count({
      where: { name: { equals: name, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) },
    });
    if (taken) throw new ConflictException({ code: 'SUBJECT_EXISTS' });
  }

  async createSubject(tx: TenantTx, ctx: Ctx, name: string) {
    await lockTimetable(tx, ctx.tenantId);
    await this.freeName(tx, name);
    const row = await tx.scSubject.create({
      data: { tenantId: ctx.tenantId, name },
      select: { id: true },
    });
    await audit(tx, ctx, 'subject.create', 'sc_subject', row.id, {});
    return row;
  }

  async updateSubject(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { name?: string; isActive?: boolean },
  ) {
    await lockTimetable(tx, ctx.tenantId);
    if (input.name) await this.freeName(tx, input.name, id);
    const { count } = await tx.scSubject.updateMany({ where: { id }, data: input });
    if (!count) throw new NotFoundException({ code: 'SUBJECT_NOT_FOUND' });
    await audit(tx, ctx, 'subject.update', 'sc_subject', id, {});
  }

  /** `manage`: with each teacher's sign-in and the members who may be given one. */
  async teachers(tx: TenantTx, ctx: Ctx, manage: boolean) {
    const teachers = await tx.scTeacher.findMany({
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    const members = manage
      ? await tx.membership.findMany({
          where: { tenantId: ctx.tenantId, status: 'active', expiresAt: null },
          select: { userId: true },
        })
      : [];
    const person = await people(tx, [
      ...teachers.map((t) => t.userId),
      ...members.map((m) => m.userId),
    ]);
    return {
      teachers: teachers.map((t) => ({
        id: t.id,
        name: t.name,
        isActive: t.isActive,
        ...(manage ? { userId: t.userId, user: person(t.userId)?.email ?? null } : {}),
      })),
      members: members
        .flatMap((m) => person(m.userId) ?? [])
        .sort((a, b) => a.email.localeCompare(b.email)),
    };
  }

  private async checkUser(tx: TenantTx, ctx: Ctx, userId: string, id?: string) {
    const member = await tx.membership.count({
      where: { tenantId: ctx.tenantId, userId, status: 'active', expiresAt: null },
    });
    if (!member) throw new BadRequestException({ code: 'MEMBER_NOT_FOUND' });
    const taken = await tx.scTeacher.count({
      where: { userId, ...(id ? { id: { not: id } } : {}) },
    });
    if (taken) throw new ConflictException({ code: 'MEMBER_IS_TEACHER' });
  }

  async createTeacher(tx: TenantTx, ctx: Ctx, input: TeacherInput) {
    await lockTimetable(tx, ctx.tenantId);
    if (input.userId) await this.checkUser(tx, ctx, input.userId);
    const row = await tx.scTeacher.create({
      data: { tenantId: ctx.tenantId, name: input.name, userId: input.userId ?? null },
      select: { id: true },
    });
    await audit(tx, ctx, 'teacher.create', 'sc_teacher', row.id, {});
    return row;
  }

  async updateTeacher(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: Partial<TeacherInput> & { isActive?: boolean },
  ) {
    await lockTimetable(tx, ctx.tenantId);
    if (input.userId) await this.checkUser(tx, ctx, input.userId, id);
    const { count } = await tx.scTeacher.updateMany({ where: { id }, data: input });
    if (!count) throw new NotFoundException({ code: 'TEACHER_NOT_FOUND' });
    await audit(tx, ctx, 'teacher.update', 'sc_teacher', id, {});
  }

  /** The lessons of the classes the member may see, in week order. */
  async timetable(
    tx: TenantTx,
    scope: BranchScope,
    classes: Classes,
    filter: { groupId?: string; teacherId?: string },
  ) {
    const periods = await tx.scPeriod.findMany({
      where: filter,
      orderBy: [{ weekday: 'asc' }, { startsMin: 'asc' }],
    });
    const groups = new Map(
      (
        await tx.scGroup.findMany({
          where: { id: { in: periods.map((p) => p.groupId) }, isActive: true },
          select: { id: true, branchId: true, name: true },
        })
      )
        .filter((g) => inBranchScope(scope, g.branchId) && classes.sees(g))
        .map((g) => [g.id, g.name]),
    );
    const subjects = new Map(
      (await tx.scSubject.findMany({ select: { id: true, name: true } })).map((s) => [
        s.id,
        s.name,
      ]),
    );
    const teachers = new Map(
      (await tx.scTeacher.findMany({ select: { id: true, name: true } })).map((t) => [
        t.id,
        t.name,
      ]),
    );
    return periods
      .filter((p) => groups.has(p.groupId))
      .map((p) => ({
        id: p.id,
        groupId: p.groupId,
        group: groups.get(p.groupId)!,
        subjectId: p.subjectId,
        subject: subjects.get(p.subjectId) ?? '',
        teacherId: p.teacherId,
        teacher: p.teacherId ? (teachers.get(p.teacherId) ?? '') : null,
        weekday: p.weekday,
        starts: clock(p.startsMin),
        ends: clock(p.endsMin),
        room: p.room,
      }));
  }

  private async slotOf(tx: TenantTx, input: PeriodInput) {
    const subject = await tx.scSubject.findUnique({
      where: { id: input.subjectId },
      select: { isActive: true },
    });
    if (!subject?.isActive) throw new BadRequestException({ code: 'SUBJECT_NOT_FOUND' });
    if (input.teacherId) await checkTeacher(tx, input.teacherId);
    const slot = {
      subjectId: input.subjectId,
      teacherId: input.teacherId ?? null,
      weekday: input.weekday,
      startsMin: minutes(input.starts),
      endsMin: minutes(input.ends),
      room: input.room ?? null,
    };
    if (slot.endsMin <= slot.startsMin) throw new BadRequestException({ code: 'TIMES_INVALID' });
    return slot;
  }

  async addPeriod(tx: TenantTx, ctx: Ctx, scope: BranchScope, groupId: string, input: PeriodInput) {
    const group = await lockGroup(tx, scope, groupId);
    requireClassKind(group);
    if (!group.isActive) throw new ConflictException({ code: 'GROUP_CLOSED' });
    await lockTimetable(tx, ctx.tenantId);
    const slot = await this.slotOf(tx, input);
    await checkSlot(tx, group, slot);
    const row = await tx.scPeriod.create({
      data: { tenantId: ctx.tenantId, groupId, ...slot },
      select: { id: true },
    });
    await audit(tx, ctx, 'period.create', 'sc_period', row.id, {});
    return row;
  }

  private async period(tx: TenantTx, scope: BranchScope, id: string) {
    const period = await tx.scPeriod.findUnique({ where: { id } });
    if (!period) throw new NotFoundException({ code: 'PERIOD_NOT_FOUND' });
    const group = await findGroup(tx, scope, period.groupId);
    return { period, group };
  }

  async removePeriod(tx: TenantTx, ctx: Ctx, scope: BranchScope, id: string) {
    const { period } = await this.period(tx, scope, id);
    await lockTimetable(tx, ctx.tenantId);
    await tx.scPeriod.deleteMany({ where: { id: period.id } });
    await audit(tx, ctx, 'period.delete', 'sc_period', id, {});
  }
}
