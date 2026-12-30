// One guardian's children: the sibling discount and the family's statement. Also the school's
// settings and a student's certificate.
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import type { Ctx } from '../restaurant/common.js';
import { audit, iso, requireClassKind } from './common.js';
import { markName, type SettingsInput, settingsOf } from './family-rules.js';
import { FeesService } from './fees.service.js';

const share = (score: number, max: number) => Math.round((score / max) * 10_000) / 100;

@Injectable()
export class FamilyService {
  constructor(private readonly fees: FeesService) {}

  async saveSettings(tx: TenantTx, ctx: Ctx, input: SettingsInput) {
    const { excellentFrom, veryGoodFrom, goodFrom, passFrom } = input;
    if (!(excellentFrom > veryGoodFrom && veryGoodFrom > goodFrom && goodFrom > passFrom)) {
      throw new BadRequestException({ code: 'GRADES_INVALID' });
    }
    await tx.scSettings.upsert({
      where: { tenantId: ctx.tenantId },
      create: { tenantId: ctx.tenantId, ...input },
      update: input,
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'settings.update', 'sc_settings', ctx.tenantId, {});
  }

  /** Every child of one guardian with what each enrolment owes. */
  async statement(tx: TenantTx, scope: BranchScope, customerId: string) {
    const guardian = await tx.customer.findUnique({
      where: { id: customerId },
      select: { nameAr: true, phone: true },
    });
    // What an enrolment owes stays with who it was made for, even after the guardian changes.
    const places = (
      await tx.scEnrollment.findMany({
        where: { customerId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, studentId: true, branchId: true },
      })
    ).filter((p) => inBranchScope(scope, p.branchId));
    const students = guardian
      ? await tx.scStudent.findMany({
          where: { OR: [{ customerId }, { id: { in: places.map((p) => p.studentId) } }] },
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        })
      : [];
    if (!guardian || !students.length) {
      throw new NotFoundException({ code: 'GUARDIAN_NOT_FOUND' });
    }
    let agreed = '0';
    let paid = '0';
    let open = '0';
    const enrollments = [];
    for (const p of places) {
      const e = await this.fees.get(tx, scope, p.id);
      const live = e.installments.filter((i) => !i.cancelled);
      const sum = (pick: (i: (typeof live)[number]) => string) =>
        live.reduce((all, i) => add(all, pick(i)), '0');
      const owed = sum((i) => i.open);
      const took = sum((i) => i.paid);
      agreed = add(agreed, owed, took);
      paid = add(paid, took);
      open = add(open, owed);
      enrollments.push({
        id: e.id,
        number: e.number,
        studentId: p.studentId,
        student: e.student,
        group: e.group,
        status: e.status,
        discount: e.discount,
        installments: e.installments.filter((i) => !i.cancelled),
      });
    }
    return {
      customerId,
      name: guardian.nameAr,
      phone: guardian.phone,
      students,
      enrollments,
      totals: { agreed, paid, open },
    };
  }

  /** A student's marks in one class: each subject, the whole, and the attendance. */
  async certificate(tx: TenantTx, enrollmentId: string) {
    const e = await tx.scEnrollment.findUniqueOrThrow({ where: { id: enrollmentId } });
    const student = await tx.scStudent.findUniqueOrThrow({
      where: { id: e.studentId },
      select: { name: true },
    });
    const group = await tx.scGroup.findUniqueOrThrow({ where: { id: e.groupId } });
    requireClassKind(group);
    const scores = await tx.scScore.findMany({ where: { enrollmentId } });
    const assessments = new Map(
      (
        await tx.scAssessment.findMany({
          where: { id: { in: scores.map((s) => s.assessmentId) } },
        })
      ).map((a) => [a.id, a]),
    );
    const names = new Map(
      (await tx.scSubject.findMany({ select: { id: true, name: true } })).map((s) => [
        s.id,
        s.name,
      ]),
    );
    const settings = await settingsOf(tx);
    const sums = new Map<string, { score: string; max: string }>();
    let score = '0';
    let max = '0';
    for (const s of scores) {
      const a = assessments.get(s.assessmentId)!;
      const key = (a.subjectId && names.get(a.subjectId)) || '';
      const sum = sums.get(key) ?? { score: '0', max: '0' };
      sum.score = add(sum.score, s.score.toFixed());
      sum.max = add(sum.max, a.maxScore.toFixed());
      sums.set(key, sum);
      score = add(score, s.score.toFixed());
      max = add(max, a.maxScore.toFixed());
    }
    const line = (sum: { score: string; max: string }) => {
      const percent = share(Number(sum.score), Number(sum.max));
      return { ...sum, percent, mark: markName(percent, settings) };
    };
    const tallies = await tx.scAttendance.groupBy({
      by: ['status'],
      where: { enrollmentId },
      _count: true,
    });
    return {
      student: student.name,
      group: group.name,
      level: group.level,
      startsOn: iso(group.startsOn),
      endsOn: group.endsOn ? iso(group.endsOn) : null,
      number: e.number,
      subjects: [...sums]
        // Assessments with no subject are named last, together.
        .sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b, 'ar')))
        .map(([subject, sum]) => ({ subject: subject || null, ...line(sum) })),
      total: scores.length ? line({ score, max }) : null,
      attendance: Object.fromEntries(tallies.map((t) => [t.status, t._count])),
    };
  }
}
