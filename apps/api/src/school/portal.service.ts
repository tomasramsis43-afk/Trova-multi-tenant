// What a guardian sees through their link, and what they send back.
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { toDate } from '../accounting/dates.js';
import { companyDay } from '../clinic/common.js';
import { iso } from './common.js';
import { FeesService } from './fees.service.js';
import { clock } from './timetable.service.js';

/** How many messages from one guardian may wait at once, so a link cannot flood the desk. */
const MAX_OPEN = 5;
/** How long after a class ends it still shows, when nothing of it is left to pay. */
const DAYS_AFTER = 180;

const gone = () => new NotFoundException({ code: 'PORTAL_LINK_NOT_FOUND' });

@Injectable()
export class GuardianPortalService {
  constructor(private readonly fees: FeesService) {}

  private async customerOf(tx: TenantTx, tokenHash: string): Promise<string> {
    const link = await tx.scGuardianLink.findFirst({
      where: { tokenHash, revokedAt: null },
      select: { customerId: true },
    });
    if (!link) throw gone();
    return link.customerId;
  }

  async view(tx: TenantTx, tenantId: string, tokenHash: string) {
    const customerId = await this.customerOf(tx, tokenHash);
    const [company, guardian] = await Promise.all([
      tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { tradeName: true, legalName: true, baseCurrency: true },
      }),
      tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { nameAr: true } }),
    ]);
    const today = await companyDay(tx, tenantId);
    const old = +toDate(today) - DAYS_AFTER * 86_400_000;
    // A child's lessons and marks are for who is their guardian now; what an enrolment owes stays
    // with who it was made for.
    const mine = await tx.scStudent.findMany({
      where: { customerId },
      select: { id: true },
    });
    const children = new Set(mine.map((s) => s.id));
    const places = await tx.scEnrollment.findMany({
      where: { OR: [{ customerId }, { studentId: { in: [...children] } }] },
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
    const groups = new Map(
      (await tx.scGroup.findMany({ where: { id: { in: places.map((p) => p.groupId) } } })).map(
        (g) => [g.id, g],
      ),
    );
    const subjects = new Map(
      (await tx.scSubject.findMany({ select: { id: true, name: true } })).map((s) => [
        s.id,
        s.name,
      ]),
    );
    const shown = [];
    const groupIds = new Set<string>();
    for (const p of places) {
      const g = groups.get(p.groupId)!;
      const owes = p.customerId === customerId;
      const money = owes
        ? (await this.fees.get(tx, { kind: 'company' }, p.id)).installments
            .filter((i) => !i.cancelled)
            .map((i) => ({
              dueDate: i.dueDate,
              amount: i.amount,
              paid: i.paid,
              open: i.open,
              overdue: Number(i.open) > 0 && i.dueDate < today,
            }))
        : [];
      // A class switched off (after promotion, say) is over even with no end date.
      const current = p.status === 'active' && g.isActive && (!g.endsOn || +g.endsOn >= old);
      if (!current && !money.some((i) => Number(i.open) > 0)) continue;
      const teaches = children.has(p.studentId) && current;
      if (teaches) groupIds.add(g.id);
      let lessons = null;
      if (teaches && g.kind === 'class') {
        const tallies = await tx.scAttendance.groupBy({
          by: ['status'],
          where: { enrollmentId: p.id },
          _count: true,
        });
        const absences = await tx.scAttendance.findMany({
          where: { enrollmentId: p.id, status: { in: ['absent', 'late'] } },
          orderBy: { date: 'desc' },
          take: 10,
          select: { date: true, status: true },
        });
        const scores = await tx.scScore.findMany({ where: { enrollmentId: p.id } });
        const assessments = new Map(
          (
            await tx.scAssessment.findMany({
              where: { id: { in: scores.map((s) => s.assessmentId) } },
            })
          ).map((a) => [a.id, a]),
        );
        const periods = await tx.scPeriod.findMany({
          where: { groupId: g.id },
          orderBy: [{ weekday: 'asc' }, { startsMin: 'asc' }],
        });
        lessons = {
          attendance: Object.fromEntries(tallies.map((t) => [t.status, t._count])),
          absences: absences.map((a) => ({ date: iso(a.date), status: a.status })),
          scores: scores
            .map((s) => {
              const a = assessments.get(s.assessmentId)!;
              return {
                title: a.title,
                subject: (a.subjectId && subjects.get(a.subjectId)) || null,
                date: iso(a.date),
                score: s.score.toFixed(),
                maxScore: a.maxScore.toFixed(),
              };
            })
            .sort((a, b) => b.date.localeCompare(a.date)),
          timetable: periods.map((t) => ({
            weekday: t.weekday,
            starts: clock(t.startsMin),
            ends: clock(t.endsMin),
            subject: subjects.get(t.subjectId) ?? '',
          })),
        };
      }
      shown.push({
        student: students.get(p.studentId) ?? '',
        group: g.name,
        kind: g.kind,
        current,
        lessons,
        bus:
          teaches && g.kind === 'bus'
            ? { driver: g.teacher, phone: g.driverPhone, plate: g.plate, pickup: p.notes }
            : null,
        installments: money,
      });
    }
    const messages = await tx.scMessage.findMany({
      where: {
        OR: [
          { customerId },
          { direction: 'out', customerId: null, groupId: { in: [...groupIds] } },
          // To everyone: for families with a child here now.
          ...(groupIds.size ? [{ direction: 'out', customerId: null, groupId: null }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return {
      company: company.tradeName ?? company.legalName,
      currency: company.baseCurrency,
      guardian: guardian.nameAr,
      places: shown,
      messages: messages.map((m) => ({
        direction: m.direction,
        group: m.groupId ? (groups.get(m.groupId)?.name ?? null) : null,
        body: m.body,
        at: m.createdAt.toISOString(),
      })),
    };
  }

  async write(tx: TenantTx, tenantId: string, tokenHash: string, body: string) {
    const customerId = await this.customerOf(tx, tokenHash);
    // One at a time for a family, so the limit holds under a burst.
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = ${customerId}::uuid FOR UPDATE`;
    const waiting = await tx.scMessage.count({
      where: { customerId, direction: 'in', readAt: null },
    });
    if (waiting >= MAX_OPEN) throw new HttpException({ code: 'TOO_MANY_MESSAGES' }, 429);
    await tx.scMessage.create({
      data: { tenantId, direction: 'in', customerId, body },
      select: { id: true },
    });
  }
}
