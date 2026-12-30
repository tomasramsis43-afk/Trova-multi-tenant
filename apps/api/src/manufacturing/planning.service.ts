import { variances, type StandardLine } from './standard.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { invoicedByLine } from '../sales/order-remaining.js';
import { nextSalesNumber } from '../sales/posting.js';
import { assertNoSubcontractBill } from './subcontract-billing.js';
import { audit, type Ctx } from './common.js';
import { stepsCost } from './order.service.js';
import { baseNeed } from './recipe-consumption.js';
import { materialOptions } from './recipes.service.js';

export type OrderStatus = 'planned' | 'in_progress' | 'done' | 'cancelled' | 'reversed';

export interface PlanInput {
  plannedQty: string;
  warehouseId: string;
  outputWarehouseId?: string;
  plannedDate: string;
  notes?: string | null;
  materials?: { itemId: string; qty: string }[];
  /** A supplier who makes the goods from our materials; their charge is the labour cost. */
  subcontractorId?: string | null;
  subcontractFee?: string;
}

const itemSelect = { id: true, sku: true, nameAr: true, baseUnit: true } as const;
const short = (need: string, onHand: string) =>
  compare(need, onHand) > 0 ? sub(need, onHand) : '0';
const balanceKey = (itemId: string, warehouseId: string) => `${itemId}:${warehouseId}`;

async function balances(tx: TenantTx, itemIds: string[]): Promise<Map<string, string>> {
  const rows = await tx.stockBalance.findMany({
    where: { itemId: { in: itemIds } },
    select: { itemId: true, warehouseId: true, qty: true },
  });
  return new Map(rows.map((r) => [balanceKey(r.itemId, r.warehouseId), r.qty.toFixed()]));
}

/**
 * Ordered from suppliers and not yet received, by item and warehouse: orders confirmed or
 * waiting for approval, so that nobody orders twice. A draft has not been sent and a closed
 * one is not coming.
 */
async function onOrder(tx: TenantTx, itemIds: string[]): Promise<Map<string, string>> {
  const lines = await tx.purchaseOrderLine.findMany({
    where: {
      itemId: { in: itemIds },
      isStocked: true,
      order: { status: { in: ['confirmed', 'pending_approval'] } },
    },
    select: { id: true, itemId: true, qty: true, order: { select: { warehouseId: true } } },
  });
  const received = await tx.goodsReceiptLine.groupBy({
    by: ['orderLineId'],
    where: { orderLineId: { in: lines.map((l) => l.id) }, receipt: { status: 'posted' } },
    _sum: { qty: true },
  });
  const came = new Map(received.map((r) => [r.orderLineId, r._sum.qty?.toFixed() ?? '0']));
  const open = new Map<string, string>();
  for (const l of lines) {
    const key = balanceKey(l.itemId, l.order.warehouseId);
    const left = short(l.qty.toFixed(), came.get(l.id) ?? '0');
    open.set(key, add(open.get(key) ?? '0', left));
  }
  return open;
}

/** What `qty` of the product takes, following the recipe. */
export async function fromRecipe(
  tx: TenantTx,
  where: { id: string } | { itemId: string },
  qty: string,
) {
  const found = await tx.mfgRecipe.findFirst({
    where: { ...where, ...('itemId' in where ? { isActive: true } : {}) },
    include: {
      lines: { orderBy: { lineNo: 'asc' } },
      steps: { orderBy: { no: 'asc' } },
      byproducts: true,
    },
  });
  if (!found) return null;
  const centres = await tx.mfgWorkCentre.findMany({
    where: { id: { in: found.steps.map((s) => s.workCentreId) } },
  });
  const recipe = {
    ...found,
    steps: found.steps.map((s) => ({
      ...s,
      hourlyCost: centres.find((c) => c.id === s.workCentreId)!.hourlyCost.toFixed(),
    })),
  };
  const output = recipe.outputQty.toFixed();
  const scaled = (cost: string) => div(mul(cost, qty), output, 6);
  const steps = recipe.steps.map((s) => ({
    minutes: round(scaled(s.minutes.toFixed()), 2, 'up'),
    hourlyCost: s.hourlyCost,
  }));
  return {
    id: recipe.id,
    // Steps, where there are any, are the labour: the fixed figure is not used.
    labourCost: steps.length ? stepsCost(steps) : scaled(recipe.labourCost.toFixed()),
    overheadCost: scaled(recipe.overheadCost.toFixed()),
    steps: recipe.steps.map((s) => ({
      no: s.no,
      name: s.name,
      workCentreId: s.workCentreId,
      hourlyCost: s.hourlyCost,
      plannedMinutes: round(scaled(s.minutes.toFixed()), 2, 'up'),
    })),
    byProducts: recipe.byproducts.map((b) => ({
      itemId: b.itemId,
      unitValue: b.unitValue.toFixed(),
      plannedQty: round(scaled(b.qty.toFixed()), 4),
    })),
    materials: recipe.lines.map((l) => ({
      itemId: l.itemId,
      qty: round(
        baseNeed(
          { qty: l.qty.toFixed(), factor: l.factor.toFixed(), wastePct: l.wastePct.toFixed() },
          qty,
          output,
        ),
        4,
        'up',
      ),
    })),
  };
}

