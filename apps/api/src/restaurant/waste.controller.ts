import { Body, Controller, Get, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { requireWarehouse } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, inBranchScope, scopeFor } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ctxOf, inTenant, text, uuid } from './common.js';
import { WASTE_REASONS, WasteService } from './waste.service.js';

const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const WasteBody = z.strictObject({
  id: uuid,
  warehouseId: uuid,
  date: DateOnly,
  reason: z.enum(WASTE_REASONS),
  note: text(300).optional(),
  lines: z
    .array(z.strictObject({ itemId: uuid, qty, lotCode: text(80).optional() }))
    .min(1)
    .max(100),
});
const ListQuery = z.strictObject({ branchId: uuid, from: DateOnly, to: DateOnly });
const OptionsQuery = z.strictObject({ branchId: uuid });

@Controller('restaurant/waste')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('restaurant')
export class WasteController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly waste: WasteService,
  ) {}

  /** What can be thrown away in a branch: its warehouses, the ingredients and the dishes. */
  @Get('options')
  @RequirePermission('restaurant.waste.manage')
  @BranchScoped()
  async options(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(OptionsQuery)) q: z.infer<typeof OptionsQuery>,
  ) {
    const scope = branchScope(req);
    return inTenant(this.prisma, req, async (tx) => {
      if (!inBranchScope(scope, q.branchId)) return { warehouses: [], items: [], lots: [] };
      const warehouses = await tx.warehouse.findMany({
        where: { branchId: q.branchId, isActive: true },
        select: { id: true, nameAr: true },
        orderBy: { createdAt: 'asc' },
      });
      const dishIds = (await tx.restaurantMenuItem.findMany({ select: { itemId: true } })).map(
        (m) => m.itemId,
      );
      const recipes = await this.waste.recipes(tx, dishIds);
      const items = await tx.item.findMany({
        where: { isActive: true, OR: [{ isStocked: true }, { id: { in: [...recipes.keys()] } }] },
        select: { id: true, nameAr: true, baseUnit: true, isStocked: true, tracking: true },
        orderBy: { nameAr: 'asc' },
      });
      const tracked = items.filter((i) => i.tracking !== 'none').map((i) => i.id);
      const lots = tracked.length
        ? await tx.$queryRaw<
            {
              itemId: string;
              warehouseId: string;
              lotCode: string;
              qty: string;
              expiryDate: string | null;
            }[]
          >`
            SELECT item_id AS "itemId", warehouse_id AS "warehouseId", lot_code AS "lotCode",
                   sum(qty)::text AS qty, max(expiry_date)::text AS "expiryDate"
              FROM stock_moves
             WHERE lot_code IS NOT NULL AND item_id = ANY (${tracked}::uuid[])
               AND warehouse_id = ANY (${warehouses.map((w) => w.id)}::uuid[])
             GROUP BY item_id, warehouse_id, lot_code
            HAVING sum(qty) > 0
             ORDER BY max(expiry_date) NULLS LAST, lot_code`
        : [];
      return {
        warehouses: warehouses.map((w) => ({ id: w.id, name: w.nameAr })),
        items: items.map((i) => ({
          id: i.id,
          name: i.nameAr,
          unit: i.isStocked ? i.baseUnit : null,
          tracked: i.tracking !== 'none',
        })),
        lots,
      };
    });
  }

  /** The log of a branch. The cost is for whoever reads the restaurant's reports. */
  @Get()
  @RequireAnyPermission('restaurant.waste.manage', 'restaurant.reports.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    const money = inBranchScope(scopeFor(req.grants!, 'restaurant.reports.view'), q.branchId);
    return inTenant(this.prisma, req, async (tx) => {
      if (!inBranchScope(scope, q.branchId)) return [];
      // Narrowed to the period in the database: a branch's log grows without end.
      const picked = await tx.$queryRaw<{ id: string }[]>`
        SELECT w.id FROM restaurant_waste w
          JOIN stock_adjustments a ON a.tenant_id = w.tenant_id AND a.id = w.adjustment_id
         WHERE w.branch_id = ${q.branchId}::uuid
           AND a.date BETWEEN ${q.from}::date AND ${q.to}::date
         ORDER BY a.date DESC, w.created_at DESC
         LIMIT 500`;
      const rows = await tx.restaurantWaste.findMany({
        where: { id: { in: picked.map((p) => p.id) } },
        orderBy: { createdAt: 'desc' },
      });
      const docs = new Map(
        (
          await tx.stockAdjustment.findMany({
            where: { id: { in: rows.map((w) => w.adjustmentId) } },
            select: {
              id: true,
              number: true,
              status: true,
              date: true,
              reversal: { select: { id: true } },
              lines: { select: { itemId: true, qty: true }, orderBy: { lineNo: 'asc' } },
            },
          })
        ).map((d) => [d.id, d]),
      );
      const ids = rows.flatMap((w) => docs.get(w.adjustmentId)!.lines.map((l) => l.itemId));
      const items = new Map(
        (
          await tx.item.findMany({
            where: { id: { in: ids } },
            select: { id: true, nameAr: true, baseUnit: true },
          })
        ).map((i) => [i.id, i]),
      );
      const costs = money
        ? new Map(
            (
              await tx.stockMove.groupBy({
                by: ['sourceId'],
                where: {
                  sourceType: 'stock_adjustment',
                  sourceId: { in: rows.map((w) => w.adjustmentId) },
                },
                _sum: { totalCost: true },
              })
            ).map((c) => [c.sourceId!, c._sum.totalCost!.abs().toFixed(2)]),
          )
        : null;
      return rows.map((w) => {
        const d = docs.get(w.adjustmentId)!;
        return {
          id: w.id,
          date: fmt(d.date),
          reason: w.reason,
          note: w.note,
          adjustmentId: w.adjustmentId,
          number: d.number,
          status: d.reversal ? 'reversed' : d.status,
          dishes: w.dishes,
          lines: d.lines.map((l) => ({
            name: items.get(l.itemId)?.nameAr ?? '',
            unit: items.get(l.itemId)?.baseUnit ?? '',
            qty: l.qty.abs().toFixed(),
          })),
          cost: costs?.get(w.adjustmentId) ?? null,
        };
      });
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('restaurant.waste.manage')
  @BranchScoped()
  async record(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(WasteBody)) body: z.infer<typeof WasteBody>,
  ) {
    const scope = branchScope(req);
    const ctx = ctxOf(req);
    // Several queries per ingredient: a long list passes Prisma's five seconds.
    return this.prisma.forContext(
      ctx,
      async (tx) => {
        await requireWarehouse(tx, scope, body.warehouseId);
        return this.waste.record(tx, ctx, { ...body, date: toDate(body.date) });
      },
      { timeout: 60_000 },
    );
  }
}
