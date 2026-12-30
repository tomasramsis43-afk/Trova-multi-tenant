import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { audit, expectBranch, type Ctx } from './common.js';
import { isSellable, PRICED_ITEM, priceOf } from './pricing.js';

export interface GroupInput {
  name: string;
  minChoices: number;
  maxChoices: number;
  options: { id?: string; name: string; itemId?: string | null }[];
}

export interface MenuItemInput {
  sectionId?: string;
  stationId?: string | null;
  groupIds?: string[];
}

/** The menu: items the company already sells, sorted into sections, with their options. */
@Injectable()
export class MenuService {
  async groups(tx: TenantTx, soldOut: Set<string> = new Set()) {
    const groups = await tx.restaurantOptionGroup.findMany({
      include: {
        options: { include: { item: { select: PRICED_ITEM } }, orderBy: { position: 'asc' } },
      },
      orderBy: { name: 'asc' },
    });
    return groups.map((g) => ({
      id: g.id,
      name: g.name,
      minChoices: g.minChoices,
      maxChoices: g.maxChoices,
      options: g.options.map((o) => ({
        id: o.id,
        name: o.name,
        itemId: o.itemId,
        itemName: o.item?.nameAr ?? null,
        ...priceOf(o.item ?? undefined),
        soldOut: o.itemId !== null && soldOut.has(o.itemId),
      })),
    }));
  }

