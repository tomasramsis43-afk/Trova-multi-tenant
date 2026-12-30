// Attendance and grades of a class.
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { companyDay } from '../clinic/common.js';
import type { Ctx } from '../restaurant/common.js';
import type { Classes } from './access.js';
import { audit, findGroup, iso, lockGroup, requireClassKind } from './common.js';

export type Mark = 'present' | 'absent' | 'late' | 'excused';

export interface AssessmentInput {
  title: string;
  subjectId?: string | null;
  maxScore: string;
  date?: string;
}

@Injectable()
export class AcademicsService {
  private async roster(tx: TenantTx, groupId: string) {
    const places = await tx.scEnrollment.findMany({
      where: { groupId },
      select: { id: true, studentId: true, status: true, date: true, withdrawnOn: true },
    });
    const names = new Map(
      (
        await tx.scStudent.findMany({
          where: { id: { in: places.map((p) => p.studentId) } },
          select: { id: true, name: true },
        })
      ).map((s) => [s.id, s.name]),
    );
    return places
      .map((p) => ({ ...p, student: names.get(p.studentId) ?? '' }))
      .sort((a, b) => a.student.localeCompare(b.student, 'ar'));
  }

  /** Who was in the class on a day, with what was recorded for them. */
  private onDay<T extends { date: Date; withdrawnOn: Date | null }>(rows: T[], day: Date): T[] {
    return rows.filter((r) => r.date <= day && (!r.withdrawnOn || r.withdrawnOn >= day));
  }

  async attendance(tx: TenantTx, ctx: Ctx, scope: BranchScope, groupId: string, date?: string) {
    requireClassKind(await findGroup(tx, scope, groupId));
    const day = toDate(date ?? (await companyDay(tx, ctx.tenantId)));
    const roster = this.onDay(await this.roster(tx, groupId), day);
    const marks = new Map(
      (
        await tx.scAttendance.findMany({
          where: { date: day, enrollmentId: { in: roster.map((r) => r.id) } },
        })
      ).map((m) => [m.enrollmentId, m.status]),
    );
    return {
      date: iso(day),
      students: roster.map((r) => ({
        enrollmentId: r.id,
        student: r.student,
        status: marks.get(r.id) ?? null,
      })),
    };
  }

  async mark(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    groupId: string,
    date: string,
    marks: { enrollmentId: string; status: Mark; was?: Mark | null }[],
  ) {
    requireClassKind(await lockGroup(tx, scope, groupId));
    const day = toDate(date);
    if (day > toDate(await companyDay(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'ATTENDANCE_IN_FUTURE' });
    }
    const allowed = new Set(this.onDay(await this.roster(tx, groupId), day).map((r) => r.id));
    if (marks.some((m) => !allowed.has(m.enrollmentId))) {
      throw new NotFoundException({ code: 'ENROLLMENT_NOT_FOUND' });
    }
    const ids = marks.map((m) => m.enrollmentId);
    const now = new Map(
      (await tx.scAttendance.findMany({ where: { date: day, enrollmentId: { in: ids } } })).map(
        (a) => [a.enrollmentId, a.status],
      ),
    );
    if (
      marks.some(
        (m) =>
          m.was !== undefined &&
          (now.get(m.enrollmentId) ?? null) !== m.was &&
          now.get(m.enrollmentId) !== m.status,
      )
    ) {
      throw new ConflictException({ code: 'ATTENDANCE_CHANGED' });
    }
    await tx.scAttendance.deleteMany({ where: { date: day, enrollmentId: { in: ids } } });
    await tx.scAttendance.createMany({
      data: marks.map((m) => ({
        tenantId: ctx.tenantId,
        enrollmentId: m.enrollmentId,
        status: m.status,
        date: day,
      })),
    });
    await audit(tx, ctx, 'attendance.record', 'sc_group', groupId, { date, count: marks.length });
  }

  /** Every assessment of a class with each student's score. */
  async grades(tx: TenantTx, scope: BranchScope, groupId: string) {
    requireClassKind(await findGroup(tx, scope, groupId));
    const assessments = await tx.scAssessment.findMany({
      where: { groupId },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    });
    const scores = await tx.scScore.findMany({
      where: { assessmentId: { in: assessments.map((a) => a.id) } },
    });
    const roster = await this.roster(tx, groupId);
    const marked = new Set(scores.map((s) => s.enrollmentId));
    const subjects = new Map(
      (await tx.scSubject.findMany({ select: { id: true, name: true } })).map((s) => [
        s.id,
        s.name,
      ]),
    );
    return {
      assessments: assessments.map((a) => ({
        id: a.id,
        title: a.title,
        subject: a.subjectId ? (subjects.get(a.subjectId) ?? null) : null,
        maxScore: a.maxScore.toFixed(),
        date: iso(a.date),
      })),
      students: roster
        // Someone who left and has no score has nothing to show here.
        .filter((r) => r.status === 'active' || marked.has(r.id))
        .map((r) => ({
          enrollmentId: r.id,
          student: r.student,
          scores: Object.fromEntries(
            scores
              .filter((s) => s.enrollmentId === r.id)
              .map((s) => [s.assessmentId, s.score.toFixed()]),
          ),
        })),
    };
  }

