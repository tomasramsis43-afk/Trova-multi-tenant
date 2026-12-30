// Classes (courses) and students: who studies where.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import { requireExact } from '../real-estate/common.js';
import { expectBranch, type Ctx } from '../restaurant/common.js';
import type { Classes } from './access.js';
import { audit, findGroup, iso, lockGroup } from './common.js';
import { checkTeacher, lockTimetable, recheckGroup } from './timetable.service.js';

export interface GroupInput {
  branchId: string;
  name: string;
  level?: string | null;
  teacher?: string | null;
  teacherId?: string | null;
  kind?: 'class' | 'bus';
  plate?: string | null;
  driverPhone?: string | null;
  fee: string;
  startsOn: string;
  endsOn?: string | null;
  capacity?: number | null;
}
export interface StudentInput {
  name: string;
  customerId: string;
  idNumber?: string | null;
  birthDate?: string | null;
  notes?: string | null;
}

@Injectable()
export class RegistryService {
  private async teacherNames(tx: TenantTx) {
    const teachers = await tx.scTeacher.findMany({ select: { id: true, name: true } });
    return new Map(teachers.map((t) => [t.id, t.name]));
  }

  async groups(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    money: boolean,
    classes: Classes,
    kind?: 'class' | 'bus',
  ) {
    const all = await tx.scGroup.findMany({
      where: { ...branchWhere(scope), ...(kind ? { kind } : {}) },
      orderBy: [{ isActive: 'desc' }, { startsOn: 'desc' }, { name: 'asc' }],
      take: 500,
    });
    const groups = all.filter((g) => classes.sees(g));
    const teachers = await this.teacherNames(tx);
    const ids = groups.map((g) => g.id);
    const counts = new Map(
      (
        await tx.scEnrollment.groupBy({
          by: ['groupId'],
          where: { groupId: { in: ids }, status: 'active' },
          _count: true,
        })
      ).map((c) => [c.groupId, c._count]),
    );
    const today = toDate(await companyDay(tx, ctx.tenantId));
    const marked = new Set(
      (
        await tx.scAttendance.findMany({
          where: { date: today },
          select: { enrollmentId: true },
        })
      ).map((a) => a.enrollmentId),
    );
    const places = await tx.scEnrollment.findMany({
      where: { groupId: { in: ids }, status: 'active' },
      select: { id: true, groupId: true },
    });
    const taken = new Set(places.filter((p) => marked.has(p.id)).map((p) => p.groupId));
    return groups.map((g) => ({
      ...this.shape(g, money, teachers),
      students: counts.get(g.id) ?? 0,
      /** Running today: attendance can be taken. */
      running: g.isActive && g.startsOn <= today && (!g.endsOn || g.endsOn >= today),
      attendanceToday: taken.has(g.id),
    }));
  }

  private shape(
    g: {
      id: string;
      branchId: string;
      name: string;
      level: string | null;
      teacher: string | null;
      teacherId: string | null;
      kind: string;
      plate: string | null;
      driverPhone: string | null;
      fee: { toFixed(): string };
      startsOn: Date;
      endsOn: Date | null;
      capacity: number | null;
      isActive: boolean;
    },
    money: boolean,
    teachers: Map<string, string>,
  ) {
    return {
      id: g.id,
      branchId: g.branchId,
      name: g.name,
      level: g.level,
      teacher: (g.teacherId && teachers.get(g.teacherId)) || g.teacher,
      teacherId: g.teacherId,
      kind: g.kind,
      plate: g.plate,
      driverPhone: g.driverPhone,
      fee: money ? g.fee.toFixed() : null,
      startsOn: iso(g.startsOn),
      endsOn: g.endsOn ? iso(g.endsOn) : null,
      capacity: g.capacity,
      isActive: g.isActive,
    };
  }

  /** One class with the students in it. */
  async group(tx: TenantTx, scope: BranchScope, id: string, money: boolean, contacts: boolean) {
    const g = await findGroup(tx, scope, id);
    const places = await tx.scEnrollment.findMany({
      where: { groupId: id },
      orderBy: { createdAt: 'asc' },
    });
    const students = new Map(
      (
        await tx.scStudent.findMany({
          where: { id: { in: places.map((p) => p.studentId) } },
          select: { id: true, name: true },
        })
      ).map((s) => [s.id, s.name]),
    );
    // A route's list is what the driver is handed: where each rider boards and whom to phone.
    const bus = g.kind === 'bus';
    const phones = new Map(
      bus && contacts
        ? (
            await tx.customer.findMany({
              where: { id: { in: places.map((p) => p.customerId) } },
              select: { id: true, phone: true },
            })
          ).map((c) => [c.id, c.phone])
        : [],
    );
    return {
      ...this.shape(g, money, await this.teacherNames(tx)),
      enrollments: places
        .map((p) => ({
          id: p.id,
          studentId: p.studentId,
          student: students.get(p.studentId) ?? '',
          number: p.number,
          status: p.status,
          ...(bus ? { pickup: p.notes, phone: phones.get(p.customerId) ?? null } : {}),
        }))
        .sort((a, b) => a.student.localeCompare(b.student, 'ar')),
    };
  }

