import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, round, roundToCurrency, sub } from '@trova/money';
import { stepsCost } from './order.service.js';
import { audit, currencyOf, type Ctx } from './common.js';
import { baseNeed } from './recipe-consumption.js';

export interface RecipeInput {
  outputQty: string;
  labourCost?: string;
  overheadCost?: string;
  notes?: string | null;
  isActive?: boolean;
  lines: { itemId: string; qty: string; unit?: string | null; wastePct?: string }[];
  /** Left out: kept as they are. */
  steps?: { name: string; workCentreId: string; minutes: string }[];
  byProducts?: { itemId: string; qty: string; unitValue: string }[];
}

const itemSelect = { id: true, sku: true, nameAr: true, baseUnit: true } as const;

/** The stocked items a recipe or an order can use, with their other units. */
export async function materialOptions(tx: TenantTx) {
  const items = await tx.item.findMany({
    where: { isActive: true, isStocked: true },
    select: {
      ...itemSelect,
      tracking: true,
      units: { select: { unit: true, factor: true }, orderBy: { factor: 'asc' } },
    },
    orderBy: { sku: 'asc' },
  });
  return items.map((i) => ({
    ...i,
    units: i.units.map((u) => ({ unit: u.unit, factor: u.factor.toFixed() })),
  }));
}

/**
 * What a base unit of each item costs today: the average over all warehouses, or the last
 * receipt when none is on hand. Items never received are left out.
 */
export async function unitCosts(tx: TenantTx, itemIds: string[]): Promise<Map<string, string>> {
  const held = await tx.stockBalance.groupBy({
    by: ['itemId'],
    where: { itemId: { in: itemIds } },
    _sum: { qty: true, value: true },
  });
  const costs = new Map<string, string>();
  for (const h of held) {
    const qty = h._sum.qty?.toFixed() ?? '0';
    if (compare(qty, '0') > 0) costs.set(h.itemId, div(h._sum.value!.toFixed(), qty, 6));
  }
  const rest = itemIds.filter((id) => !costs.has(id));
  if (!rest.length) return costs;
  const last = await tx.stockMove.findMany({
    where: { itemId: { in: rest }, qty: { gt: 0 }, unitCost: { gt: 0 } },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    distinct: ['itemId'],
    select: { itemId: true, unitCost: true },
  });
  for (const m of last) costs.set(m.itemId, m.unitCost.toFixed());
  return costs;
}

@Injectable()
export class RecipesService {
  /** One recipe in full when `id` is given, otherwise the list. */
  private async read(tx: TenantTx, tenantId: string, seeCosts: boolean, q?: string, id?: string) {
    const currency = await currencyOf(tx, tenantId);
    const contains = { contains: q ?? '', mode: 'insensitive' } as const;
    const recipes = await tx.mfgRecipe.findMany({
      where: {
        id,
        ...(q ? { item: { OR: [{ sku: contains }, { nameAr: contains }] } } : {}),
      },
      include: {
        item: { select: { ...itemSelect, isStocked: true, salePrice: true } },
        lines: {
          include: { item: { select: { ...itemSelect, tracking: true } } },
          orderBy: { lineNo: 'asc' },
        },
        steps: { orderBy: { no: 'asc' } },
        byproducts: true,
      },
      orderBy: { item: { sku: 'asc' } },
    });
    const rates = new Map(
      (await tx.mfgWorkCentre.findMany({ select: { id: true, hourlyCost: true } })).map((c) => [
        c.id,
        c.hourlyCost.toFixed(),
      ]),
    );
    const costs = seeCosts
      ? await unitCosts(tx, [...new Set(recipes.flatMap((r) => r.lines.map((l) => l.itemId)))])
      : new Map<string, string>();

    return recipes.map((r) => {
      let missingCost = false;
      let materials = '0';
      const lines = r.lines.map((l) => {
        const line = {
          qty: l.qty.toFixed(),
          factor: l.factor.toFixed(),
          wastePct: l.wastePct.toFixed(),
        };
        const need = baseNeed(line);
        const unitCost = costs.get(l.itemId) ?? null;
        const cost = unitCost === null ? null : round(mul(need, unitCost), 6);
        if (cost === null) missingCost = seeCosts;
        else materials = add(materials, cost);
        return {
          itemId: l.itemId,
          sku: l.item.sku,
          nameAr: l.item.nameAr,
          baseUnit: l.item.baseUnit,
          unit: l.unit,
          ...line,
          baseQty: round(need, 6),
          unitCost,
          cost,
          tracking: l.item.tracking,
        };
      });
      const labour = r.steps.length
        ? stepsCost(
            r.steps.map((s) => ({
              minutes: s.minutes.toFixed(),
              hourlyCost: rates.get(s.workCentreId)!,
            })),
          )
        : r.labourCost.toFixed();
      const byValue = add(
        '0',
        ...r.byproducts.map((b) => round(mul(b.qty.toFixed(), b.unitValue.toFixed()), 6)),
      );
      const batch =
        seeCosts && !missingCost
          ? sub(add(materials, labour, r.overheadCost.toFixed()), byValue)
          : null;
      const unitCost = batch === null ? null : div(batch, r.outputQty.toFixed(), 6);
      const price = r.item.salePrice?.toFixed() ?? null;
      const margin =
        unitCost === null || price === null || isZero(price)
          ? null
          : div(mul(sub(price, unitCost), '100'), price, 2);
      const { isStocked, sku, nameAr, baseUnit } = r.item;
      return {
        id: r.id,
        kind: isStocked ? ('produce' as const) : ('on_sale' as const),
        isActive: r.isActive,
        outputQty: r.outputQty.toFixed(),
        lineCount: lines.length,
        item: { id: r.itemId, sku, nameAr, baseUnit, salePrice: price },
        cost: batch === null ? null : roundToCurrency(batch, currency),
        unitCost,
        margin,
        missingCost,
        notes: r.notes,
        labourCost: seeCosts ? r.labourCost.toFixed() : null,
        overheadCost: seeCosts ? r.overheadCost.toFixed() : null,
        lines,
        steps: r.steps.map((s) => ({
          name: s.name,
          workCentreId: s.workCentreId,
          minutes: s.minutes.toFixed(),
        })),
        byProducts: r.byproducts.map((b) => ({
          itemId: b.itemId,
          qty: b.qty.toFixed(),
          unitValue: seeCosts ? b.unitValue.toFixed() : null,
        })),
      };
    });
  }