  async createAssessment(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    groupId: string,
    input: AssessmentInput,
  ) {
    requireClassKind(await lockGroup(tx, scope, groupId));
    const date = toDate(input.date ?? (await companyDay(tx, ctx.tenantId)));
    if (input.subjectId) {
      const subject = await tx.scSubject.findUnique({
        where: { id: input.subjectId },
        select: { isActive: true },
      });
      if (!subject?.isActive) throw new BadRequestException({ code: 'SUBJECT_NOT_FOUND' });
    }
    const row = await tx.scAssessment.create({
      data: {
        tenantId: ctx.tenantId,
        groupId,
        subjectId: input.subjectId ?? null,
        title: input.title,
        maxScore: input.maxScore,
        date,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'assessment.create', 'sc_assessment', row.id, {});
    return row;
  }

  /** A null score takes the mark away. */
  async score(
    tx: TenantTx,
    ctx: Ctx,
    scope: BranchScope,
    assessmentId: string,
    scores: { enrollmentId: string; score: string | null }[],
  ) {
    const assessment = await tx.scAssessment.findUnique({ where: { id: assessmentId } });
    if (!assessment) throw new NotFoundException({ code: 'ASSESSMENT_NOT_FOUND' });
    await lockGroup(tx, scope, assessment.groupId);
    const roster = new Set((await this.roster(tx, assessment.groupId)).map((r) => r.id));
    for (const s of scores) {
      if (!roster.has(s.enrollmentId)) {
        throw new NotFoundException({ code: 'ENROLLMENT_NOT_FOUND' });
      }
      if (s.score !== null && compare(s.score, assessment.maxScore.toFixed()) > 0) {
        throw new BadRequestException({ code: 'SCORE_ABOVE_MAX' });
      }
    }
    await tx.scScore.deleteMany({
      where: { assessmentId, enrollmentId: { in: scores.map((s) => s.enrollmentId) } },
    });
    await tx.scScore.createMany({
      data: scores.flatMap((s) =>
        s.score === null
          ? []
          : [
              {
                tenantId: ctx.tenantId,
                assessmentId,
                enrollmentId: s.enrollmentId,
                score: s.score,
              },
            ],
      ),
    });
    await audit(tx, ctx, 'assessment.score', 'sc_assessment', assessmentId, {
      count: scores.length,
    });
  }

  /** A student's own record: their classes, attendance and marks. */
  async record(tx: TenantTx, scope: BranchScope, classes: Classes, studentId: string) {
    const student = await tx.scStudent.findUnique({
      where: { id: studentId },
      select: { id: true, name: true },
    });
    if (!student) throw new NotFoundException({ code: 'STUDENT_NOT_FOUND' });
    const found = await tx.scEnrollment.findMany({
      where: {
        studentId,
        ...(scope.kind === 'company' ? {} : { branchId: { in: [...scope.ids] } }),
      },
      orderBy: { createdAt: 'desc' },
    });
    // A teacher sees the student's record in their own classes only.
    const places = found.filter((p) => classes.sees({ id: p.groupId, branchId: p.branchId }));
    if (!classes.all && !places.length) {
      throw new NotFoundException({ code: 'STUDENT_NOT_FOUND' });
    }
    const groups = new Map(
      (
        await tx.scGroup.findMany({
          where: { id: { in: places.map((p) => p.groupId) } },
          select: { id: true, name: true, kind: true },
        })
      ).map((g) => [g.id, g]),
    );
    const ids = places.map((p) => p.id);
    const tallies = await tx.scAttendance.groupBy({
      by: ['enrollmentId', 'status'],
      where: { enrollmentId: { in: ids } },
      _count: true,
    });
    const scores = await tx.scScore.findMany({ where: { enrollmentId: { in: ids } } });
    const assessments = new Map(
      (
        await tx.scAssessment.findMany({
          where: { id: { in: scores.map((s) => s.assessmentId) } },
        })
      ).map((a) => [a.id, a]),
    );
    return {
      id: student.id,
      name: student.name,
      enrollments: places.map((p) => ({
        id: p.id,
        number: p.number,
        group: groups.get(p.groupId)?.name ?? '',
        kind: groups.get(p.groupId)?.kind ?? 'class',
        status: p.status,
        date: iso(p.date),
        attendance: Object.fromEntries(
          tallies.filter((t) => t.enrollmentId === p.id).map((t) => [t.status, t._count]),
        ),
        scores: scores
          .filter((s) => s.enrollmentId === p.id)
          .map((s) => {
            const a = assessments.get(s.assessmentId)!;
            return { title: a.title, score: s.score.toFixed(), maxScore: a.maxScore.toFixed() };
          }),
      })),
    };
  }
}
