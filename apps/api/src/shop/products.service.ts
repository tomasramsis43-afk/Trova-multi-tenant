import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { audit, lockFor, type Ctx } from '../website/common.js';
import { ImageService } from '../website/image.service.js';
import { availability } from './availability.js';
import { currencyOf, shopPrices, withTax } from './cart.js';
import { effectivePrice } from '../sales/list-prices.js';

export interface ProductFilter {
  q?: string | undefined;
  categoryId?: string | undefined;
  published?: 'true' | 'false' | undefined;
  limit: number;
  offset: number;
}

export interface ProductPatch {
  title?: string | null | undefined;
  description?: string | null | undefined;
  categoryId?: string | null | undefined;
  isPublished?: boolean | undefined;
  isFeatured?: boolean | undefined;
  madeToOrder?: boolean | undefined;
  position?: number | undefined;
  imageIds?: string[] | undefined;
  parentId?: string | null | undefined;
  variantLabel?: string | null | undefined;
}

const SELECT = {
  id: true,
  itemId: true,
  title: true,
  description: true,
  categoryId: true,
  isPublished: true,
  isFeatured: true,
  madeToOrder: true,
  position: true,
  parentId: true,
  variantLabel: true,
  item: {
    select: {
      sku: true,
      nameAr: true,
      isActive: true,
      isStocked: true,
      salePrice: true,
      salePriceGross: true,
      saleTaxCode: { select: { rate: true, isActive: true } },
    },
  },
  images: { select: { imageId: true }, orderBy: { position: 'asc' } },
} as const;

function problemOf(item: {
  isActive: boolean;
  salePrice: { isZero(): boolean } | null;
  saleTaxCode: { isActive: boolean } | null;
}): 'ITEM_INACTIVE' | 'NO_PRICE' | 'NO_TAX_CODE' | null {
  if (!item.isActive) return 'ITEM_INACTIVE';
  if (!item.salePrice || item.salePrice.isZero()) return 'NO_PRICE';
  return item.saleTaxCode?.isActive ? null : 'NO_TAX_CODE';
}

@Injectable()
export class ProductsService {
  constructor(private readonly images: ImageService) {}

  async list(tx: TenantTx, tenantId: string, f: ProductFilter) {
    const match = f.q ? ({ contains: f.q, mode: 'insensitive' } as const) : null;
    const where: Prisma.ShopProductWhereInput = {
      ...(f.categoryId ? { categoryId: f.categoryId } : {}),
      ...(f.published ? { isPublished: f.published === 'true' } : {}),
      ...(match
        ? { OR: [{ title: match }, { item: { OR: [{ nameAr: match }, { sku: match }] } }] }
        : {}),
    };
    const total = await tx.shopProduct.count({ where });
    const rows = await tx.shopProduct.findMany({
      where,
      select: SELECT,
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      skip: f.offset,
      take: f.limit,
    });
    const currency = await currencyOf(tx, tenantId);
    const settings = await tx.shopSettings.findUnique({ where: { tenantId } });
    const stock = settings
      ? await availability(
          tx,
          settings.warehouseId,
          rows.filter((r) => r.item.isStocked && !r.madeToOrder).map((r) => r.itemId),
        )
      : new Map<string, string>();
    const prices = await shopPrices(tx, settings?.priceListId ?? null);
    return {
      total,
      rows: rows.map(({ item, images, ...p }) => {
        const problem = problemOf(item);
        const sellable = problem === null || problem === 'ITEM_INACTIVE';
        return {
          ...p,
          sku: item.sku,
          itemName: item.nameAr,
          imageIds: images.map((i) => i.imageId),
          salePrice: item.salePrice?.toFixed() ?? null,
          salePriceGross: item.salePriceGross?.toFixed() ?? null,
          priceWithTax:
            sellable && item.salePrice && item.saleTaxCode
              ? withTax(
                  effectivePrice(prices.get(p.itemId), item)!,
                  item.saleTaxCode.rate.toFixed(),
                  currency,
                )
              : null,
          isStocked: item.isStocked,
          available: stock.get(p.itemId) ?? null,
          problem,
        };
      }),
    };
  }