  private async checkGroup(tx: TenantTx, input: Partial<GroupInput>): Promise<void> {
    if (input.fee !== undefined) await requireExact(tx, input.fee);
    if (input.startsOn && input.endsOn && input.endsOn < input.startsOn) {
      throw new BadRequestException({ code: 'DATES_INVALID' });
    }
  }

  async createGroup(tx: TenantTx, ctx: Ctx, scope: BranchScope, input: GroupInput) {
    if (scope.kind !== 'company' && !scope.ids.has(input.branchId)) {
      throw new NotFoundException({ code: 'BRANCH_NOT_FOUND' });
    }
    await expectBranch(tx, input.branchId);
    await this.checkGroup(tx, input);
    if (input.teacherId) await checkTeacher(tx, input.teacherId);
    if (input.kind === 'bus' && input.teacherId) {
      throw new BadRequestException({ code: 'GROUP_NOT_CLASS' });
    }
    const row = await tx.scGroup.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        startsOn: toDate(input.startsOn),
        endsOn: input.endsOn ? toDate(input.endsOn) : null,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'group.create', 'sc_group', row.id, {});
    return row;
  }

  async updateGroup(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    id: string,
    input: Partial<Omit<GroupInput, 'branchId'>> & { isActive?: boolean },
  ) {
    const g = await lockGroup(tx, scope, id);
    await this.checkGroup(tx, {
      startsOn: iso(g.startsOn),
      endsOn: g.endsOn ? iso(g.endsOn) : null,
      ...input,
    });
    if (input.capacity != null) {
      const taken = await tx.scEnrollment.count({ where: { groupId: id, status: 'active' } });
      if (compare(String(taken), String(input.capacity)) > 0) {
        throw new ConflictException({ code: 'GROUP_FULL' });
      }
    }
    if (input.teacherId && input.teacherId !== g.teacherId) await checkTeacher(tx, input.teacherId);
    if (g.kind === 'bus' && input.teacherId) {
      throw new BadRequestException({ code: 'GROUP_NOT_CLASS' });
    }
    const { startsOn, endsOn, ...rest } = input;
    await tx.scGroup.update({
      where: { id },
      data: {
        ...rest,
        ...(startsOn ? { startsOn: toDate(startsOn) } : {}),
        ...(endsOn !== undefined ? { endsOn: endsOn ? toDate(endsOn) : null } : {}),
      },
      select: { id: true },
    });
    // New dates, or a class switched back on, may put its lessons on top of another's.
    if (startsOn || endsOn !== undefined || input.isActive) {
      await lockTimetable(tx, ctx.tenantId);
      await recheckGroup(tx, id);
    }
    await audit(tx, ctx, 'group.update', 'sc_group', id, {});
  }

  /** `manage`: the full ID number; others see only its end. */
  async students(tx: TenantTx, manage: boolean, classes: Classes, search?: string) {
    let ids: string[] | null = null;
    if (!classes.all) {
      const groups = await tx.scGroup.findMany({ select: { id: true, branchId: true } });
      const places = await tx.scEnrollment.findMany({
        where: { groupId: { in: groups.filter((g) => classes.sees(g)).map((g) => g.id) } },
        select: { studentId: true },
      });
      ids = places.map((p) => p.studentId);
    }
    const students = await tx.scStudent.findMany({
      where: {
        ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
        ...(ids ? { id: { in: ids } } : {}),
      },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      take: 500,
    });
    const payers = new Map(
      (
        await tx.customer.findMany({
          where: { id: { in: students.map((s) => s.customerId) } },
          select: { id: true, nameAr: true, phone: true },
        })
      ).map((c) => [c.id, c]),
    );
    return students.map((s) => ({
      id: s.id,
      name: s.name,
      customerId: s.customerId,
      payer: payers.get(s.customerId)?.nameAr ?? '',
      phone: payers.get(s.customerId)?.phone ?? null,
      idNumber: s.idNumber && !manage ? `••••${s.idNumber.slice(-4)}` : s.idNumber,
      birthDate: s.birthDate ? iso(s.birthDate) : null,
      notes: s.notes,
      isActive: s.isActive,
    }));
  }

  private async checkPayer(tx: TenantTx, customerId: string): Promise<void> {
    const customer = await tx.customer.findUnique({
      where: { id: customerId },
      select: { isActive: true },
    });
    if (!customer?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
  }

  async createStudent(tx: TenantTx, ctx: Ctx, input: StudentInput) {
    await this.checkPayer(tx, input.customerId);
    const row = await tx.scStudent.create({
      data: {
        ...input,
        tenantId: ctx.tenantId,
        birthDate: input.birthDate ? toDate(input.birthDate) : null,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'student.create', 'sc_student', row.id, {});
    return row;
  }

  async updateStudent(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: Partial<StudentInput> & { isActive?: boolean },
  ) {
    if (input.customerId) await this.checkPayer(tx, input.customerId);
    const { birthDate, ...rest } = input;
    const { count } = await tx.scStudent.updateMany({
      where: { id },
      data: {
        ...rest,
        ...(birthDate !== undefined ? { birthDate: birthDate ? toDate(birthDate) : null } : {}),
      },
    });
    if (!count) throw new NotFoundException({ code: 'STUDENT_NOT_FOUND' });
    await audit(tx, ctx, 'student.update', 'sc_student', id, {});
  }
}
