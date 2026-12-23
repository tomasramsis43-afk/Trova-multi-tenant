import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, div, isZero, mul, round, sub } from '@trova/money';
import type { StockCtx, StockService } from '../inventory/stock.service.js';

// What sales and inventory need of recipes. Plain functions, so that they import no module
// and no service of this one.

/** Base units of an ingredient for `times / outputQty` batches, waste included. Not rounded. */
export function baseNeed(
  line: { qty: string; factor: string; wastePct: string },
  times = '1',
  outputQty = '1',
): string {
  return div(
    mul(mul(mul(line.qty, line.factor), times), '100'),
    mul(outputQty, sub('100', line.wastePct)),
    10,
  );
}

/**
 * Takes out of stock the ingredients of the unstocked items sold (a dish, a drink, a kit).
 * Returns their cost, to be added to the invoice's cost of sales.
 */
export async function consumeRecipes(
  tx: TenantTx,
  stock: StockService,
  ctx: StockCtx,
  invoice: {
    id: string;
    warehouseId: string;
    date: Date;
    lines: { itemId: string; qty: string }[];
  },
  allowNegative?: boolean,
): Promise<string> {
  if (!invoice.lines.length) return '0';
  if (!(await tx.tenantModule.count({ where: { moduleKey: 'manufacturing' } }))) return '0';
  const recipes = new Map(
    (
      await tx.mfgRecipe.findMany({
        where: { itemId: { in: invoice.lines.map((l) => l.itemId) }, isActive: true },
        include: { lines: true },
      })
    ).map((r) => [r.itemId, r]),
  );
  const needs = new Map<string, string>();
  for (const sold of invoice.lines) {
    const recipe = recipes.get(sold.itemId);
    for (const l of recipe?.lines ?? []) {
      const need = baseNeed(
        { qty: l.qty.toFixed(), factor: l.factor.toFixed(), wastePct: l.wastePct.toFixed() },
        sold.qty,
        recipe!.outputQty.toFixed(),
      );
      needs.set(l.itemId, add(needs.get(l.itemId) ?? '0', need));
    }
  }
  let cost = '0';
  for (const [itemId, need] of [...needs].sort(([a], [b]) => a.localeCompare(b))) {
    const qty = round(need, 4);
    if (isZero(qty)) continue;
    const r = await stock.issue(tx, ctx, {
      kind: 'sale_issue',
      itemId,
      warehouseId: invoice.warehouseId,
      date: invoice.date,
      sourceType: 'sales_invoice',
      sourceId: invoice.id,
      qty,
      allowNegative,
      idempotencyKey: `inv:${invoice.id}:r:${itemId}`,
    });
    cost = add(cost, r.totalCost);
  }
  return cost;
}

/** An item a recipe relies on cannot be switched off or become tracked. Lock its row first. */
export async function assertRecipesAllow(
  tx: TenantTx,
  itemId: string,
  change: { deactivating: boolean; tracked: boolean },
): Promise<void> {
  const used =
    (change.deactivating &&
      (await tx.mfgRecipeLine.count({ where: { itemId, recipe: { isActive: true } } }))) ||
    // The till cannot name a lot, so what a sale consumes is never tracked.
    (change.tracked &&
      (await tx.mfgRecipeLine.count({
        where: { itemId, recipe: { item: { isStocked: false } } },
      })));
  if (used) throw new ConflictException({ code: 'ITEM_IN_RECIPE' });
}