  async list(tx: TenantTx, tenantId: string, seeCosts: boolean, q?: string) {
    const all = await this.read(tx, tenantId, seeCosts, q);
    return all.map(
      ({
        notes: _n,
        labourCost: _l,
        overheadCost: _o,
        lines: _x,
        steps: _s,
        byProducts: _b,
        ...r
      }) => r,
    );
  }

  async get(tx: TenantTx, tenantId: string, seeCosts: boolean, id: string) {
    const [recipe] = await this.read(tx, tenantId, seeCosts, undefined, id);
    if (!recipe) throw new NotFoundException({ code: 'RECIPE_NOT_FOUND' });
    return recipe;
  }

  async candidates(tx: TenantTx) {
    const products = await tx.item.findMany({
      where: { isActive: true, mfgRecipes: { none: {} } },
      select: { ...itemSelect, isStocked: true },
      orderBy: { sku: 'asc' },
    });
    return { products, materials: await materialOptions(tx) };
  }

  async create(tx: TenantTx, ctx: Ctx, itemId: string, input: RecipeInput) {
    const { item, lines } = await this.check(tx, itemId, input);
    if (!item.isActive) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    if (await tx.mfgRecipe.findFirst({ where: { itemId }, select: { id: true } })) {
      throw new ConflictException({ code: 'RECIPE_EXISTS' });
    }
    const recipe = await tx.mfgRecipe.create({
      data: {
        tenantId: ctx.tenantId,
        itemId,
        outputQty: input.outputQty,
        labourCost: input.labourCost ?? '0',
        overheadCost: input.overheadCost ?? '0',
        notes: input.notes ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await this.writeLines(tx, ctx.tenantId, recipe.id, lines);
    await this.writeRouting(tx, ctx.tenantId, recipe.id, input);
    await audit(tx, ctx, 'recipe.create', 'mfg_recipe', recipe.id, { itemId });
    return recipe;
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, input: RecipeInput) {
    const recipe = await this.lock(tx, id);
    const active = input.isActive ?? recipe.isActive;
    const labourCost = input.labourCost ?? recipe.labourCost.toFixed();
    const overheadCost = input.overheadCost ?? recipe.overheadCost.toFixed();
    const { lines } = await this.check(tx, recipe.itemId, {
      ...input,
      isActive: active,
      labourCost,
      overheadCost,
    });
    await tx.mfgRecipe.update({
      where: { id },
      data: {
        outputQty: input.outputQty,
        labourCost,
        overheadCost,
        notes: input.notes === undefined ? recipe.notes : input.notes,
        isActive: active,
      },
      select: { id: true },
    });
    await tx.mfgRecipeLine.deleteMany({ where: { recipeId: id } });
    await this.writeLines(tx, ctx.tenantId, id, lines);
    await this.writeRouting(tx, ctx.tenantId, id, input);
    await audit(tx, ctx, 'recipe.update', 'mfg_recipe', id, { itemId: recipe.itemId });
    return { id };
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    const recipe = await this.lock(tx, id);
    await tx.mfgRecipe.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'recipe.delete', 'mfg_recipe', id, { itemId: recipe.itemId });
  }

  private async lock(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM mfg_recipes WHERE id = ${id}::uuid FOR UPDATE`;
    const recipe = await tx.mfgRecipe.findUnique({ where: { id } });
    if (!recipe) throw new NotFoundException({ code: 'RECIPE_NOT_FOUND' });
    return recipe;
  }

  private async check(tx: TenantTx, itemId: string, input: RecipeInput) {
    const ids = input.lines.map((l) => l.itemId);
    if (ids.includes(itemId)) throw new BadRequestException({ code: 'RECIPE_USES_ITSELF' });
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
    }
    // The other half of the guard in the item update: whoever comes second sees the first.
    for (const id of [itemId, ...ids].sort()) {
      await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
    }
    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: [itemId, ...ids] } },
          select: {
            id: true,
            baseUnit: true,
            isStocked: true,
            isActive: true,
            tracking: true,
            units: { select: { unit: true, factor: true } },
          },
        })
      ).map((i) => [i.id, i]),
    );
    const item = items.get(itemId);
    if (!item) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    const onSale = !item.isStocked;
    const hasCost = [input.labourCost, input.overheadCost].some((v) => v && !isZero(v));
    if (onSale && hasCost) throw new BadRequestException({ code: 'RECIPE_COSTS_NOT_ALLOWED' });

    const lines = input.lines.map((l, i) => {
      const material = items.get(l.itemId);
      // A recipe being switched off may keep an ingredient that has since gone inactive.
      if (!material?.isStocked || (!material.isActive && input.isActive !== false)) {
        throw new BadRequestException({ code: 'ITEM_NOT_STOCKABLE', itemId: l.itemId });
      }
      if (onSale && material.tracking !== 'none') {
        throw new BadRequestException({ code: 'RECIPE_ITEM_TRACKED', itemId: l.itemId });
      }
      const unit = l.unit && l.unit !== material.baseUnit ? l.unit : null;
      const factor = unit ? material.units.find((u) => u.unit === unit)?.factor.toFixed() : '1';
      if (!factor) throw new BadRequestException({ code: 'UNIT_NOT_FOUND', itemId: l.itemId });
      return {
        lineNo: i + 1,
        itemId: l.itemId,
        qty: l.qty,
        unit,
        factor,
        wastePct: l.wastePct ?? '0',
      };
    });
    await this.checkRouting(tx, itemId, ids, onSale, input);
    return { item, lines };
  }

  private async checkRouting(
    tx: TenantTx,
    itemId: string,
    materialIds: string[],
    onSale: boolean,
    { steps, byProducts }: RecipeInput,
  ): Promise<void> {
    if (onSale && (steps?.length || byProducts?.length)) {
      throw new BadRequestException({ code: 'RECIPE_COSTS_NOT_ALLOWED' });
    }
    const centres = [...new Set((steps ?? []).map((s) => s.workCentreId))];
    if ((await tx.mfgWorkCentre.count({ where: { id: { in: centres } } })) !== centres.length) {
      throw new BadRequestException({ code: 'WORK_CENTRE_NOT_FOUND' });
    }
    const ids = (byProducts ?? []).map((b) => b.itemId);
    if (ids.includes(itemId) || ids.some((id) => materialIds.includes(id))) {
      throw new BadRequestException({ code: 'RECIPE_USES_ITSELF' });
    }
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
    // Batches and serials would need numbers at every finish: not for by-products.
    const usable = await tx.item.count({
      where: { id: { in: ids }, isActive: true, isStocked: true, tracking: 'none' },
    });
    if (usable !== ids.length) throw new BadRequestException({ code: 'BY_PRODUCT_NOT_ALLOWED' });
  }

  private async writeRouting(
    tx: TenantTx,
    tenantId: string,
    recipeId: string,
    { steps, byProducts }: RecipeInput,
  ): Promise<void> {
    if (steps) {
      await tx.mfgRecipeStep.deleteMany({ where: { recipeId } });
      await tx.mfgRecipeStep.createMany({
        data: steps.map((s, i) => ({ ...s, no: i + 1, tenantId, recipeId })),
      });
    }
    if (byProducts) {
      await tx.mfgRecipeByproduct.deleteMany({ where: { recipeId } });
      await tx.mfgRecipeByproduct.createMany({
        data: byProducts.map((b) => ({ ...b, tenantId, recipeId })),
      });
    }
  }

  private async writeLines(
    tx: TenantTx,
    tenantId: string,
    recipeId: string,
    lines: {
      lineNo: number;
      itemId: string;
      qty: string;
      unit: string | null;
      factor: string;
      wastePct: string;
    }[],
  ): Promise<void> {
    await tx.mfgRecipeLine.createMany({
      data: lines.map((l) => ({ ...l, tenantId, recipeId })),
    });
  }
}
