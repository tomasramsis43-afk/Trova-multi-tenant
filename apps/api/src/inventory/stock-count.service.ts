import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, div, mul, round, sub } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { StockAdjustmentService, type AdjustmentLineInput } from './stock-adjustment.service.js';
import type { StockCtx } from './stock.service.js';

export interface CountInput {
  warehouseId: string;
  date: Date;
  offsetAccountId: string;
  memo?: string;
  /** Partial count. Left out, every active stock item is counted. */
  itemIds?: string[];
}

export interface CountedLine {
  itemId: string;
  qty: string;
  /** One of the item's units. Left out, the base unit. */
  unit?: string;
  /** Per the same unit; replaces the cost frozen at the start. */
  unitCost?: string;
  /** Batch or serial of a tracked item. A lot the books do not know is added to the count. */
  lotCode?: string;
}

/**
 * Physical counts (docs/INVENTORY_RULES.md section 4). The book quantity is frozen at the
 * start, so the difference stays right when stock keeps moving during the count.
 */
@Injectable()
export class StockCountService {
  constructor(private readonly adjustments: StockAdjustmentService) {}

  async start(tx: TenantTx, ctx: StockCtx, input: CountInput): Promise<{ id: string }> {
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true },
    });
    if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    const acc = await tx.account.findUnique({
      where: { id: input.offsetAccountId },
      select: { isActive: true, isPostable: true, controlKind: true },
    });
    if (!acc?.isActive || !acc.isPostable || acc.controlKind) {
      throw new BadRequestException({ code: 'OFFSET_ACCOUNT_INVALID' });
    }
    if (
      await tx.stockCount.findFirst({
        where: { warehouseId: input.warehouseId, status: 'open' },
        select: { id: true },
      })
    ) {
      throw new ConflictException({ code: 'COUNT_ALREADY_OPEN' });
    }
    const wanted = input.itemIds ? [...new Set(input.itemIds)] : undefined;
    const items = await tx.item.findMany({
      where: { isActive: true, isStocked: true, ...(wanted ? { id: { in: wanted } } : {}) },
      select: { id: true, tracking: true },
    });
    if (wanted && items.length !== wanted.length) {
      throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE' });
    }
    if (items.length === 0) throw new BadRequestException({ code: 'NOTHING_TO_COUNT' });

    // Until a count's adjustment is posted the books still hold the old figure: counting the
    // same items again would book the same difference twice.
    const waiting = await tx.stockCount.count({
      where: {
        warehouseId: input.warehouseId,
        adjustment: {
          is: {
            status: { in: ['draft', 'pending_approval'] },
            lines: { some: { itemId: { in: items.map((i) => i.id) } } },
          },
        },
      },
    });
    if (waiting) throw new ConflictException({ code: 'COUNT_ADJUSTMENT_PENDING' });

    const balances = new Map(
      (
        await tx.stockBalance.findMany({
          where: { warehouseId: input.warehouseId },
          select: { itemId: true, qty: true, value: true },
        })
      ).map((b) => [b.itemId, { qty: b.qty.toFixed(), value: b.value.toFixed() }]),
    );
    const lastCosts = new Map(
      (
        await tx.$queryRaw<{ item_id: string; cost: string }[]>`
          SELECT DISTINCT ON (item_id) item_id, unit_cost::text AS cost FROM stock_moves
           WHERE warehouse_id = ${input.warehouseId}::uuid AND qty > 0 AND unit_cost > 0
           ORDER BY item_id, date DESC, created_at DESC, id DESC`
      ).map((r) => [r.item_id, r.cost]),
    );

    const lots = await tx.$queryRaw<{ item_id: string; lot: string; qty: string }[]>`
      SELECT item_id, lot_code AS lot, sum(qty)::text AS qty FROM stock_moves
       WHERE warehouse_id = ${input.warehouseId}::uuid AND lot_code IS NOT NULL
       GROUP BY item_id, lot_code HAVING sum(qty) <> 0`;

    const count = await tx.stockCount.create({
      data: {
        tenantId: ctx.tenantId,
        warehouseId: input.warehouseId,
        date: input.date,
        offsetAccountId: input.offsetAccountId,
        memo: input.memo ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.stockCountLine.createMany({
      data: items.flatMap(({ id, tracking }) => {
        const bal = balances.get(id);
        const onHand = bal && compare(bal.qty, '0') > 0;
        const line = {
          tenantId: ctx.tenantId,
          countId: count.id,
          itemId: id,
          unitCost: onHand ? round(div(bal.value, bal.qty, 10), 6) : (lastCosts.get(id) ?? '0'),
        };
        if (tracking === 'none') return [{ ...line, bookQty: bal?.qty ?? '0' }];
        return lots
          .filter((l) => l.item_id === id)
          .map((l) => ({ ...line, lotCode: l.lot, bookQty: l.qty }));
      }),
    });
    return count;
  }

  /** Save counted quantities; can be called many times, one shelf at a time. */
  async record(tx: TenantTx, ctx: StockCtx, countId: string, lines: CountedLine[]): Promise<void> {
    await this.open(tx, countId);
    for (const l of lines) {
      let qty = l.qty;
      let unitCost = l.unitCost;
      if (l.unit) {
        const unit = await tx.itemUnit.findUnique({
          where: {
            tenantId_itemId_unit: { tenantId: ctx.tenantId, itemId: l.itemId, unit: l.unit },
          },
          select: { factor: true },
        });
        if (!unit) throw new BadRequestException({ code: 'UNIT_NOT_FOUND' });
        const factor = unit.factor.toFixed();
        qty = round(mul(qty, factor), 4);
        if (unitCost !== undefined) unitCost = round(div(unitCost, factor, 10), 6);
      }
      const data = { countedQty: qty, ...(unitCost === undefined ? {} : { unitCost }) };
      const { count } = await tx.stockCountLine.updateMany({
        where: { countId, itemId: l.itemId, lotCode: l.lotCode ?? '' },
        data,
      });
      if (count === 0) await this.addFoundLot(tx, ctx, countId, l, data);
    }
  }

  private async addFoundLot(
    tx: TenantTx,
    ctx: StockCtx,
    countId: string,
    line: CountedLine,
    data: { countedQty: string; unitCost?: string },
  ): Promise<void> {
    const item = await tx.item.findUnique({
      where: { id: line.itemId },
      select: { tracking: true, isActive: true },
    });
    if (!line.lotCode || !item?.isActive || item.tracking === 'none') {
      throw new BadRequestException({ code: 'ITEM_NOT_IN_COUNT' });
    }
    await tx.stockCountLine.create({
      data: {
        tenantId: ctx.tenantId,
        countId,
        itemId: line.itemId,
        lotCode: line.lotCode,
        bookQty: '0',
        unitCost: '0',
        ...data,
      },
      select: { itemId: true },
    });
  }

  /**
   * Close the count. Differences become a draft adjustment, which is posted (and approved
   * where a policy says so) like any other.
   */
  async complete(
    tx: TenantTx,
    ctx: StockCtx,
    countId: string,
  ): Promise<{ adjustmentId: string | null }> {
    await this.open(tx, countId);
    const count = await tx.stockCount.findUniqueOrThrow({
      where: { id: countId },
      select: {
        warehouseId: true,
        date: true,
        offsetAccountId: true,
        memo: true,
        lines: { orderBy: [{ itemId: 'asc' }, { lotCode: 'asc' }] },
      },
    });
    const differences: AdjustmentLineInput[] = [];
    for (const l of count.lines) {
      if (l.countedQty === null) throw new ConflictException({ code: 'COUNT_INCOMPLETE' });
      const diff = sub(l.countedQty.toFixed(), l.bookQty.toFixed());
      const sign = compare(diff, '0');
      if (sign === 0) continue;
      differences.push({
        itemId: l.itemId,
        qty: diff,
        ...(l.lotCode ? { lotCode: l.lotCode } : {}),
        ...(sign > 0 ? { unitCost: l.unitCost.toFixed() } : {}),
      });
    }
    const adjustmentId = differences.length
      ? (
          await this.adjustments.createDraft(tx, ctx, {
            kind: 'adjustment',
            warehouseId: count.warehouseId,
            date: count.date,
            offsetAccountId: count.offsetAccountId,
            memo: count.memo ?? 'جرد مخزون',
            lines: differences,
          })
        ).id
      : null;
    await tx.stockCount.update({
      where: { id: countId },
      data: { status: 'completed', adjustmentId },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'inventory.count.complete',
      entity: 'stock_count',
      entityId: countId,
      after: { adjustmentId, differences: differences.length },
    });
    return { adjustmentId };
  }

  async cancel(tx: TenantTx, countId: string): Promise<void> {
    await this.open(tx, countId);
    await tx.stockCount.update({
      where: { id: countId },
      data: { status: 'cancelled' },
      select: { id: true },
    });
  }

  private async open(tx: TenantTx, countId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM stock_counts WHERE id = ${countId}::uuid FOR UPDATE`;
    const count = await tx.stockCount.findUnique({
      where: { id: countId },
      select: { status: true },
    });
    if (!count) throw new NotFoundException({ code: 'COUNT_NOT_FOUND' });
    if (count.status !== 'open') throw new ConflictException({ code: 'COUNT_CLOSED' });
  }
}
