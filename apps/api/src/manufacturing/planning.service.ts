import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round, sub } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { nextSalesNumber } from '../sales/posting.js';
import { audit, type Ctx } from './common.js';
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

/** What `qty` of the product takes, following the recipe. */
async function fromRecipe(tx: TenantTx, where: { id: string } | { itemId: string }, qty: string) {
  const recipe = await tx.mfgRecipe.findFirst({
    where: { ...where, ...('itemId' in where ? { isActive: true } : {}) },
    include: { lines: { orderBy: { lineNo: 'asc' } } },
  });
  if (!recipe) return null;
  const output = recipe.outputQty.toFixed();
  const scaled = (cost: string) => div(mul(cost, qty), output, 6);
  return {
    id: recipe.id,
    labourCost: scaled(recipe.labourCost.toFixed()),
    overheadCost: scaled(recipe.overheadCost.toFixed()),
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
  async create(tx: TenantTx, ctx: Ctx, input: PlanInput & { itemId: string }) {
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
        labourCost: recipe?.labourCost ?? '0',
        overheadCost: recipe?.overheadCost ?? '0',
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.writeMaterials(tx, ctx.tenantId, order.id, materials);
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
    const was = order.plannedQty.toFixed();
    const qty = input.plannedQty ?? was;
    const rescale = compare(qty, was) !== 0;

    let materials = input.materials;
    let costs: { labourCost: string; overheadCost: string } | undefined;
    if (materials) await this.checkMaterials(tx, order.itemId, materials);
    if (rescale) {
      const recipe = order.recipeId ? await fromRecipe(tx, { id: order.recipeId }, qty) : null;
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
    await tx.mfgOrder.update({
      where: { id },
      data: {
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
    await audit(tx, ctx, 'order.update', 'mfg_order', id, {
      number: order.number,
      plannedQty: qty,
    });
    return { id };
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
      },
    });
    if (!o) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const ids = [...new Set([...o.materials, ...o.consumption].map((m) => m.itemId))];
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
      outputs: o.outputs.map((out) => ({
        qty: out.qty.toFixed(),
        lotCode: out.lotCode,
        expiryDate: out.expiryDate ? fmt(out.expiryDate) : null,
        cost: seen(out.cost),
      })),
      entries: entries.map((e) => ({ ...e, date: fmt(e.date) })),
    };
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
        short: short(required, onHand.get(key) ?? '0'),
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
