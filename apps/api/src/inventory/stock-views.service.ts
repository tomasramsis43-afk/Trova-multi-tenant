import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { round } from '@trova/money';
import { warehouseIds } from '../authz/branch-docs.js';
import type { BranchScope } from '../authz/branch-scope.js';
import { PrismaService } from '../database/prisma.service.js';
import { stockAndLedger } from './stock-ledger.js';
import type { StockQuery, MovesQuery, LotsQuery, SlowQuery } from './inventory.schemas.js';

type Actor = { tenantId: string; userId: string };

/** Read-only stock figures. */
@Injectable()
export class StockViewsService {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(actor: Actor, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(actor, fn);
  }

  /** Quantity and value on hand, one row per item and warehouse. */
  async stock(actor: Actor, scope: BranchScope, q: z.infer<typeof StockQuery>) {
    return this.inTenant(actor, async (tx) => {
      const own = await warehouseIds(tx, scope);
      const rows = await tx.stockBalance.findMany({
        where: {
          itemId: q.itemId,
          warehouseId: q.warehouseId,
          NOT: { qty: 0 },
          ...(own ? { AND: { warehouseId: { in: own } } } : {}),
        },
        select: { itemId: true, warehouseId: true, qty: true, value: true },
        orderBy: [{ itemId: 'asc' }, { warehouseId: 'asc' }],
      });
      return rows.map((r) => ({
        itemId: r.itemId,
        warehouseId: r.warehouseId,
        qty: r.qty.toString(),
        value: r.value.toString(),
        avgCost: r.qty.isZero() ? '0.000000' : round(r.value.div(r.qty).toString(), 6),
      }));
    });
  }

  /** Stock value of the whole company: the figure that must equal the inventory account. */
  async valuation(actor: Actor) {
    const { total, ledger } = await this.inTenant(actor, stockAndLedger);
    return { total, ledger };
  }

  /**
   * Active items whose quantity across all warehouses is at or under the reorder level. For a
   * branch user, across the warehouses of their branches.
   */
  async lowStock(actor: Actor, scope: BranchScope) {
    return this.inTenant(actor, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
        { itemId: string; sku: string; name: string; qty: string; reorderLevel: string }[]
      >`
        SELECT i.id AS "itemId", i.sku, i.name_ar AS name, COALESCE(sum(b.qty), 0)::text AS qty,
               i.reorder_level::text AS "reorderLevel"
          FROM items i
          LEFT JOIN stock_balances b ON b.tenant_id = i.tenant_id AND b.item_id = i.id
           AND (${own}::uuid[] IS NULL OR b.warehouse_id = ANY (${own}::uuid[]))
         WHERE i.is_active AND i.is_stocked AND i.reorder_level IS NOT NULL
         GROUP BY i.id
        HAVING COALESCE(sum(b.qty), 0) <= i.reorder_level
         ORDER BY i.sku`;
    });
  }

  /** Stock on hand that nothing has been sold or used from in the last `days` days. */
  async slowMoving(actor: Actor, scope: BranchScope, q: z.infer<typeof SlowQuery>) {
    return this.inTenant(actor, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
        {
          itemId: string;
          warehouseId: string;
          qty: string;
          value: string;
          lastOut: string | null;
        }[]
      >`
        SELECT b.item_id AS "itemId", b.warehouse_id AS "warehouseId", b.qty::text AS qty,
               b.value::text AS value,
               max(m.date) FILTER (WHERE m.kind IN ('sale_issue', 'internal_use', 'production_out'))::text AS "lastOut"
          FROM stock_balances b
          LEFT JOIN stock_moves m
            ON m.tenant_id = b.tenant_id AND m.item_id = b.item_id
           AND m.warehouse_id = b.warehouse_id
         WHERE b.qty > 0
           AND (${own}::uuid[] IS NULL OR b.warehouse_id = ANY (${own}::uuid[]))
         GROUP BY b.tenant_id, b.item_id, b.warehouse_id
        HAVING COALESCE(
                 max(m.date) FILTER (WHERE m.kind IN ('sale_issue', 'internal_use', 'production_out')),
                 min(m.date)
               ) < CURRENT_DATE - ${q.days}::int
         ORDER BY b.value DESC`;
    });
  }

  /** Batches and serials on hand, first expiring first (FEFO). */
  async lots(actor: Actor, scope: BranchScope, q: z.infer<typeof LotsQuery>) {
    return this.inTenant(actor, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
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
         WHERE lot_code IS NOT NULL
           AND (${own}::uuid[] IS NULL OR warehouse_id = ANY (${own}::uuid[]))
           AND (${q.itemId ?? null}::uuid IS NULL OR item_id = ${q.itemId ?? null}::uuid)
           AND (${q.warehouseId ?? null}::uuid IS NULL OR warehouse_id = ${q.warehouseId ?? null}::uuid)
         GROUP BY item_id, warehouse_id, lot_code
        HAVING sum(qty) > 0
           AND (${q.expiringWithinDays ?? null}::int IS NULL
                OR max(expiry_date) <= CURRENT_DATE + ${q.expiringWithinDays ?? null}::int)
         ORDER BY max(expiry_date) NULLS LAST, lot_code`;
    });
  }

  async moves(actor: Actor, scope: BranchScope, q: z.infer<typeof MovesQuery>) {
    return this.inTenant(actor, async (tx) => {
      const own = await warehouseIds(tx, scope);
      const rows = await tx.stockMove.findMany({
        where: {
          itemId: q.itemId,
          warehouseId: q.warehouseId,
          ...(own ? { AND: { warehouseId: { in: own } } } : {}),
        },
        select: {
          id: true,
          warehouseId: true,
          kind: true,
          date: true,
          qty: true,
          unitCost: true,
          totalCost: true,
          sourceType: true,
          sourceId: true,
          memo: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      return rows.map((m) => ({
        ...m,
        date: m.date.toISOString().slice(0, 10),
        qty: m.qty.toString(),
        unitCost: m.unitCost.toString(),
        totalCost: m.totalCost.toString(),
      }));
    });
  }
}