  async menu(tx: TenantTx, branchId: string) {
    await expectBranch(tx, branchId);
    const soldOut = new Set(
      (await tx.restaurantSoldOut.findMany({ where: { branchId } })).map((s) => s.itemId),
    );
    const sections = await tx.restaurantMenuSection.findMany({
      include: {
        items: {
          include: {
            item: { select: PRICED_ITEM },
            groups: { select: { groupId: true }, orderBy: { position: 'asc' } },
          },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
    return {
      sections: sections.map((s) => ({
        course: s.course,
        id: s.id,
        name: s.name,
        items: s.items.map((m) => ({
          id: m.id,
          itemId: m.itemId,
          sku: m.item.sku,
          name: m.item.nameAr,
          ...priceOf(m.item),
          stationId: m.stationId,
          soldOut: soldOut.has(m.itemId),
          sellable: isSellable(m.item),
          groupIds: m.groups.map((g) => g.groupId),
        })),
      })),
      groups: await this.groups(tx, soldOut),
    };
  }

  async candidates(tx: TenantTx, q: string | undefined, forOption: boolean) {
    const contains = { contains: q, mode: 'insensitive' as const };
    const items = await tx.item.findMany({
      where: {
        isActive: true,
        tracking: 'none',
        salePrice: { not: null },
        saleTaxCode: { is: { isActive: true } },
        ...(forOption ? {} : { restaurantMenuItems: { none: {} } }),
        ...(q
          ? {
              OR: [
                { sku: contains },
                { barcode: contains },
                { extraBarcodes: { some: { code: contains } } },
                { nameAr: contains },
                { nameEn: contains },
              ],
            }
          : {}),
      },
      select: { id: true, sku: true, nameAr: true, salePrice: true, salePriceGross: true },
      orderBy: { sku: 'asc' },
      take: 50,
    });
    return items.map((i) => ({
      id: i.id,
      sku: i.sku,
      name: i.nameAr,
      unitPrice: i.salePrice!.toFixed(),
      priceWithTax: i.salePriceGross?.toFixed() ?? null,
    }));
  }

  /** Only what a till can sell without asking for a batch or serial goes on the menu. */
  private async expectSellable(tx: TenantTx, itemId: string): Promise<void> {
    const item = await tx.item.findUnique({ where: { id: itemId }, select: PRICED_ITEM });
    if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
    if (item.tracking !== 'none') throw new BadRequestException({ code: 'ITEM_TRACKED' });
    if (!isSellable(item)) throw new BadRequestException({ code: 'ITEM_NOT_SELLABLE' });
  }

  // ---------- option groups ----------

  private async group(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM restaurant_option_groups WHERE id = ${id}::uuid FOR UPDATE`;
    const group = await tx.restaurantOptionGroup.findUnique({
      where: { id },
      include: { options: { select: { id: true, itemId: true } } },
    });
    if (!group) throw new NotFoundException({ code: 'GROUP_NOT_FOUND' });
    return group;
  }

  /** Creates the group, or replaces it and its options; an option that keeps its id stays. */
  async saveGroup(tx: TenantTx, ctx: Ctx, id: string | null, input: GroupInput) {
    const { options, ...fields } = input;
    const had = id ? (await this.group(tx, id)).options : [];
    const known = new Map(had.map((o) => [o.id, o.itemId]));
    const kept = options.flatMap((o) => o.id ?? []);
    if (new Set(kept).size !== kept.length || kept.some((k) => !known.has(k))) {
      throw new BadRequestException({ code: 'OPTION_NOT_FOUND' });
    }
    for (const o of options) {
      // An item kept as it was may have lost its price since: that must not block the edit.
      if (o.itemId && o.itemId !== known.get(o.id ?? '')) await this.expectSellable(tx, o.itemId);
    }
    const groupId = id
      ? (await tx.restaurantOptionGroup.update({ where: { id }, data: fields })).id
      : (await tx.restaurantOptionGroup.create({ data: { ...fields, tenantId: ctx.tenantId } })).id;
    await tx.restaurantOption.deleteMany({ where: { groupId, id: { notIn: kept } } });
    for (const [position, o] of options.entries()) {
      const data = { name: o.name, itemId: o.itemId ?? null, position };
      if (o.id) await tx.restaurantOption.update({ where: { id: o.id }, data });
      else {
        await tx.restaurantOption.create({ data: { ...data, groupId, tenantId: ctx.tenantId } });
      }
    }
    const action = id ? 'option_group.update' : 'option_group.create';
    await audit(tx, ctx, action, 'restaurant_option_group', groupId, input);
    return { id: groupId };
  }

  async removeGroup(tx: TenantTx, ctx: Ctx, id: string) {
    const group = await this.group(tx, id);
    await tx.restaurantOptionGroup.delete({ where: { id } });
    await audit(tx, ctx, 'option_group.delete', 'restaurant_option_group', id, {
      name: group.name,
    });
  }

  // ---------- menu items ----------

  private async checkPlace(tx: TenantTx, input: MenuItemInput): Promise<void> {
    const { sectionId, stationId, groupIds } = input;
    if (sectionId && !(await tx.restaurantMenuSection.findUnique({ where: { id: sectionId } }))) {
      throw new NotFoundException({ code: 'SECTION_NOT_FOUND' });
    }
    if (stationId && !(await tx.restaurantStation.findUnique({ where: { id: stationId } }))) {
      throw new NotFoundException({ code: 'STATION_NOT_FOUND' });
    }
    if (groupIds) {
      const found = await tx.restaurantOptionGroup.count({ where: { id: { in: groupIds } } });
      if (found !== groupIds.length) throw new NotFoundException({ code: 'GROUP_NOT_FOUND' });
    }
  }

  private async setGroups(tx: TenantTx, ctx: Ctx, menuItemId: string, groupIds: string[]) {
    await tx.restaurantMenuItemGroup.deleteMany({ where: { menuItemId } });
    await tx.restaurantMenuItemGroup.createMany({
      data: groupIds.map((groupId, position) => ({
        tenantId: ctx.tenantId,
        menuItemId,
        groupId,
        position,
      })),
    });
  }

  private async nextInSection(tx: TenantTx, sectionId: string): Promise<number> {
    const stats = await tx.restaurantMenuItem.aggregate({
      where: { sectionId },
      _max: { position: true },
    });
    return (stats._max.position ?? -1) + 1;
  }

  async addItem(
    tx: TenantTx,
    ctx: Ctx,
    input: MenuItemInput & { itemId: string; sectionId: string },
  ) {
    const { itemId, sectionId, stationId = null, groupIds = [] } = input;
    await this.expectSellable(tx, itemId);
    await this.checkPlace(tx, input);
    if (await tx.restaurantMenuItem.findFirst({ where: { itemId }, select: { id: true } })) {
      throw new ConflictException({ code: 'ITEM_ON_MENU' });
    }
    const row = await tx.restaurantMenuItem.create({
      data: {
        tenantId: ctx.tenantId,
        itemId,
        sectionId,
        stationId,
        position: await this.nextInSection(tx, sectionId),
      },
      select: { id: true },
    });
    await this.setGroups(tx, ctx, row.id, groupIds);
    await audit(tx, ctx, 'menu_item.create', 'restaurant_menu_item', row.id, input);
    return row;
  }

  async setCourse(tx: TenantTx, ctx: Ctx, sectionId: string, course: number | null) {
    const { count } = await tx.restaurantMenuSection.updateMany({
      where: { id: sectionId },
      data: { course },
    });
    if (!count) throw new NotFoundException({ code: 'SECTION_NOT_FOUND' });
    await audit(tx, ctx, 'section.course', 'restaurant_menu_section', sectionId, { course });
  }

  private async menuItem(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM restaurant_menu_items WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.restaurantMenuItem.findUnique({ where: { id } });
    if (!row) throw new NotFoundException({ code: 'MENU_ITEM_NOT_FOUND' });
    return row;
  }

  async updateItem(tx: TenantTx, ctx: Ctx, id: string, patch: MenuItemInput) {
    const row = await this.menuItem(tx, id);
    await this.checkPlace(tx, patch);
    const { sectionId, stationId, groupIds } = patch;
    const position =
      sectionId && sectionId !== row.sectionId
        ? await this.nextInSection(tx, sectionId)
        : undefined;
    await tx.restaurantMenuItem.update({
      where: { id },
      data: { sectionId, stationId, position },
      select: { id: true },
    });
    if (groupIds) await this.setGroups(tx, ctx, id, groupIds);
    await audit(tx, ctx, 'menu_item.update', 'restaurant_menu_item', id, patch);
  }

  async removeItem(tx: TenantTx, ctx: Ctx, id: string) {
    const row = await this.menuItem(tx, id);
    await tx.restaurantMenuItem.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'menu_item.delete', 'restaurant_menu_item', id, { itemId: row.itemId });
  }

  async setSoldOut(
    tx: TenantTx,
    ctx: Ctx,
    input: { branchId: string; itemId: string; soldOut: boolean },
  ) {
    const { branchId, itemId, soldOut } = input;
    await expectBranch(tx, branchId);
    if (!(await tx.item.findUnique({ where: { id: itemId }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
    }
    const row = { tenantId: ctx.tenantId, branchId, itemId };
    if (soldOut) await tx.restaurantSoldOut.createMany({ data: row, skipDuplicates: true });
    else await tx.restaurantSoldOut.deleteMany({ where: row });
  }
}
