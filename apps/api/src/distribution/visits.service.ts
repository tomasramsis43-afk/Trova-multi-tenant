import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { audit, companyDay, weekdayOf, type Ctx, type NoSaleReason } from './common.js';

export interface VisitInput {
  repId?: string;
  customerId: string;
  outcome: 'visited' | 'no_sale' | 'closed';
  reason?: NoSaleReason;
  note?: string;
  latitude?: number;
  longitude?: number;
}

/** The day's round: the stops of the routes that fall on it, and what happened at each. */
@Injectable()
export class VisitsService {
  /** The rep this person is, when they are one. */
  async own(tx: TenantTx, userId: string) {
    return tx.distRep.findFirst({ where: { userId, isActive: true } });
  }

  /** How far each active rep has got on a day. */
  async summary(tx: TenantTx, date: string) {
    const reps = await tx.distRep.findMany({
      // A rep stopped since then keeps the days they worked.
      where: { OR: [{ isActive: true }, { visits: { some: { date: new Date(date) } } }] },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
    const stops = await this.stopsOn(
      tx,
      date,
      reps.map((r) => r.id),
    );
    const visits = await tx.distVisit.findMany({
      where: { date: new Date(date) },
      select: { repId: true, customerId: true, outcome: true },
    });
    // A settled day keeps the plan it had then, however the routes changed since.
    const settled = new Map(
      (
        await tx.distSettlement.findMany({
          where: { date: new Date(date) },
          orderBy: { createdAt: 'asc' },
          select: { repId: true, summary: true },
        })
      ).map((s) => [s.repId, (s.summary as { planned: number }).planned]),
    );
    return reps.map((r) => {
      const mine = stops.filter((s) => s.repId === r.id);
      const planned = new Set(mine.map((s) => s.customerId));
      // Every visit counts, also to a customer taken off the route since.
      const done = visits.filter((v) => v.repId === r.id);
      return {
        id: r.id,
        name: r.name,
        planned: settled.get(r.id) ?? planned.size,
        visited: done.length,
        noSale: done.filter((v) => v.outcome !== 'sold').length,
      };
    });
  }

  private async stopsOn(tx: TenantTx, date: string, repIds: string[]) {
    const routes = await tx.distRoute.findMany({
      where: { repId: { in: repIds }, isActive: true, weekdays: { has: weekdayOf(date) } },
      include: { stops: { orderBy: { seq: 'asc' } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const ids = routes.flatMap((r) => r.stops.map((s) => s.customerId));
    const active = new Set(
      (
        await tx.customer.findMany({
          where: { id: { in: ids }, isActive: true },
          select: { id: true },
        })
      ).map((c) => c.id),
    );
    return routes.flatMap((r) =>
      r.stops
        .filter((s) => active.has(s.customerId))
        .map((s) => ({ repId: r.repId, route: r.name, customerId: s.customerId })),
    );
  }

  /** One rep's round of a day, each customer once, with what was recorded. */
  async round(tx: TenantTx, repId: string, date: string) {
    const stops = await this.stopsOn(tx, date, [repId]);
    const seen = new Set<string>();
    const first = stops.filter((s) => !seen.has(s.customerId) && seen.add(s.customerId));
    const visits = await tx.distVisit.findMany({ where: { repId, date: new Date(date) } });
    const byCustomer = new Map(visits.map((v) => [v.customerId, v]));
    const customers = await tx.customer.findMany({
      where: { id: { in: [...first.map((s) => s.customerId), ...byCustomer.keys()] } },
      select: {
        id: true,
        code: true,
        nameAr: true,
        phone: true,
        street: true,
        district: true,
        city: true,
      },
    });
    const info = new Map(customers.map((c) => [c.id, c]));
    // Visits to customers off today's routes are listed too, after the planned ones.
    const extra = visits
      .filter((v) => !seen.has(v.customerId))
      .map((v) => ({ repId, route: null as string | null, customerId: v.customerId }));
    return [...first, ...extra].map((s) => {
      const v = byCustomer.get(s.customerId);
      return {
        route: s.route,
        customer: info.get(s.customerId)!,
        visit: v
          ? {
              outcome: v.outcome,
              reason: v.reason,
              note: v.note,
              visitedAt: v.visitedAt.toISOString(),
              latitude: v.latitude?.toNumber() ?? null,
              longitude: v.longitude?.toNumber() ?? null,
            }
          : null,
      };
    });
  }

  /**
   * Records today's visit of a rep to a customer on one of their routes. Recording again the same
   * day corrects it; a sale already recorded stays a sale.
   */
  async record(
    tx: TenantTx,
    ctx: Ctx,
    repId: string,
    input: VisitInput,
    /** For a visit sent later: when it happened, and whether a supervisor lets the route go. */
    later: { date?: Date; at?: Date; anyRoute?: boolean } = {},
  ) {
    const onRoute = await tx.distRouteStop.count({
      where: { customerId: input.customerId, route: { repId, isActive: true } },
    });
    if (!onRoute && !later.anyRoute)
      throw new ForbiddenException({ code: 'CUSTOMER_NOT_ON_ROUTE' });
    if (!(await tx.customer.count({ where: { id: input.customerId, isActive: true } }))) {
      throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
    }
    const date = later.date ?? new Date(await companyDay(tx, ctx.tenantId));
    const key = {
      tenantId_repId_customerId_date: {
        tenantId: ctx.tenantId,
        repId,
        customerId: input.customerId,
        date,
      },
    };
    const found = await tx.distVisit.findUnique({ where: key });
    const outcome = found?.outcome === 'sold' ? 'sold' : input.outcome;
    const data = {
      outcome,
      reason: outcome === 'no_sale' ? (input.reason ?? null) : null,
      note: input.note ?? null,
      // A correction sent without a location keeps the one already taken.
      latitude: input.latitude ?? found?.latitude ?? null,
      longitude: input.longitude ?? found?.longitude ?? null,
      visitedAt: later.at ?? new Date(),
      createdBy: ctx.userId,
    };
    const visit = await tx.distVisit.upsert({
      where: key,
      create: { tenantId: ctx.tenantId, repId, customerId: input.customerId, date, ...data },
      update: data,
    });
    await audit(tx, ctx, 'visit.record', 'dist_visit', visit.id, { outcome: visit.outcome });
    return { id: visit.id };
  }
}
