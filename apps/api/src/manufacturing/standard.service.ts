import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, div, mul, round } from '@trova/money';
import { audit, type Ctx } from './common.js';
import { fromRecipe } from './planning.service.js';
import { unitCosts } from './recipes.service.js';
import type { StandardLine } from './standard.js';

/** What a unit of each product should cost, rolled up from its recipe at today's prices. */
@Injectable()
export class StandardCostService {
  private async rollUp(tx: TenantTx, itemId: string, outputQty: string) {
    const recipe = await fromRecipe(tx, { itemId }, outputQty);
    if (!recipe) throw new NotFoundException({ code: 'RECIPE_NOT_FOUND' });
    const costs = await unitCosts(
      tx,
      recipe.materials.map((m) => m.itemId),
    );
    if (recipe.materials.some((m) => !costs.has(m.itemId))) return null;
    const lines: StandardLine[] = recipe.materials.map((m) => ({
      itemId: m.itemId,
      qty: div(m.qty, outputQty, 8),
      unitCost: costs.get(m.itemId)!,
    }));
    return {
      lines,
      materialCost: round(add('0', ...lines.map((l) => mul(l.qty, l.unitCost))), 6),
      labourCost: div(recipe.labourCost, outputQty, 6),
      overheadCost: div(recipe.overheadCost, outputQty, 6),
    };
  }

  /** Every product made by an active recipe, with its standard and what the recipe says now. */
  async list(tx: TenantTx) {
    const recipes = await tx.mfgRecipe.findMany({
      where: { isActive: true, item: { isStocked: true, isActive: true } },
      select: {
        itemId: true,
        outputQty: true,
        item: { select: { sku: true, nameAr: true, baseUnit: true } },
      },
      orderBy: { item: { sku: 'asc' } },
      take: 500,
    });
    const set = await tx.mfgStandardCost.findMany({
      where: { itemId: { in: recipes.map((r) => r.itemId) } },
      orderBy: [{ itemId: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['itemId'],
    });
    const rows = [];
    for (const r of recipes) {
      const standard = set.find((s) => s.itemId === r.itemId);
      const now = await this.rollUp(tx, r.itemId, r.outputQty.toFixed());
      rows.push({
        itemId: r.itemId,
        ...r.item,
        standard: standard
          ? {
              unitCost: add(
                standard.materialCost.toFixed(),
                standard.labourCost.toFixed(),
                standard.overheadCost.toFixed(),
              ),
              setAt: standard.createdAt.toISOString(),
            }
          : null,
        current: now ? add(now.materialCost, now.labourCost, now.overheadCost) : null,
      });
    }
    return rows;
  }

  /** Freeze the recipe at today's prices as the product's standard from now on. */
  async set(tx: TenantTx, ctx: Ctx, itemId: string) {
    const recipe = await tx.mfgRecipe.findFirst({
      where: { itemId, isActive: true, item: { isStocked: true, isActive: true } },
      select: { outputQty: true },
    });
    if (!recipe) throw new NotFoundException({ code: 'RECIPE_NOT_FOUND' });
    const now = await this.rollUp(tx, itemId, recipe.outputQty.toFixed());
    if (!now) throw new ConflictException({ code: 'STANDARD_COST_MISSING' });
    const row = await tx.mfgStandardCost.create({
      data: {
        ...now,
        lines: now.lines as object[],
        itemId,
        tenantId: ctx.tenantId,
        setBy: ctx.userId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'standard_cost.set', 'mfg_standard_cost', row.id, { itemId });
    return { id: row.id };
  }
}