/** Planning production orders and reading them. Nothing here moves stock or money. */
@Injectable()
export class PlanningService {
  async create(
    tx: TenantTx,
    ctx: Ctx,
    input: PlanInput & { itemId: string; salesOrderId?: string },
  ) {
    if (
      input.salesOrderId &&
      !(await tx.salesOrder.count({ where: { id: input.salesOrderId, kind: 'order' } }))
    ) {
      throw new BadRequestException({ code: 'ORDER_NOT_FOUND' });
    }
    const item = await tx.item.findUnique({
      where: { id: input.itemId },
      select: { isStocked: true, isActive: true },
    });
    if (!item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    if (!item.isStocked || !item.isActive) {
      throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE', itemId: input.itemId });
    }
    const outputWarehouseId = input.outputWarehouseId ?? input.warehouseId;
    const branch = await this.branchOf(tx, input.warehouseId, outputWarehouseId);
    const recipe = await fromRecipe(tx, { itemId: input.itemId }, input.plannedQty);
    const materials = input.materials ?? recipe?.materials;
    if (!materials) throw new ConflictException({ code: 'RECIPE_REQUIRED' });
    if (input.materials) await this.checkMaterials(tx, input.itemId, input.materials);
    if (input.subcontractorId) await this.checkSubcontractor(tx, input.subcontractorId);
    else if (input.subcontractFee !== undefined) {
      throw new BadRequestException({ code: 'SUBCONTRACTOR_REQUIRED' });
    }
    const date = toDate(input.plannedDate);
    const number = await nextSalesNumber(
      tx,
      ctx.tenantId,
      branch.id,
      branch.code,
      'MO',
      date.getUTCFullYear(),
    );
    const order = await tx.mfgOrder.create({
      data: {
        tenantId: ctx.tenantId,
        number,
        branchId: branch.id,
        itemId: input.itemId,
        recipeId: recipe?.id ?? null,
        plannedQty: input.plannedQty,
        warehouseId: input.warehouseId,
        outputWarehouseId,
        plannedDate: date,
        notes: input.notes ?? null,
        // A subcontractor does the work: their charge stands in for labour and work centres.
        labourCost: input.subcontractorId
          ? (input.subcontractFee ?? '0')
          : (recipe?.labourCost ?? '0'),
        overheadCost: recipe?.overheadCost ?? '0',
        subcontractorId: input.subcontractorId ?? null,
        salesOrderId: input.salesOrderId ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.writeMaterials(tx, ctx.tenantId, order.id, materials);
    await this.writeRouting(
      tx,
      ctx.tenantId,
      order.id,
      input.subcontractorId && recipe ? { ...recipe, steps: [] } : recipe,
    );
    await audit(tx, ctx, 'order.create', 'mfg_order', order.id, {
      number,
      plannedQty: input.plannedQty,
    });
    return { id: order.id, number };
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: Partial<PlanInput>) {
    await tx.$executeRaw`SELECT 1 FROM mfg_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.mfgOrder.findUnique({ where: { id }, include: { materials: true } });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    if (order.status !== 'planned') throw new ConflictException({ code: 'ORDER_NOT_PLANNED' });
    const warehouseId = input.warehouseId ?? order.warehouseId;
    const outputWarehouseId = input.outputWarehouseId ?? order.outputWarehouseId;
    const branch = await this.branchOf(tx, warehouseId, outputWarehouseId);
    const subcontractorId =
      input.subcontractorId === undefined ? order.subcontractorId : input.subcontractorId;
    if (input.subcontractorId) await this.checkSubcontractor(tx, input.subcontractorId);
    if (input.subcontractFee !== undefined && !subcontractorId) {
      throw new BadRequestException({ code: 'SUBCONTRACTOR_REQUIRED' });
    }
    const was = order.plannedQty.toFixed();
    const qty = input.plannedQty ?? was;
    // Changing who does the work brings the labour back from the recipe or away from it.
    const moved = subcontractorId !== order.subcontractorId;
    if (moved) await assertNoSubcontractBill(tx, id);
    const rescale = compare(qty, was) !== 0 || moved;

    let materials = input.materials;
    let costs: { labourCost: string; overheadCost: string } | undefined;
    let routing: Awaited<ReturnType<typeof fromRecipe>> = null;
    if (materials) await this.checkMaterials(tx, order.itemId, materials);
    if (rescale) {
      const recipe = order.recipeId ? await fromRecipe(tx, { id: order.recipeId }, qty) : null;
      routing = recipe;
      const scale = (v: string) => div(mul(v, qty), was, 6);
      costs = recipe ?? {
        labourCost: scale(order.labourCost.toFixed()),
        overheadCost: scale(order.overheadCost.toFixed()),
      };
      materials ??=
        recipe?.materials ??
        order.materials.map((m) => ({
          itemId: m.itemId,
          qty: div(mul(m.plannedQty.toFixed(), qty), was, 4, 'up'),
        }));
    }
    // Only the worker changed: the order's own materials stay.
    if (compare(qty, was) === 0) materials = input.materials;
    // Back in the house with no recipe: the subcontractor's fee is not labour.
    if (moved && !subcontractorId && !routing && costs) costs = { ...costs, labourCost: '0' };
    if (subcontractorId) {
      const scaled = div(mul(order.labourCost.toFixed(), qty), was, 6);
      const fee = input.subcontractFee ?? (moved ? '0' : scaled);
      costs = {
        overheadCost: costs?.overheadCost ?? order.overheadCost.toFixed(),
        labourCost: fee,
      };
      if (routing) routing = { ...routing, steps: [] };
      else if (moved) await tx.mfgOrderStep.deleteMany({ where: { orderId: id } });
    }
    await tx.mfgOrder.update({
      where: { id },
      data: {
        subcontractorId,
        plannedQty: qty,
        warehouseId,
        outputWarehouseId,
        branchId: branch.id,
        plannedDate: input.plannedDate ? toDate(input.plannedDate) : undefined,
        notes: input.notes,
        labourCost: costs?.labourCost,
        overheadCost: costs?.overheadCost,
      },
      select: { id: true },
    });
    if (materials) {
      await tx.mfgOrderMaterial.deleteMany({ where: { orderId: id } });
      await this.writeMaterials(tx, ctx.tenantId, id, materials);
    }
    if (routing) {
      await tx.mfgOrderStep.deleteMany({ where: { orderId: id } });
      await tx.mfgOrderByproduct.deleteMany({ where: { orderId: id } });
      await this.writeRouting(tx, ctx.tenantId, id, routing);
    } else if (rescale) {
      // No recipe to follow any more: the order's own routing grows or shrinks with it.
      const scale = (v: { toFixed(): string }, places: number) =>
        round(div(mul(v.toFixed(), qty), was, 8), places, 'up');
      for (const s of await tx.mfgOrderStep.findMany({ where: { orderId: id } })) {
        await tx.mfgOrderStep.updateMany({
          where: { orderId: id, no: s.no },
          data: { plannedMinutes: scale(s.plannedMinutes, 2) },
        });
      }
      for (const b of await tx.mfgOrderByproduct.findMany({ where: { orderId: id } })) {
        await tx.mfgOrderByproduct.updateMany({
          where: { orderId: id, itemId: b.itemId },
          data: { plannedQty: scale(b.plannedQty, 4) },
        });
      }
    }
    await audit(tx, ctx, 'order.update', 'mfg_order', id, {
      number: order.number,
      plannedQty: qty,
    });
    return { id };
  }

  /**
   * What a sales order still lacks of each product that has a recipe: what is left to invoice,
   * less what its warehouse holds and what open production orders are already making.
   */
  async shortages(tx: TenantTx, salesOrderId: string) {
    const order = await tx.salesOrder.findFirst({
      where: { id: salesOrderId, kind: 'order' },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const { invoiced } = await invoicedByLine(tx, order);
    const need = new Map<string, string>();
    for (const l of order.lines) {
      const left = sub(l.qty.toFixed(), invoiced.get(l.lineNo)!);
      need.set(l.itemId, add(need.get(l.itemId) ?? '0', left));
    }
    const items = await tx.item.findMany({
      where: {
        id: { in: [...need.keys()] },
        isStocked: true,
        isActive: true,
        mfgRecipes: { some: { isActive: true } },
      },
      select: itemSelect,
      orderBy: { sku: 'asc' },
    });
    const ids = items.map((i) => i.id);
    const onHand = await balances(tx, ids);
    const open = await tx.mfgOrder.findMany({
      where: {
        itemId: { in: ids },
        outputWarehouseId: order.warehouseId,
        status: { in: ['planned', 'in_progress'] },
      },
      select: { itemId: true, plannedQty: true, producedQty: true },
    });
    return {
      warehouseId: order.warehouseId,
      lines: items.map((i) => {
        const held = onHand.get(balanceKey(i.id, order.warehouseId)) ?? '0';
        const coming = add(
          '0',
          ...open
            .filter((o) => o.itemId === i.id)
            .map((o) => short(o.plannedQty.toFixed(), o.producedQty?.toFixed() ?? '0')),
        );
        const have = add(compare(held, '0') > 0 ? held : '0', coming);
        return {
          itemId: i.id,
          sku: i.sku,
          nameAr: i.nameAr,
          baseUnit: i.baseUnit,
          required: need.get(i.id)!,
          onHand: held,
          inProduction: coming,
          missing: short(need.get(i.id)!, have),
        };
      }),
    };
  }

  async list(
    tx: TenantTx,
    seeCosts: boolean,
    q: { status?: OrderStatus; q?: string; from?: string; to?: string; limit: number },
  ) {
    const contains = { contains: q.q ?? '', mode: 'insensitive' } as const;
    const orders = await tx.mfgOrder.findMany({
      where: {
        status: q.status,
        plannedDate: {
          gte: q.from ? toDate(q.from) : undefined,
          lte: q.to ? toDate(q.to) : undefined,
        },
        ...(q.q
          ? {
              OR: [
                { number: contains },
                { item: { OR: [{ sku: contains }, { nameAr: contains }] } },
              ],
            }
          : {}),
      },
      include: { item: { select: itemSelect }, materials: true },
      orderBy: [{ plannedDate: 'desc' }, { number: 'desc' }],
      take: q.limit,
    });
    const onHand = await balances(
      tx,
      orders.flatMap((o) => (o.status === 'planned' ? o.materials.map((m) => m.itemId) : [])),
    );
    return orders.map((o) => ({
      id: o.id,
      number: o.number,
      status: o.status,
      item: o.item,
      plannedQty: o.plannedQty.toFixed(),
      producedQty: o.producedQty?.toFixed() ?? null,
      plannedDate: fmt(o.plannedDate),
      finishedOn: o.finishedOn ? fmt(o.finishedOn) : null,
      productCost: seeCosts ? (o.productCost?.toFixed() ?? null) : null,
      short:
        o.status === 'planned' &&
        o.materials.some(
          (m) =>
            compare(
              m.plannedQty.toFixed(),
              onHand.get(balanceKey(m.itemId, o.warehouseId)) ?? '0',
            ) > 0,
        ),
    }));
  }

  async get(tx: TenantTx, seeCosts: boolean, id: string) {
    const o = await tx.mfgOrder.findUnique({
      where: { id },
      include: {
        item: { select: { ...itemSelect, tracking: true } },
        warehouse: { select: { id: true, nameAr: true } },
        outputWarehouse: { select: { id: true, nameAr: true } },
        materials: true,
        consumption: { orderBy: [{ itemId: 'asc' }, { lotCode: 'asc' }] },
        outputs: { orderBy: { lineNo: 'asc' } },
        completions: { orderBy: { no: 'asc' } },
        steps: { orderBy: { no: 'asc' } },
        byproducts: true,
      },
    });
    if (!o) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const ids = [...new Set([...o.materials, ...o.consumption].map((m) => m.itemId))];
    const centres = await tx.mfgWorkCentre.findMany({
      where: { id: { in: o.steps.map((s) => s.workCentreId) } },
      select: { id: true, name: true },
    });
    const byItems = await tx.item.findMany({
      where: { id: { in: o.byproducts.map((b) => b.itemId) } },
      select: itemSelect,
      orderBy: { sku: 'asc' },
    });
    const live = o.completions.filter((c) => !c.reversedOn);
    const items = await tx.item.findMany({
      where: { id: { in: ids } },
      select: { ...itemSelect, tracking: true },
      orderBy: { sku: 'asc' },
    });
    const onHand = await balances(tx, ids);
    const made = new Set(
      (
        await tx.mfgRecipe.findMany({
          where: { itemId: { in: ids }, isActive: true },
          select: { itemId: true },
        })
      ).map((r) => r.itemId),
    );
    const tracked = items.filter((i) => i.tracking !== 'none').map((i) => i.id);
    const lots = tracked.length
      ? await tx.$queryRaw<
          { itemId: string; code: string; qty: string; expiryDate: string | null }[]
        >`
          SELECT item_id AS "itemId", lot_code AS code, sum(qty)::text AS qty,
                 max(expiry_date)::text AS "expiryDate"
            FROM stock_moves
           WHERE warehouse_id = ${o.warehouseId}::uuid AND item_id = ANY(${tracked}::uuid[])
             AND lot_code IS NOT NULL
           GROUP BY item_id, lot_code
          HAVING sum(qty) > 0
           ORDER BY max(expiry_date) NULLS LAST, lot_code`
      : [];
    const entries = await tx.journalEntry.findMany({
      where: { sourceType: 'manufacturing.order', sourceId: id },
      select: { id: true, number: true, date: true },
      orderBy: [{ date: 'asc' }, { number: 'asc' }],
    });
    const seen = (v: { toFixed(): string } | null) => (seeCosts && v ? v.toFixed() : null);

    return {
      id: o.id,
      number: o.number,
      status: o.status,
      item: o.item,
      plannedQty: o.plannedQty.toFixed(),
      producedQty: o.producedQty?.toFixed() ?? null,
      scrapQty: o.scrapQty.toFixed(),
      plannedDate: fmt(o.plannedDate),
      startedOn: o.startedOn ? fmt(o.startedOn) : null,
      finishedOn: o.finishedOn ? fmt(o.finishedOn) : null,
      reversedOn: o.reversedOn ? fmt(o.reversedOn) : null,
      closeReason: o.closeReason,
      notes: o.notes,
      subcontractor: o.subcontractorId
        ? await tx.supplier.findUnique({
            where: { id: o.subcontractorId },
            select: { id: true, nameAr: true },
          })
        : null,
      invoices: o.subcontractorId
        ? (
            await tx.purchaseInvoice.findMany({
              where: { mfgOrderId: id },
              select: { id: true, number: true, status: true },
              orderBy: { createdAt: 'asc' },
            })
          ).map((i) => ({ id: i.id, number: i.number, status: i.status }))
        : [],
      variances:
        seeCosts && o.status === 'done' && o.standardId ? await this.variancesOf(tx, o) : null,
      warehouse: { id: o.warehouse.id, name: o.warehouse.nameAr },
      outputWarehouse: { id: o.outputWarehouse.id, name: o.outputWarehouse.nameAr },
      labourCost: seen(o.labourCost),
      overheadCost: seen(o.overheadCost),
      materialCost: seen(o.materialCost),
      productCost: seen(o.productCost),
      unitCost:
        seeCosts && o.productCost && o.producedQty
          ? div(o.productCost.toFixed(), o.producedQty.toFixed(), 6)
          : null,
      materials: items.map((i) => {
        const planned = o.materials.find((m) => m.itemId === i.id)?.plannedQty.toFixed() ?? '0';
        const have = onHand.get(balanceKey(i.id, o.warehouseId)) ?? '0';
        return {
          itemId: i.id,
          sku: i.sku,
          nameAr: i.nameAr,
          baseUnit: i.baseUnit,
          tracking: i.tracking,
          plannedQty: planned,
          onHand: have,
          short: o.status === 'planned' ? short(planned, have) : '0',
          hasRecipe: made.has(i.id),
          consumed: o.consumption
            .filter((c) => c.itemId === i.id)
            .map((c) => ({
              lotCode: c.lotCode || null,
              qty: c.qty.toFixed(),
              cost: seen(c.cost),
            })),
          ...(i.tracking === 'none'
            ? {}
            : {
                lots: lots.filter((l) => l.itemId === i.id).map(({ itemId: _, ...l }) => l),
              }),
        };
      }),
      completions: live.map((c) => ({
        no: c.no,
        date: fmt(c.date),
        qty: c.qty.toFixed(),
        cost: seen(c.productCost),
      })),
      steps: o.steps.map((s) => ({
        no: s.no,
        name: s.name,
        workCentre: centres.find((c) => c.id === s.workCentreId)!.name,
        hourlyCost: seen(s.hourlyCost),
        plannedMinutes: s.plannedMinutes.toFixed(),
        actualMinutes: s.actualMinutes?.toFixed() ?? null,
        spentMinutes: s.spentMinutes.toFixed(),
      })),
      byProducts: byItems.map((i) => {
        const b = o.byproducts.find((x) => x.itemId === i.id)!;
        return {
          id: i.id,
          sku: i.sku,
          nameAr: i.nameAr,
          baseUnit: i.baseUnit,
          plannedQty: b.plannedQty.toFixed(),
          madeQty: b.madeQty?.toFixed() ?? null,
          value: seen(b.cost),
        };
      }),
      outputs: o.outputs.map((out) => ({
        reversed: o.completions.some((c) => c.no === out.completionNo && c.reversedOn),
        qty: out.qty.toFixed(),
        lotCode: out.lotCode,
        expiryDate: out.expiryDate ? fmt(out.expiryDate) : null,
        cost: seen(out.cost),
      })),
      entries: entries.map((e) => ({ ...e, date: fmt(e.date) })),
    };
  }

  private async variancesOf(
    tx: TenantTx,
    o: {
      standardId: string | null;
      producedQty: { toFixed(): string } | null;
      labourCost: { toFixed(): string };
      overheadCost: { toFixed(): string };
      consumption: { itemId: string; qty: { toFixed(): string }; cost: { toFixed(): string } }[];
    },
  ) {
    const s = await tx.mfgStandardCost.findUniqueOrThrow({ where: { id: o.standardId! } });
    return variances(
      {
        lines: s.lines as unknown as StandardLine[],
        labourCost: s.labourCost.toFixed(),
        overheadCost: s.overheadCost.toFixed(),
      },
      o.producedQty!.toFixed(),
      o.consumption.map((c) => ({
        itemId: c.itemId,
        qty: c.qty.toFixed(),
        cost: c.cost.toFixed(),
      })),
      o.labourCost.toFixed(),
      o.overheadCost.toFixed(),
    );
  }

  /** What the planned orders need from each warehouse, shortages first. */
  async requirements(tx: TenantTx, warehouseId?: string) {
    const rows = await tx.mfgOrderMaterial.findMany({
      where: { order: { status: 'planned', warehouseId } },
      select: {
        itemId: true,
        plannedQty: true,
        item: { select: itemSelect },
        order: { select: { warehouseId: true, warehouse: { select: { nameAr: true } } } },
      },
    });
    const onHand = await balances(
      tx,
      rows.map((r) => r.itemId),
    );
    const coming = await onOrder(
      tx,
      rows.map((r) => r.itemId),
    );
    const need = new Map<
      string,
      { row: (typeof rows)[number]; required: string; orders: number }
    >();
    for (const row of rows) {
      const key = balanceKey(row.itemId, row.order.warehouseId);
      const n = need.get(key) ?? { row, required: '0', orders: 0 };
      n.required = add(n.required, row.plannedQty.toFixed());
      n.orders += 1;
      need.set(key, n);
    }
    return [...need]
      .map(([key, { row, required, orders }]) => ({
        itemId: row.itemId,
        sku: row.item.sku,
        nameAr: row.item.nameAr,
        baseUnit: row.item.baseUnit,
        warehouse: { id: row.order.warehouseId, name: row.order.warehouse.nameAr },
        required,
        onHand: onHand.get(key) ?? '0',
        onOrder: coming.get(key) ?? '0',
        short: short(short(required, onHand.get(key) ?? '0'), coming.get(key) ?? '0'),
        orders,
      }))
      .sort(
        (a, b) =>
          Number(compare(b.short, '0') > 0) - Number(compare(a.short, '0') > 0) ||
          a.sku.localeCompare(b.sku),
      );
  }

  async options(tx: TenantTx) {
    const warehouses = await tx.warehouse.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true, branchId: true },
      orderBy: { code: 'asc' },
    });
    const recipes = await tx.mfgRecipe.findMany({
      where: { isActive: true, item: { isStocked: true, isActive: true } },
      select: { outputQty: true, item: { select: itemSelect } },
      orderBy: { item: { sku: 'asc' } },
    });
    return {
      warehouses: warehouses.map(({ nameAr, ...w }) => ({ ...w, name: nameAr })),
      products: recipes.map((r) => ({ ...r.item, outputQty: r.outputQty.toFixed() })),
      materials: await materialOptions(tx),
      suppliers: (
        await tx.supplier.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true },
          orderBy: { nameAr: 'asc' },
          take: 500,
        })
      ).map((s) => ({ id: s.id, name: s.nameAr })),
    };
  }

  private async branchOf(tx: TenantTx, materialsId: string, outputId: string) {
    const found = await tx.warehouse.findMany({
      where: { id: { in: [materialsId, outputId] }, isActive: true },
      select: { id: true, branchId: true, branch: { select: { code: true } } },
    });
    const materials = found.find((w) => w.id === materialsId);
    const output = found.find((w) => w.id === outputId);
    if (!materials || !output) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    if (materials.branchId !== output.branchId) {
      throw new BadRequestException({ code: 'WAREHOUSES_DIFFERENT_BRANCH' });
    }
    return { id: materials.branchId, code: materials.branch.code };
  }

  private async checkSubcontractor(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.supplier.count({ where: { id, isActive: true } }))) {
      throw new BadRequestException({ code: 'SUPPLIER_NOT_FOUND' });
    }
  }

  private async checkMaterials(
    tx: TenantTx,
    productId: string,
    materials: { itemId: string }[],
  ): Promise<void> {
    const ids = materials.map((m) => m.itemId);
    if (ids.includes(productId)) throw new BadRequestException({ code: 'RECIPE_USES_ITSELF' });
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
    const usable = await tx.item.count({
      where: { id: { in: ids }, isActive: true, isStocked: true },
    });
    if (usable !== ids.length) throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE' });
  }

  private async writeRouting(
    tx: TenantTx,
    tenantId: string,
    orderId: string,
    recipe: Awaited<ReturnType<typeof fromRecipe>>,
  ): Promise<void> {
    if (!recipe) return;
    await tx.mfgOrderStep.createMany({
      data: recipe.steps.map((s) => ({ ...s, tenantId, orderId })),
    });
    await tx.mfgOrderByproduct.createMany({
      data: recipe.byProducts
        .filter((b) => compare(b.plannedQty, '0') > 0)
        .map((b) => ({ ...b, tenantId, orderId })),
    });
  }

  private async writeMaterials(
    tx: TenantTx,
    tenantId: string,
    orderId: string,
    materials: { itemId: string; qty: string }[],
  ): Promise<void> {
    await tx.mfgOrderMaterial.createMany({
      data: materials.map((m) => ({ tenantId, orderId, itemId: m.itemId, plannedQty: m.qty })),
    });
  }
}