  /** Items that could be added: active, not in the shop yet, and not the delivery fee. */
  async candidates(tx: TenantTx, tenantId: string, q: string | undefined) {
    const settings = await tx.shopSettings.findUnique({ where: { tenantId } });
    const match = q ? ({ contains: q, mode: 'insensitive' } as const) : null;
    const items = await tx.item.findMany({
      where: {
        isActive: true,
        shopProducts: { none: {} },
        ...(settings?.deliveryItemId ? { id: { not: settings.deliveryItemId } } : {}),
        ...(match
          ? {
              OR: [
                { sku: match },
                { nameAr: match },
                { nameEn: match },
                { barcode: q },
                { extraBarcodes: { some: { code: q } } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        sku: true,
        nameAr: true,
        salePrice: true,
        salePriceGross: true,
        isStocked: true,
      },
      orderBy: { sku: 'asc' },
      take: 30,
    });
    return items.map((i) => ({
      ...i,
      salePrice: i.salePrice?.toFixed() ?? null,
      salePriceGross: i.salePriceGross?.toFixed() ?? null,
    }));
  }

  async add(tx: TenantTx, ctx: Ctx, itemIds: string[]) {
    const ids = [...new Set(itemIds.map((i) => i.toLowerCase()))];
    await lockFor(tx, 'shop_products', ctx.tenantId);
    const settings = await tx.shopSettings.findUnique({ where: { tenantId: ctx.tenantId } });
    const found = await tx.item.count({ where: { id: { in: ids }, isActive: true } });
    if (found !== ids.length || ids.includes(settings?.deliveryItemId ?? '')) {
      throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    }
    const there = new Set(
      (
        await tx.shopProduct.findMany({
          where: { itemId: { in: ids } },
          select: { itemId: true },
        })
      ).map((p) => p.itemId),
    );
    const fresh = ids.filter((id) => !there.has(id));
    const last = await tx.shopProduct.aggregate({ _max: { position: true } });
    const from = (last._max.position ?? 0) + 1;
    await tx.shopProduct.createMany({
      data: fresh.map((itemId, i) => ({ tenantId: ctx.tenantId, itemId, position: from + i })),
    });
    if (fresh.length) {
      await audit(tx, ctx, 'shop.product.add', 'tenant', ctx.tenantId, { itemIds: fresh });
    }
    return { added: fresh.length };
  }

  async update(tx: TenantTx, ctx: Ctx, id: string, patch: ProductPatch) {
    const product = await this.expect(tx, id);
    const { imageIds, ...data } = patch;
    if (data.categoryId) {
      if (!(await tx.shopCategory.count({ where: { id: data.categoryId } }))) {
        throw new BadRequestException({ code: 'CATEGORY_NOT_FOUND' });
      }
    }
    if (data.parentId) await this.checkParent(tx, ctx.tenantId, id, data.parentId);
    if (data.isPublished && !product.isPublished) {
      const problem = problemOf(product.item);
      if (problem) throw new ConflictException({ code: 'PRODUCT_NOT_READY', problem });
    }
    await tx.shopProduct.update({ where: { id }, data, select: { id: true } });
    if (imageIds) {
      await this.images.expectAll(tx, imageIds);
      await tx.shopProductImage.deleteMany({ where: { productId: id } });
      await tx.shopProductImage.createMany({
        data: imageIds.map((imageId, position) => ({
          tenantId: ctx.tenantId,
          productId: id,
          imageId,
          position,
        })),
      });
    }
    await audit(tx, ctx, 'shop.product.update', 'shop_product', id, {
      fields: Object.keys(patch),
    });
    return { id };
  }

  /** One level only: a product with variants is never a variant itself. */
  private async checkParent(tx: TenantTx, tenantId: string, id: string, parentId: string) {
    await lockFor(tx, 'shop_products', tenantId);
    const parent = await tx.shopProduct.findUnique({
      where: { id: parentId },
      select: { parentId: true },
    });
    const children = await tx.shopProduct.count({ where: { parentId: id } });
    if (parentId === id || !parent || parent.parentId || children) {
      throw new BadRequestException({ code: 'VARIANT_PARENT_INVALID' });
    }
  }

  async remove(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.expect(tx, id);
    await tx.shopProduct.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'shop.product.delete', 'shop_product', id);
  }

  // ---------- categories ----------

  async categories(tx: TenantTx) {
    const rows = await tx.shopCategory.findMany({
      select: { id: true, name: true, position: true, _count: { select: { products: true } } },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
    return rows.map(({ _count, ...c }) => ({ ...c, products: _count.products }));
  }

  async addCategory(
    tx: TenantTx,
    ctx: Ctx,
    input: { name: string; position?: number | undefined },
  ) {
    const last = await tx.shopCategory.aggregate({ _max: { position: true } });
    const category = await tx.shopCategory.create({
      data: {
        tenantId: ctx.tenantId,
        name: input.name,
        position: input.position ?? (last._max.position ?? 0) + 1,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'shop.category.create', 'shop_category', category.id);
    return category;
  }

  async updateCategory(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    patch: { name?: string | undefined; position?: number | undefined },
  ) {
    await this.expectCategory(tx, id);
    await tx.shopCategory.update({ where: { id }, data: patch, select: { id: true } });
    await audit(tx, ctx, 'shop.category.update', 'shop_category', id);
    return { id };
  }

  async removeCategory(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.expectCategory(tx, id);
    if (await tx.shopProduct.count({ where: { categoryId: id } })) {
      throw new ConflictException({ code: 'CATEGORY_IN_USE' });
    }
    await tx.shopCategory.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'shop.category.delete', 'shop_category', id);
  }

  private async expectCategory(tx: TenantTx, id: string): Promise<void> {
    if (!(await tx.shopCategory.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
    }
  }

  private async expect(tx: TenantTx, id: string) {
    const product = await tx.shopProduct.findUnique({ where: { id }, select: SELECT });
    if (!product) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND' });
    return product;
  }
}
