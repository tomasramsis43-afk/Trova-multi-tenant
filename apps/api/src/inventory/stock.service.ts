import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, round, sub } from '@trova/money';

/** What the engine needs to know about who is moving stock. */
export interface StockCtx {
  tenantId: string;
  userId: string;
}

interface MoveBase {
  itemId: string;
  warehouseId: string;
  date: Date;
  sourceType: string;
  sourceId?: string;
  journalEntryId?: string;
  memo?: string;
  /** Batch code or serial number; required exactly when the item is tracked. */
  lotCode?: string;
  expiryDate?: Date;
  /** The same key twice returns the first result and moves nothing. */
  idempotencyKey?: string;
}

export interface ReceiptInput extends MoveBase {
  kind:
    | 'opening'
    | 'purchase_receipt'
    | 'return_in'
    | 'transfer_in'
    | 'adjustment_in'
    | 'production_return'
    | 'production_in';
  /** Base-unit quantity, above zero. */
  qty: string;
  /** Cost of one unit. Give this or totalCost. */
  unitCost?: string;
  /** Exact value of the whole receipt; used by transfers so no rounding is lost. */
  totalCost?: string;
}

export interface IssueInput extends MoveBase {
  kind:
    | 'sale_issue'
    | 'return_out'
    | 'transfer_out'
    | 'adjustment_out'
    | 'internal_use'
    | 'production_out'
    | 'production_undo';
  /** For sales that already happened (offline POS): record them whatever the policy says. */
  allowNegative?: boolean;
  /** Base-unit quantity, above zero. */
  qty: string;
}

export interface MoveResult {
  moveId: string;
  qty: string;
  unitCost: string;
  totalCost: string;
  /** True when the issue took stock the warehouse did not hold (policy allow_with_warning). */
  negative: boolean;
  /**
   * Receipts only. Covering negative stock, what the covered units really cost minus what their
   * issue was booked at. The caller posts it with costAdjustmentLines, or the inventory account
   * and the stock value drift apart. Signed; '0' when nothing was covered.
   */
  costAdjustment: string;
  /** True when the idempotency key had been used and nothing new was written. */
  replayed: boolean;
}

const COST_SCALE = 6;
const QTY_SCALE = 4;

/**
 * The stock engine (docs/INVENTORY_RULES.md). Every document that changes stock calls
 * receive or issue inside its own transaction; nothing else writes stock tables.
 *
 * Costing is the company's choice, fixed by its first move:
 * - weighted average: the balance row keeps quantity and value, average = value / qty.
 * - FIFO: receipts open layers, issues take the oldest layers first.
 *
 * Money stays as decimal strings. Quantity has 4 decimals, cost 6.
 */
