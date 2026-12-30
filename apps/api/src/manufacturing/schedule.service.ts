import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { today } from '../projects/projects.service.js';
import { fmt } from '../accounting/dates.js';
import { addDays, HORIZON_DAYS, schedule, weekday, type Centre } from './capacity.js';

/** Open production orders laid on the work centres' capacity, day by day. */
@Injectable()
export class ScheduleService {
  async view(tx: TenantTx, tenantId: string, days: number) {
    const from = await today(tx, tenantId);
    const { timezone } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { timezone: true },
    });
    const centres = await tx.mfgWorkCentre.findMany({
      where: { isActive: true },
      include: { equipment: { select: { id: true, name: true } } },
      orderBy: { name: 'asc' },
    });
    const machines = centres.flatMap((c) => (c.equipmentId ? [c.equipmentId] : []));

    // A stop with no end holds while its maintenance order is open.
    const stopped = machines.length
      ? await tx.$queryRaw<{ equipmentId: string; day: string; minutes: number }[]>`
          SELECT m.equipment_id AS "equipmentId", to_char(d.day, 'YYYY-MM-DD') AS day,
                 sum(extract(epoch FROM
                       least(coalesce(m.down_to, 'infinity'),
                             (d.day + interval '1 day') AT TIME ZONE ${timezone})
                       - greatest(m.down_from, d.day AT TIME ZONE ${timezone})) / 60)::float8
                   AS minutes
            FROM generate_series(${from}::date::timestamp,
                                 ${addDays(from, HORIZON_DAYS)}::date::timestamp,
                                 interval '1 day') AS d(day)
            JOIN maint_orders m
              ON m.equipment_id = ANY(${machines}::uuid[]) AND m.status <> 'cancelled'
             AND (m.down_to IS NOT NULL OR m.status IN ('open', 'in_progress'))
             AND m.down_from < (d.day + interval '1 day') AT TIME ZONE ${timezone}
             AND coalesce(m.down_to, 'infinity') > d.day AT TIME ZONE ${timezone}
           GROUP BY m.equipment_id, d.day`
      : [];
    const due = await tx.maintPlan.findMany({
      where: { equipmentId: { in: machines }, isActive: true },
      select: { equipmentId: true, title: true, nextDue: true },
    });

    const plan: Centre[] = centres.map((c) => ({
      id: c.id,
      capacity: c.dailyHours ? Number(c.dailyHours) * 60 : null,
      workDays: c.workDays,
      down: new Map(
        stopped.filter((s) => s.equipmentId === c.equipmentId).map((s) => [s.day, s.minutes]),
      ),
    }));
    const active = new Set(centres.map((c) => c.id));
    const orders = await tx.mfgOrder.findMany({
      where: { status: { in: ['planned', 'in_progress'] }, steps: { some: {} } },
      select: {
        id: true,
        number: true,
        status: true,
        plannedDate: true,
        item: { select: { nameAr: true } },
        steps: {
          select: {
            workCentreId: true,
            plannedMinutes: true,
            actualMinutes: true,
            doneAt: true,
          },
          orderBy: { no: 'asc' },
        },
      },
      orderBy: [{ plannedDate: 'asc' }, { number: 'asc' }],
    });
    const jobs = orders.map((o) => ({
      id: o.id,
      plannedDate: fmt(o.plannedDate),
      // A step marked done on the floor, or with its actual time recorded, needs no more.
      steps: o.steps
        .filter((s) => s.doneAt === null && s.actualMinutes === null && active.has(s.workCentreId))
        .map((s) => ({ workCentreId: s.workCentreId, minutes: Number(s.plannedMinutes) })),
    }));
    const { load, slots } = schedule(plan, jobs, from);

    const dates = Array.from({ length: days }, (_, i) => addDays(from, i));
    return {
      dates,
      centres: centres.map((c, i) => ({
        id: c.id,
        name: c.name,
        machine: c.equipment,
        days: dates.map((date) => {
          const { capacity, workDays, down } = plan[i]!;
          const working = workDays.includes(weekday(date));
          return {
            date,
            working,
            load: Math.round(load.get(`${c.id}|${date}`) ?? 0),
            capacity:
              capacity === null || !working
                ? null
                : Math.max(0, Math.round(capacity - (down.get(date) ?? 0))),
            stopped: (down.get(date) ?? 0) > 0,
            service:
              due.find((p) => p.equipmentId === c.equipmentId && fmt(p.nextDue) === date)?.title ??
              null,
          };
        }),
      })),
      orders: orders.flatMap((o, i) => {
        if (!jobs[i]!.steps.length) return [];
        const slot = slots.get(o.id)!;
        const planned = jobs[i]!.plannedDate;
        return [
          {
            id: o.id,
            number: o.number,
            status: o.status,
            product: o.item.nameAr,
            plannedDate: planned,
            start: slot.start,
            finish: slot.finish,
            late: !slot.start || slot.start > planned,
          },
        ];
      }),
    };
  }
}
