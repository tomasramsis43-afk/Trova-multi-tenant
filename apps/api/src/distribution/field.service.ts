import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { audit, companyDay, isDuplicate, type Ctx } from './common.js';

export interface TargetInput {
  visits: number | null;
  items: { itemId: string; qty: string }[];
}

export interface AssetInput {
  code: string;
  kind: 'fridge' | 'stand' | 'other';
  description?: string;
  serial?: string;
}

/** The first and last day of a month written as YYYY-MM. */
function monthOf(month: string) {
  const from = new Date(`${month}-01T00:00:00Z`);
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1);
  return { from, to };
}

/** Areas and their coverage, the reps' targets, and the fridges and stands at customers. */
@Injectable()
export class FieldService {
  async month(tx: TenantTx, tenantId: string, month?: string) {
    return month ?? (await companyDay(tx, tenantId)).slice(0, 7);
  }

  async createArea(tx: TenantTx, ctx: Ctx, name: string) {
    try {
      const area = await tx.distArea.create({ data: { tenantId: ctx.tenantId, name } });
      await audit(tx, ctx, 'area.create', 'dist_area', area.id);
      return { id: area.id };
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'AREA_EXISTS' });
      throw err;
    }
  }

  private async area(tx: TenantTx, id: string) {
    const area = await tx.distArea.findUnique({ where: { id } });
    if (!area) throw new NotFoundException({ code: 'AREA_NOT_FOUND' });
    return area;
  }

  async removeArea(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.area(tx, id);
    await tx.distArea.delete({ where: { id } });
    await audit(tx, ctx, 'area.delete', 'dist_area', id);
  }

  async areaCustomers(tx: TenantTx, id: string) {
    await this.area(tx, id);
    const rows = await tx.distAreaCustomer.findMany({
      where: { areaId: id },
      select: { customer: { select: { id: true, code: true, nameAr: true, district: true } } },
      orderBy: { customer: { nameAr: 'asc' } },
    });
    return rows.map((r) => r.customer);
  }

  /** The area's customers become these; one who was in another area moves here. */
  async setAreaCustomers(tx: TenantTx, ctx: Ctx, id: string, customerIds: string[]) {
    await this.area(tx, id);
    const ids = [...new Set(customerIds)];
    if ((await tx.customer.count({ where: { id: { in: ids } } })) !== ids.length) {
      throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
    }
    await tx.distAreaCustomer.deleteMany({
      where: { OR: [{ areaId: id }, { customerId: { in: ids } }] },
    });
    await tx.distAreaCustomer.createMany({
      data: ids.map((customerId) => ({ tenantId: ctx.tenantId, areaId: id, customerId })),
    });
    await audit(tx, ctx, 'area.customers', 'dist_area', id, { count: ids.length });
  }

  /**
   * For each area in a month: its customers, those on an active route, those visited and those
   * who bought; and the active customers no active route passes by.
   */
  async coverage(tx: TenantTx, month: string) {
    const { from, to } = monthOf(month);
    const rows = await tx.$queryRaw<
      {
        id: string | null;
        name: string | null;
        customers: number;
        onRoute: number;
        visited: number;
        bought: number;
      }[]
    >`
      WITH c AS (
        SELECT c.id, a.area_id,
               EXISTS (SELECT 1 FROM dist_route_stops s JOIN dist_routes r ON r.id = s.route_id
                        WHERE s.customer_id = c.id AND r.is_active) AS on_route,
               EXISTS (SELECT 1 FROM dist_visits v
                        WHERE v.customer_id = c.id AND v.date >= ${from} AND v.date < ${to})
                 AS visited,
               EXISTS (SELECT 1 FROM sales_invoices i
                        WHERE i.customer_id = c.id AND i.status = 'posted'
                          AND i.date >= ${from} AND i.date < ${to}) AS bought
          FROM customers c
          LEFT JOIN dist_area_customers a ON a.customer_id = c.id
         WHERE c.is_active
      )
      SELECT d.id, d.name, count(c.id)::int AS customers,
             count(c.id) FILTER (WHERE c.on_route)::int AS "onRoute",
             count(c.id) FILTER (WHERE c.visited)::int AS visited,
             count(c.id) FILTER (WHERE c.bought)::int AS bought
        FROM dist_areas d LEFT JOIN c ON c.area_id = d.id
       GROUP BY d.id, d.name
      UNION ALL
      SELECT NULL, NULL, count(*)::int, count(*) FILTER (WHERE on_route)::int,
             count(*) FILTER (WHERE visited)::int, count(*) FILTER (WHERE bought)::int
        FROM c WHERE area_id IS NULL
       ORDER BY 2 NULLS LAST`;
    const uncovered = await tx.customer.findMany({
      where: { isActive: true, distStops: { none: { route: { isActive: true } } } },
      select: { id: true, code: true, nameAr: true, district: true },
      orderBy: { nameAr: 'asc' },
      take: 100,
    });
    return { month, areas: rows, uncovered };
  }

  async setTarget(tx: TenantTx, ctx: Ctx, repId: string, input: TargetInput) {
    if (!(await tx.distRep.count({ where: { id: repId } }))) {
      throw new NotFoundException({ code: 'REP_NOT_FOUND' });
    }
    const ids = input.items.map((i) => i.itemId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ code: 'ITEM_REPEATED' });
    if ((await tx.item.count({ where: { id: { in: ids }, isStocked: true } })) !== ids.length) {
      throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    }
    await tx.distTarget.upsert({
      where: { tenantId_repId: { tenantId: ctx.tenantId, repId } },
      create: { tenantId: ctx.tenantId, repId, visits: input.visits },
      update: { visits: input.visits },
    });
    await tx.distTargetItem.deleteMany({ where: { repId } });
    await tx.distTargetItem.createMany({
      data: input.items.map((i) => ({ tenantId: ctx.tenantId, repId, ...i })),
    });
    await audit(tx, ctx, 'target.set', 'dist_rep', repId);
  }

  /**
   * Each active rep's targets for a month beside what was done: visits recorded, and each item's
   * quantity in the base unit sold in their salesperson's name, less what was returned.
   */
  async targets(tx: TenantTx, month: string) {
    const { from, to } = monthOf(month);
    const reps = await tx.distRep.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        salespersonId: true,
        target: {
          select: {
            visits: true,
            items: {
              select: {
                itemId: true,
                qty: true,
                item: { select: { nameAr: true, baseUnit: true } },
              },
              orderBy: { item: { nameAr: 'asc' } },
            },
          },
        },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    const visits = await tx.distVisit.groupBy({
      by: ['repId'],
      where: { date: { gte: from, lt: to } },
      _count: true,
    });
    const done = new Map(visits.map((v) => [v.repId, v._count]));
    const items = [...new Set(reps.flatMap((r) => r.target?.items.map((i) => i.itemId) ?? []))];
    const sold = items.length
      ? await tx.$queryRaw<{ salesperson: string; item: string; qty: string }[]>`
          SELECT i.salesperson_id::text AS salesperson, m.item_id::text AS item,
                 (-sum(m.qty))::text AS qty
            FROM stock_moves m
            JOIN sales_invoices i ON m.source_type = 'sales_invoice' AND m.source_id = i.id::text
           WHERE m.date >= ${from} AND m.date < ${to}
             AND m.item_id::text IN (${Prisma.join(items)}) AND i.salesperson_id IS NOT NULL
           GROUP BY 1, 2
          UNION ALL
          SELECT i.salesperson_id::text, m.item_id::text, (-sum(m.qty))::text
            FROM stock_moves m
            JOIN sales_credit_notes c
              ON m.source_type = 'sales_credit_note' AND m.source_id = c.id::text
            JOIN sales_invoices i ON i.id = c.invoice_id
           WHERE m.date >= ${from} AND m.date < ${to} AND m.kind = 'return_in'
             AND m.item_id::text IN (${Prisma.join(items)}) AND i.salesperson_id IS NOT NULL
           GROUP BY 1, 2`
      : [];
    return {
      month,
      reps: reps.map((r) => ({
        id: r.id,
        name: r.name,
        visits: { target: r.target?.visits ?? null, done: done.get(r.id) ?? 0 },
        items: (r.target?.items ?? []).map((t) => ({
          itemId: t.itemId,
          name: t.item.nameAr,
          unit: t.item.baseUnit,
          target: t.qty.toFixed(),
          sold: add(
            '0',
            ...sold
              .filter((x) => x.salesperson === r.salespersonId && x.item === t.itemId)
              .map((x) => x.qty),
          ),
        })),
      })),
    };
  }

  async assets(tx: TenantTx) {
    const rows = await tx.distAsset.findMany({
      include: {
        customer: { select: { id: true, nameAr: true } },
        moves: {
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { date: true, note: true, customer: { select: { nameAr: true } } },
        },
      },
      orderBy: [{ isActive: 'desc' }, { code: 'asc' }],
    });
    return rows.map((a) => ({
      id: a.id,
      code: a.code,
      kind: a.kind,
      description: a.description,
      serial: a.serial,
      isActive: a.isActive,
      customer: a.customer,
      placedOn: a.placedOn?.toISOString().slice(0, 10) ?? null,
      moves: a.moves.map((m) => ({
        date: m.date.toISOString().slice(0, 10),
        customer: m.customer?.nameAr ?? null,
        note: m.note,
      })),
    }));
  }

  async createAsset(tx: TenantTx, ctx: Ctx, input: AssetInput) {
    try {
      const asset = await tx.distAsset.create({ data: { tenantId: ctx.tenantId, ...input } });
      await audit(tx, ctx, 'asset.create', 'dist_asset', asset.id);
      return { id: asset.id };
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'ASSET_EXISTS' });
      throw err;
    }
  }

  /** To a customer, back to the store (no customer), or retired for good. */
  async moveAsset(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { customerId: string | null; note?: string; retire?: boolean },
  ) {
    await tx.$executeRaw`SELECT 1 FROM dist_assets WHERE id = ${id}::uuid FOR UPDATE`;
    const asset = await tx.distAsset.findUnique({ where: { id } });
    if (!asset) throw new NotFoundException({ code: 'ASSET_NOT_FOUND' });
    if (!asset.isActive) throw new ConflictException({ code: 'ASSET_RETIRED' });
    const customerId = input.retire ? null : input.customerId;
    if (customerId === asset.customerId && !input.retire) {
      throw new ConflictException({ code: 'ASSET_THERE_ALREADY' });
    }
    if (customerId && !(await tx.customer.count({ where: { id: customerId, isActive: true } }))) {
      throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
    }
    const today = new Date(await companyDay(tx, ctx.tenantId));
    await tx.distAsset.update({
      where: { id },
      data: {
        customerId,
        placedOn: customerId ? today : null,
        ...(input.retire ? { isActive: false } : {}),
      },
    });
    await tx.distAssetMove.create({
      data: {
        tenantId: ctx.tenantId,
        assetId: id,
        customerId,
        date: today,
        note: input.note ?? null,
        createdBy: ctx.userId,
      },
    });
    await audit(tx, ctx, 'asset.move', 'dist_asset', id);
  }
}