@Injectable()
export class StockService {
  async receive(tx: TenantTx, ctx: StockCtx, input: ReceiptInput): Promise<MoveResult> {
    const replay = await this.replay(tx, input.idempotencyKey);
    if (replay) return replay;
    const qty = this.positive(input.qty, 'QTY_INVALID');
    if ((input.unitCost === undefined) === (input.totalCost === undefined)) {
      throw new ConflictException({ code: 'COST_REQUIRED' });
    }
    const { method } = await this.setup(tx, ctx, input);
    const bal = await this.lockBalance(tx, ctx.tenantId, input.itemId, input.warehouseId);

    await this.checkLot(tx, ctx.tenantId, input, qty, 'in');

    const total =
      input.totalCost !== undefined
        ? round(input.totalCost, COST_SCALE)
        : round(mul(qty, input.unitCost!), COST_SCALE);
    if (compare(total, '0') < 0) throw new ConflictException({ code: 'COST_INVALID' });
    const unit =
      input.unitCost !== undefined
        ? round(input.unitCost, COST_SCALE)
        : round(div(total, qty, 10), COST_SCALE);

    const move = await this.insertMove(tx, ctx, input, qty, unit, total);

    // A receipt first covers any deficit left by negative stock. Those units were issued at an
    // estimated cost; now the real one is known, and the difference leaves the stock value.
    const deficit = compare(bal.qty, '0') < 0 ? sub('0', bal.qty) : '0';
    const covered = compare(qty, deficit) < 0 ? qty : deficit;
    const costAdjustment = isZero(covered)
      ? '0'
      : sub(this.portion(total, covered, qty), this.portion(sub('0', bal.value), covered, deficit));
    if (!isZero(costAdjustment)) {
      await tx.stockMove.create({
        data: {
          tenantId: ctx.tenantId,
          itemId: input.itemId,
          warehouseId: input.warehouseId,
          kind: 'cost_adjustment',
          date: input.date,
          qty: '0',
          unitCost: '0',
          totalCost: sub('0', costAdjustment),
          sourceType: input.sourceType,
          sourceId: input.sourceId ?? null,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
    }

    if (method === 'fifo') {
      // Only what is left after the deficit is a layer.
      const layerQty = sub(qty, covered);
      if (compare(layerQty, '0') > 0) {
        await tx.fifoLayer.create({
          data: {
            tenantId: ctx.tenantId,
            itemId: input.itemId,
            warehouseId: input.warehouseId,
            moveId: move,
            receivedDate: input.date,
            qtyRemaining: layerQty,
            unitCost: unit,
          },
          select: { id: true },
        });
      }
    }
    await this.writeBalance(
      tx,
      ctx.tenantId,
      input,
      add(bal.qty, qty),
      sub(add(bal.value, total), costAdjustment),
    );
    return {
      moveId: move,
      qty,
      unitCost: unit,
      totalCost: total,
      negative: false,
      costAdjustment,
      replayed: false,
    };
  }

  async issue(tx: TenantTx, ctx: StockCtx, input: IssueInput): Promise<MoveResult> {
    const replay = await this.replay(tx, input.idempotencyKey);
    if (replay) return replay;
    const qty = this.positive(input.qty, 'QTY_INVALID');
    const { method, policy } = await this.setup(tx, ctx, input);
    const bal = await this.lockBalance(tx, ctx.tenantId, input.itemId, input.warehouseId);

    await this.checkLot(tx, ctx.tenantId, input, qty, 'out');

    const onHand = compare(bal.qty, '0') > 0 ? bal.qty : '0';
    const short = compare(qty, onHand) > 0 ? sub(qty, onHand) : '0';
    const negative = compare(short, '0') > 0;
    if (negative && policy === 'block' && !input.allowNegative) {
      throw new ConflictException({
        code: 'INSUFFICIENT_STOCK',
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        available: onHand,
        requested: qty,
      });
    }

    const covered = negative ? onHand : qty;
    let coveredCost = '0';
    if (compare(covered, '0') > 0) {
      if (compare(covered, bal.qty) === 0) {
        // Taking everything on hand takes exactly the value on hand: no rounding is left behind.
        coveredCost = bal.value;
        if (method === 'fifo') await this.consumeLayers(tx, ctx.tenantId, input, covered);
      } else if (method === 'fifo') {
        coveredCost = await this.consumeLayers(tx, ctx.tenantId, input, covered);
      } else {
        const avg = div(bal.value, bal.qty, 10);
        coveredCost = round(mul(covered, avg), COST_SCALE);
      }
    }
    // Stock we did not hold is costed at the last known cost until a receipt corrects the books.
    const shortCost = negative
      ? round(mul(short, await this.lastCost(tx, ctx.tenantId, input)), COST_SCALE)
      : '0';
    const total = round(add(coveredCost, shortCost), COST_SCALE);
    const unit = round(div(total, qty, 10), COST_SCALE);

    const move = await this.insertMove(tx, ctx, input, sub('0', qty), unit, sub('0', total));
    await this.writeBalance(tx, ctx.tenantId, input, sub(bal.qty, qty), sub(bal.value, total));
    return {
      moveId: move,
      qty,
      unitCost: unit,
      totalCost: total,
      negative,
      costAdjustment: '0',
      replayed: false,
    };
  }

  /**
   * How much of the item is on hand in a warehouse, locked until the transaction ends; on FIFO,
   * how much is left of the layer that `layerMoveId` created. `pool` names those units, so a
   * caller asking twice can tell it was given the same ones.
   */
  async holding(
    tx: TenantTx,
    ctx: StockCtx,
    input: { itemId: string; warehouseId: string; layerMoveId?: string },
  ): Promise<{ qty: string; pool: string }> {
    const method = await this.method(tx, ctx);
    const bal = await this.lockBalance(tx, ctx.tenantId, input.itemId, input.warehouseId);
    if (method !== 'fifo') {
      return { qty: compare(bal.qty, '0') > 0 ? bal.qty : '0', pool: input.itemId };
    }
    const layer = await this.layerOf(tx, input);
    return { qty: layer?.qtyRemaining.toFixed() ?? '0', pool: input.layerMoveId ?? input.itemId };
  }

  /**
   * Lower the value on hand without taking quantity (a supplier's price reduction). On FIFO the
   * layer `layerMoveId` created gets cheaper. The value never goes below zero: what was really
   * taken, rounded to `scale` decimals, is returned for the caller to post.
   */
  async revalue(
    tx: TenantTx,
    ctx: StockCtx,
    input: MoveBase & { amount: string; scale: number; layerMoveId?: string },
  ): Promise<string> {
    const replay = await this.replay(tx, input.idempotencyKey);
    if (replay) return replay.totalCost;
    const method = await this.method(tx, ctx);
    const bal = await this.lockBalance(tx, ctx.tenantId, input.itemId, input.warehouseId);
    let cap = compare(bal.value, '0') > 0 ? bal.value : '0';
    const layer = method === 'fifo' ? await this.layerOf(tx, input) : null;
    if (method === 'fifo') {
      const worth = layer
        ? round(mul(layer.qtyRemaining.toFixed(), layer.unitCost.toFixed()), COST_SCALE)
        : '0';
      if (compare(worth, cap) < 0) cap = worth;
    }
    const limit = round(cap, input.scale, 'down');
    const asked = round(input.amount, input.scale);
    const taken = compare(asked, limit) > 0 ? limit : asked;
    if (compare(taken, '0') <= 0) return '0';

    await tx.stockMove.create({
      data: {
        tenantId: ctx.tenantId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        kind: 'cost_adjustment',
        date: input.date,
        qty: '0',
        unitCost: '0',
        totalCost: sub('0', taken),
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    if (layer) {
      const unit = sub(
        layer.unitCost.toFixed(),
        round(div(taken, layer.qtyRemaining.toFixed(), 10), COST_SCALE),
      );
      await tx.fifoLayer.update({
        where: { id: layer.id },
        data: { unitCost: compare(unit, '0') > 0 ? unit : '0' },
        select: { id: true },
      });
    }
    await this.writeBalance(tx, ctx.tenantId, input, bal.qty, sub(bal.value, taken));
    return taken;
  }

  /**
   * Move stock between two warehouses of the company at the cost it holds now: no profit.
   * FIFO keeps the received stock as one layer at the average transferred cost.
   */
  async transfer(
    tx: TenantTx,
    ctx: StockCtx,
    input: Omit<MoveBase, 'warehouseId'> & {
      fromWarehouseId: string;
      toWarehouseId: string;
      qty: string;
    },
  ): Promise<{ out: MoveResult; in: MoveResult }> {
    if (input.fromWarehouseId === input.toWarehouseId) {
      throw new ConflictException({ code: 'SAME_WAREHOUSE' });
    }
    const { fromWarehouseId, toWarehouseId, qty, idempotencyKey, ...base } = input;
    const out = await this.issue(tx, ctx, {
      ...base,
      kind: 'transfer_out',
      warehouseId: fromWarehouseId,
      qty,
      idempotencyKey: idempotencyKey ? `${idempotencyKey}:out` : undefined,
    });
    const inn = await this.receive(tx, ctx, {
      ...base,
      kind: 'transfer_in',
      warehouseId: toWarehouseId,
      qty,
      totalCost: out.totalCost,
      idempotencyKey: idempotencyKey ? `${idempotencyKey}:in` : undefined,
    });
    return { out, in: inn };
  }

  // ---------- internals ----------

  private async method(tx: TenantTx, ctx: StockCtx): Promise<'weighted_average' | 'fifo'> {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { costingMethod: true },
    });
    return tenant.costingMethod;
  }

  /** What is left in this warehouse of the FIFO layer a receipt opened. */
  private async layerOf(tx: TenantTx, input: { warehouseId: string; layerMoveId?: string }) {
    if (!input.layerMoveId) return null;
    return tx.fifoLayer.findFirst({
      where: {
        moveId: input.layerMoveId,
        warehouseId: input.warehouseId,
        qtyRemaining: { gt: 0 },
      },
      select: { id: true, qtyRemaining: true, unitCost: true },
    });
  }

  private positive(value: string, code: string): string {
    const v = round(value, QTY_SCALE);
    if (compare(v, '0') <= 0) throw new ConflictException({ code });
    return v;
  }

  /** The value of `part` units out of `whole`; all of them take the exact amount. */
  private portion(value: string, part: string, whole: string): string {
    return compare(part, whole) === 0 ? value : round(div(mul(value, part), whole, 10), COST_SCALE);
  }

  private async replay(tx: TenantTx, key?: string): Promise<MoveResult | null> {
    if (!key) return null;
    const m = await tx.stockMove.findFirst({
      where: { idempotencyKey: key },
      select: { id: true, qty: true, unitCost: true, totalCost: true },
    });
    if (!m) return null;
    return {
      moveId: m.id,
      qty: m.qty.abs().toString(),
      unitCost: m.unitCost.toString(),
      totalCost: m.totalCost.abs().toString(),
      negative: false,
      costAdjustment: '0',
      replayed: true,
    };
  }

  private async setup(
    tx: TenantTx,
    ctx: StockCtx,
    input: MoveBase,
  ): Promise<{ method: 'weighted_average' | 'fifo'; policy: 'block' | 'allow_with_warning' }> {
    const [tenant, item, warehouse] = await Promise.all([
      tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { costingMethod: true, negativeStockPolicy: true },
      }),
      tx.item.findUnique({
        where: { id: input.itemId },
        select: { isStocked: true, isActive: true },
      }),
      tx.warehouse.findUnique({
        where: { id: input.warehouseId },
        select: { isActive: true },
      }),
    ]);
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
    if (!warehouse) throw new NotFoundException({ code: 'WAREHOUSE_NOT_FOUND' });
    if (!item.isStocked) throw new ConflictException({ code: 'ITEM_NOT_STOCKED' });
    if (!item.isActive) throw new ConflictException({ code: 'ITEM_INACTIVE' });
    if (!warehouse.isActive) throw new ConflictException({ code: 'WAREHOUSE_INACTIVE' });
    return { method: tenant.costingMethod, policy: tenant.negativeStockPolicy };
  }

  /** Create the balance row if needed, then lock it until the transaction ends. */
  private async lockBalance(
    tx: TenantTx,
    tenantId: string,
    itemId: string,
    warehouseId: string,
  ): Promise<{ qty: string; value: string }> {
    await tx.$executeRaw`
      INSERT INTO stock_balances (tenant_id, item_id, warehouse_id)
      VALUES (${tenantId}::uuid, ${itemId}::uuid, ${warehouseId}::uuid)
      ON CONFLICT DO NOTHING`;
    const rows = await tx.$queryRaw<{ qty: string; value: string }[]>`
      SELECT qty::text AS qty, value::text AS value FROM stock_balances
       WHERE tenant_id = ${tenantId}::uuid AND item_id = ${itemId}::uuid
         AND warehouse_id = ${warehouseId}::uuid
       FOR UPDATE`;
    return rows[0]!;
  }

  /** A tracked item never goes negative, whatever the company's policy says. */
  private async checkLot(
    tx: TenantTx,
    tenantId: string,
    input: { itemId: string; warehouseId: string; lotCode?: string },
    qty: string,
    direction: 'in' | 'out',
  ): Promise<void> {
    const item = await tx.item.findUniqueOrThrow({
      where: { id: input.itemId },
      select: { tracking: true },
    });
    if (item.tracking === 'none') {
      if (input.lotCode) throw new ConflictException({ code: 'LOT_NOT_TRACKED' });
      return;
    }
    if (!input.lotCode) throw new ConflictException({ code: 'LOT_REQUIRED' });
    const serial = item.tracking === 'serial';
    if (serial && compare(qty, '1') !== 0) {
      throw new ConflictException({ code: 'SERIAL_QTY_MUST_BE_ONE' });
    }
    if (direction === 'in') {
      if (!serial) return;
      // Two receipts of one serial into different warehouses must queue up on the item.
      await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${input.itemId}::uuid FOR NO KEY UPDATE`;
    }
    const [row] = await tx.$queryRaw<{ qty: string }[]>`
      SELECT COALESCE(sum(qty), 0)::text AS qty FROM stock_moves
       WHERE tenant_id = ${tenantId}::uuid AND item_id = ${input.itemId}::uuid
         AND lot_code = ${input.lotCode}
         AND (${direction === 'in'} OR warehouse_id = ${input.warehouseId}::uuid)`;
    if (direction === 'in') {
      if (compare(row!.qty, '0') > 0) throw new ConflictException({ code: 'SERIAL_IN_STOCK' });
    } else if (compare(row!.qty, qty) < 0) {
      throw new ConflictException({ code: 'LOT_INSUFFICIENT', available: row!.qty });
    }
  }

  private async writeBalance(
    tx: TenantTx,
    tenantId: string,
    input: { itemId: string; warehouseId: string },
    qty: string,
    value: string,
  ): Promise<void> {
    // Nothing on hand holds no value; any rounding dust goes with it.
    const v = isZero(qty) ? '0' : value;
    await tx.stockBalance.update({
      where: {
        tenantId_itemId_warehouseId: {
          tenantId,
          itemId: input.itemId,
          warehouseId: input.warehouseId,
        },
      },
      data: { qty, value: v },
      select: { itemId: true },
    });
  }

  private async insertMove(
    tx: TenantTx,
    ctx: StockCtx,
    input: ReceiptInput | IssueInput,
    signedQty: string,
    unit: string,
    signedTotal: string,
  ): Promise<string> {
    const m = await tx.stockMove.create({
      data: {
        tenantId: ctx.tenantId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        kind: input.kind,
        date: input.date,
        qty: signedQty,
        unitCost: unit,
        totalCost: signedTotal,
        sourceType: input.sourceType,
        sourceId: input.sourceId ?? null,
        journalEntryId: input.journalEntryId ?? null,
        memo: input.memo ?? null,
        lotCode: input.lotCode ?? null,
        expiryDate: input.expiryDate ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    return m.id;
  }

  /** Take `qty` from the oldest layers. Returns the cost of what was taken. */
  private async consumeLayers(
    tx: TenantTx,
    tenantId: string,
    input: { itemId: string; warehouseId: string },
    qty: string,
  ): Promise<string> {
    const layers = await tx.$queryRaw<{ id: string; qty: string; cost: string }[]>`
      SELECT id, qty_remaining::text AS qty, unit_cost::text AS cost FROM fifo_layers
       WHERE tenant_id = ${tenantId}::uuid AND item_id = ${input.itemId}::uuid
         AND warehouse_id = ${input.warehouseId}::uuid AND qty_remaining > 0
       ORDER BY received_date, created_at, id
       FOR UPDATE`;
    let left = qty;
    let cost = '0';
    for (const l of layers) {
      if (isZero(left)) break;
      const take = compare(l.qty, left) < 0 ? l.qty : left;
      cost = add(cost, round(mul(take, l.cost), COST_SCALE));
      await tx.fifoLayer.update({
        where: { id: l.id },
        data: { qtyRemaining: sub(l.qty, take) },
        select: { id: true },
      });
      left = sub(left, take);
    }
    if (!isZero(left)) throw new ConflictException({ code: 'LAYERS_OUT_OF_SYNC' });
    return cost;
  }

  private async lastCost(
    tx: TenantTx,
    tenantId: string,
    input: { itemId: string; warehouseId: string },
  ): Promise<string> {
    const rows = await tx.$queryRaw<{ cost: string }[]>`
      SELECT unit_cost::text AS cost FROM stock_moves
       WHERE tenant_id = ${tenantId}::uuid AND item_id = ${input.itemId}::uuid
         AND qty > 0 AND unit_cost > 0
       ORDER BY date DESC, created_at DESC, id DESC LIMIT 1`;
    return rows[0]?.cost ?? '0';
  }
}
