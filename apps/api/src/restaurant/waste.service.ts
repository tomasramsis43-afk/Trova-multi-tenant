import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, isZero, round } from '@trova/money';
import { findOrCreate, templateAccount, usable } from '../accounting/template-accounts.js';
import { fmt } from '../accounting/dates.js';
import { StockAdjustmentService } from '../inventory/stock-adjustment.service.js';
import { baseNeed } from '../manufacturing/recipe-consumption.js';
import { today } from '../projects/projects.service.js';
import { audit, isDuplicate, type Ctx } from './common.js';

export const WASTE_REASONS = [
  'expired',
  'spoiled',
  'preparation',
  'returned',
  'breakage',
  'other',
] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

export const WASTE_ACCOUNT = { code: '5114', type: 'expense' } as const;

export interface WasteInput {
  id: string;
  warehouseId: string;
  date: Date;
  reason: WasteReason;
  note?: string;
  /** Stocked items in their base unit; dishes (with a recipe) in plates. */
  lines: { itemId: string; qty: string; lotCode?: string }[];
}

/**
 * What the kitchen throws away leaves stock at its cost and is charged to the waste account.
 * A dish is written off as the ingredients its recipe asks for, waste factor included.
 */
@Injectable()
export class WasteService {
  constructor(private readonly adjustments: StockAdjustmentService) {}

  async record(tx: TenantTx, ctx: Ctx, input: WasteInput) {
    if (fmt(input.date) > (await today(tx, ctx.tenantId))) {
      throw new BadRequestException({ code: 'WASTE_DATE_AHEAD' });
    }
    const keys = new Set(input.lines.map((l) => `${l.itemId}\t${l.lotCode ?? ''}`));
    if (keys.size !== input.lines.length) throw new BadRequestException({ code: 'DUPLICATE_ITEM' });
    const ids = [...new Set(input.lines.map((l) => l.itemId))];
    const items = new Map(
      (
        await tx.item.findMany({
          where: { id: { in: ids }, isActive: true },
          select: { id: true, nameAr: true, isStocked: true },
        })
      ).map((i) => [i.id, i]),
    );
    if (items.size !== ids.length) throw new BadRequestException({ code: 'WASTE_ITEM_INVALID' });
    const recipes = await this.recipes(
      tx,
      ids.filter((id) => !items.get(id)!.isStocked),
    );
    const needs = new Map<string, { itemId: string; lotCode?: string; qty: string }>();
    const need = (itemId: string, qty: string, lotCode?: string) => {
      const key = `${itemId}\t${lotCode ?? ''}`;
      needs.set(key, { itemId, lotCode, qty: add(needs.get(key)?.qty ?? '0', qty) });
    };
    const dishes: { itemId: string; name: string; qty: string }[] = [];
    for (const line of input.lines) {
      const item = items.get(line.itemId)!;
      if (item.isStocked) {
        need(item.id, line.qty, line.lotCode);
        continue;
      }
      const recipe = recipes.get(item.id);
      if (!recipe?.lines.length) throw new BadRequestException({ code: 'WASTE_NO_RECIPE' });
      dishes.push({ itemId: item.id, name: item.nameAr, qty: line.qty });
      for (const l of recipe.lines) {
        need(
          l.itemId,
          baseNeed(
            { qty: l.qty.toFixed(), factor: l.factor.toFixed(), wastePct: l.wastePct.toFixed() },
            line.qty,
            recipe.outputQty.toFixed(),
          ),
        );
      }
    }
    const out = [...needs.values()]
      .map((l) => ({ ...l, qty: round(l.qty, 4) }))
      .filter((l) => !isZero(l.qty))
      .sort((a, b) => a.itemId.localeCompare(b.itemId));
    if (!out.length) throw new BadRequestException({ code: 'QTY_INVALID' });

    const offsetAccountId = await this.account(tx, ctx.tenantId);
    const draft = await this.adjustments.createDraft(tx, ctx, {
      kind: 'adjustment',
      warehouseId: input.warehouseId,
      date: input.date,
      offsetAccountId,
      memo: input.note ?? 'هالك وتالف المطبخ',
      lines: out.map((l) => ({
        itemId: l.itemId,
        qty: `-${l.qty}`,
        ...(l.lotCode ? { lotCode: l.lotCode } : {}),
      })),
    });
    const { branchId } = await tx.stockAdjustment.findUniqueOrThrow({
      where: { id: draft.id },
      select: { branchId: true },
    });
    try {
      await tx.restaurantWaste.create({
        data: {
          id: input.id,
          tenantId: ctx.tenantId,
          branchId,
          adjustmentId: draft.id,
          reason: input.reason,
          note: input.note ?? null,
          dishes,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
    } catch (err) {
      if (isDuplicate(err)) throw new ConflictException({ code: 'WASTE_ALREADY_RECORDED' });
      throw err;
    }
    const posted = await this.adjustments.postOrSubmit(tx, ctx, draft.id);
    await audit(tx, ctx, 'waste.record', 'restaurant_waste', input.id, {
      reason: input.reason,
      adjustmentId: draft.id,
      status: posted.status,
    });
    return { id: input.id, ...posted };
  }

  /**
   * Where the company's waste goes: the account of its last write-off, or one of the template's
   * name (its code may be taken by something else), or a new one.
   */
  private async account(tx: TenantTx, tenantId: string): Promise<string> {
    const last = await tx.restaurantWaste.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { adjustmentId: true },
    });
    const used =
      last &&
      (await tx.stockAdjustment.findUnique({
        where: { id: last.adjustmentId },
        select: { offsetAccountId: true },
      }));
    const { nameAr, nameEn } = await templateAccount(tx, WASTE_ACCOUNT.code, WASTE_ACCOUNT.type);
    const found = await tx.account.findFirst({
      where: {
        ...usable(WASTE_ACCOUNT.type),
        OR: [...(used ? [{ id: used.offsetAccountId }] : []), { nameAr }, { nameEn }],
      },
      orderBy: { code: 'asc' },
      select: { id: true },
    });
    return found?.id ?? findOrCreate(tx, tenantId, WASTE_ACCOUNT.code, WASTE_ACCOUNT.type);
  }

  /** Dishes are only known while the recipes app is on. */
  async recipes(tx: TenantTx, itemIds: string[]) {
    if (
      !itemIds.length ||
      !(await tx.tenantModule.count({ where: { moduleKey: 'manufacturing' } }))
    )
      return new Map();
    const rows = await tx.mfgRecipe.findMany({
      where: { itemId: { in: itemIds }, isActive: true },
      include: { lines: true },
    });
    return new Map(rows.map((r) => [r.itemId, r]));
  }
}
