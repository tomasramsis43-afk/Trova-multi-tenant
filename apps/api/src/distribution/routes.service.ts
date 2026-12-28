import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { audit, isDuplicate, type Ctx } from './common.js';

export interface RouteInput {
  name?: string;
  repId?: string;
  weekdays?: number[];
  isActive?: boolean;
}

/** Routes: which customers a rep goes through, on which weekdays, in which order. */
@Injectable()
export class RoutesService {
  async list(tx: TenantTx) {
    const rows = await tx.distRoute.findMany({
      include: { rep: { select: { id: true, name: true } }, _count: { select: { stops: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      rep: r.rep,
      weekdays: r.weekdays,
      isActive: r.isActive,
      stops: r._count.stops,
    }));
  }

  async one(tx: TenantTx, id: string) {
    const r = await tx.distRoute.findUnique({
      where: { id },
      include: { stops: { orderBy: { seq: 'asc' } } },
    });
    if (!r) throw new NotFoundException({ code: 'ROUTE_NOT_FOUND' });
    const customers = await tx.customer.findMany({
      where: { id: { in: r.stops.map((s) => s.customerId) } },
      select: { id: true, code: true, nameAr: true, phone: true, city: true, district: true },
    });
    const byId = new Map(customers.map((c) => [c.id, c]));
    return {
      id: r.id,
      name: r.name,
      repId: r.repId,
      weekdays: r.weekdays,
      isActive: r.isActive,
      stops: r.stops.map((s) => byId.get(s.customerId)!),
    };
  }

  /** Customers to put on a route, without giving the route's manager the whole sales screen. */
  async customers(tx: TenantTx, q?: string) {
    return tx.customer.findMany({
      where: {
        isActive: true,
        ...(q
          ? {
              OR: [
                { nameAr: { contains: q, mode: 'insensitive' } },
                { code: { contains: q, mode: 'insensitive' } },
                { phone: { contains: q } },
              ],
            }
          : {}),
      },
      select: { id: true, code: true, nameAr: true, phone: true, city: true, district: true },
      orderBy: [{ nameAr: 'asc' }],
      take: 30,
    });
  }

  private async expectRep(tx: TenantTx, repId: string): Promise<void> {
    const rep = await tx.distRep.findUnique({ where: { id: repId }, select: { isActive: true } });
    if (!rep?.isActive) throw new BadRequestException({ code: 'REP_NOT_FOUND' });
  }

  async create(
    tx: TenantTx,
    ctx: Ctx,
    input: RouteInput & { name: string; repId: string; weekdays: number[] },
  ) {
    await this.expectRep(tx, input.repId);
    try {
      const r = await tx.distRoute.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          repId: input.repId,
          weekdays: [...new Set(input.weekdays)].sort(),
        },
      });
      await audit(tx, ctx, 'route.create', 'dist_route', r.id);
      return { id: r.id };
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROUTE_EXISTS' });
      throw err;
    }
  }

  private async route(tx: TenantTx, id: string) {
    const r = await tx.distRoute.findUnique({ where: { id } });
    if (!r) throw new NotFoundException({ code: 'ROUTE_NOT_FOUND' });
    return r;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: RouteInput): Promise<void> {
    const current = await this.route(tx, id);
    // Only what changes is checked: a route of a rep who left can still be stopped.
    if (input.repId && input.repId !== current.repId) await this.expectRep(tx, input.repId);
    try {
      await tx.distRoute.update({
        where: { id },
        data: {
          ...input,
          weekdays: input.weekdays ? [...new Set(input.weekdays)].sort() : undefined,
        },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ROUTE_EXISTS' });
      throw err;
    }
    await audit(tx, ctx, 'route.update', 'dist_route', id);
  }

  async setStops(tx: TenantTx, ctx: Ctx, id: string, customerIds: string[]): Promise<void> {
    // Two saves of one route take turns.
    await tx.$executeRaw`SELECT 1 FROM dist_routes WHERE id = ${id}::uuid FOR UPDATE`;
    await this.route(tx, id);
    if (new Set(customerIds).size !== customerIds.length) {
      throw new BadRequestException({ code: 'CUSTOMER_REPEATED' });
    }
    const found = await tx.customer.findMany({
      where: { id: { in: customerIds } },
      select: { id: true, isActive: true },
    });
    // A stopped customer already on the route stays; a new one cannot be added.
    const kept = new Set(
      (await tx.distRouteStop.findMany({ where: { routeId: id } })).map((s) => s.customerId),
    );
    if (found.length !== customerIds.length || found.some((c) => !c.isActive && !kept.has(c.id))) {
      throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    }
    await tx.distRouteStop.deleteMany({ where: { routeId: id } });
    await tx.distRouteStop.createMany({
      data: customerIds.map((customerId, i) => ({
        tenantId: ctx.tenantId,
        routeId: id,
        customerId,
        seq: i + 1,
      })),
    });
    await audit(tx, ctx, 'route.stops', 'dist_route', id, { customers: customerIds.length });
  }
}
