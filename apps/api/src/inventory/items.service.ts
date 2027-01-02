import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import { PrismaService } from '../database/prisma.service.js';
import { changedItemPrice, newItemPrice, repriceLists } from './item-price.js';
import { assertRecipesAllow } from '../manufacturing/recipe-consumption.js';
import type {
  NewItemBody,
  ItemPatch,
  CategoryBody,
  CategoryPatch,
  BarcodesBody,
  UnitsBody,
  ItemsQuery,
} from './inventory.schemas.js';

type Actor = { tenantId: string; userId: string };

/** Held to the end of the transaction by whoever gives an item a barcode. */
export async function lockBarcodes(tx: TenantTx, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`barcode:${tenantId}`}, 0))`;
}

/** Items, categories, units and barcodes. */
@Injectable()
export class ItemsService {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(actor: Actor, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext(actor, fn);
  }

  private async assertTaxCode(tx: TenantTx, id: string | null | undefined) {
    if (id && !(await tx.taxCode.findFirst({ where: { id, isActive: true } }))) {
      throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    }
  }

  async items(actor: Actor, q: z.infer<typeof ItemsQuery>) {
    return this.inTenant(actor, async (tx) => {
      const rows = await tx.item.findMany({
        where: q.q
          ? {
              OR: [
                { sku: { contains: q.q, mode: 'insensitive' } },
                { barcode: q.q },
                { extraBarcodes: { some: { code: q.q } } },
                { nameAr: { contains: q.q, mode: 'insensitive' } },
                { nameEn: { contains: q.q, mode: 'insensitive' } },
              ],
            }
          : undefined,
        select: {
          id: true,
          sku: true,
          barcode: true,
          extraBarcodes: { select: { code: true }, orderBy: { code: 'asc' } },
          nameAr: true,
          nameEn: true,
          baseUnit: true,
          isStocked: true,
          tracking: true,
          reorderLevel: true,
          salePrice: true,
          salePriceGross: true,
          saleTaxCodeId: true,
          categoryId: true,
          styleId: true,
          size: true,
          color: true,
          isActive: true,
          units: { select: { unit: true, factor: true }, orderBy: { factor: 'asc' } },
        },
        orderBy: { sku: 'asc' },
        take: q.limit,
        skip: q.offset,
      });
      return rows.map(({ extraBarcodes, ...r }) => ({
        ...r,
        ...(extraBarcodes.length ? { barcodes: extraBarcodes.map((b) => b.code) } : {}),
        units: r.units.map((u) => ({ unit: u.unit, factor: u.factor.toFixed() })),
      }));
    });
  }

  async createItem(actor: Actor, { requestId, ...body }: z.infer<typeof NewItemBody>) {
    const tenantId = actor.tenantId;
    return this.inTenant(actor, async (tx) => {
      if (requestId) {
        // Two sends of the same request queue here, so the second one finds the first.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`item_request:${tenantId}:${requestId}`}, 0))`;
        const earlier = await tx.item.findUnique({
          where: { id: requestId },
          select: { id: true, sku: true, nameAr: true },
        });
        if (earlier) {
          // The code may differ: whoever retries takes the next free one.
          if (earlier.nameAr !== body.nameAr) {
            throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
          }
          return { id: earlier.id, sku: earlier.sku, replayed: true };
        }
      }
      if (await tx.item.findFirst({ where: { sku: body.sku }, select: { id: true } })) {
        throw new ConflictException({ code: 'SKU_TAKEN' });
      }
      if (body.barcode) await this.barcodesFree(tx, tenantId, [body.barcode]);
      await this.assertTaxCode(tx, body.saleTaxCodeId);
      await this.assertCategory(tx, body.categoryId);
      const item = await tx.item.create({
        data: { id: requestId, tenantId, ...(await newItemPrice(tx, body)) },
        select: { id: true, sku: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: actor.userId,
        action: 'inventory.item.create',
        entity: 'item',
        entityId: item.id,
        after: { sku: item.sku },
      });
      return item;
    });
  }

  async updateItem(actor: Actor, id: string, body: z.infer<typeof ItemPatch>) {
    return this.inTenant(actor, async (tx) => {
      // Saving a recipe locks its items too, so neither can slip past the other's check.
      await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const current = await tx.item.findUnique({ where: { id }, select: { tracking: true } });
      if (!current) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      await assertRecipesAllow(tx, id, {
        deactivating: body.isActive === false,
        tracked:
          (body.tracking ?? current.tracking) !== current.tracking && body.tracking !== 'none',
      });
      await this.assertTaxCode(tx, body.saleTaxCodeId);
      await this.assertCategory(tx, body.categoryId);
      if (body.tracking !== undefined) {
        const item = await tx.item.findUniqueOrThrow({
          where: { id },
          select: { tracking: true, moves: { select: { id: true }, take: 1 } },
        });
        if (item.tracking !== body.tracking && item.moves.length > 0) {
          throw new ConflictException({ code: 'TRACKING_LOCKED' });
        }
      }
      if (body.barcode) {
        await this.barcodesFree(tx, actor.tenantId, [body.barcode], id);
        // Made the main one: it is no longer also a further one.
        await tx.itemBarcode.deleteMany({ where: { itemId: id, code: body.barcode } });
      }
      if (body.isActive === false) {
        const held = await tx.stockBalance.count({ where: { itemId: id, qty: { not: 0 } } });
        if (held > 0) throw new ConflictException({ code: 'ITEM_HAS_STOCK' });
      }
      if (body.saleTaxCodeId !== undefined) await repriceLists(tx, id, body.saleTaxCodeId);
      return tx.item.update({
        where: { id },
        data: { ...body, ...(await changedItemPrice(tx, id, body)) },
        select: { id: true, sku: true, isActive: true },
      });
    });
  }

  categories(actor: Actor) {
    return this.inTenant(actor, (tx) =>
      tx.itemCategory.findMany({
        select: { id: true, nameAr: true, nameEn: true, isActive: true },
        orderBy: { nameAr: 'asc' },
      }),
    );
  }

  async createCategory(actor: Actor, body: z.infer<typeof CategoryBody>) {
    return this.inTenant(actor, async (tx) => {
      await this.categoryNameFree(tx, body.nameAr);
      return tx.itemCategory.create({
        data: { tenantId: actor.tenantId, ...body },
        select: { id: true },
      });
    });
  }

  async updateCategory(actor: Actor, id: string, body: z.infer<typeof CategoryPatch>) {
    return this.inTenant(actor, async (tx) => {
      if (!(await tx.itemCategory.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
      }
      if (body.nameAr) await this.categoryNameFree(tx, body.nameAr, id);
      await tx.itemCategory.update({ where: { id }, data: body, select: { id: true } });
      return { id };
    });
  }

  private async categoryNameFree(tx: TenantTx, nameAr: string, except?: string) {
    const taken = await tx.itemCategory.findFirst({
      where: { nameAr, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'CATEGORY_NAME_TAKEN' });
  }

  private async assertCategory(tx: TenantTx, id: string | null | undefined) {
    if (id && !(await tx.itemCategory.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
    }
  }

  async units(actor: Actor, id: string) {
    return this.inTenant(actor, async (tx) => {
      if (!(await tx.item.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      }
      const rows = await tx.itemUnit.findMany({
        where: { itemId: id },
        select: { unit: true, factor: true },
        orderBy: { factor: 'asc' },
      });
      return rows.map((r) => ({ unit: r.unit, factor: r.factor.toFixed() }));
    });
  }

  /** Replaces the whole list. Posted documents already hold base quantities, so nothing moves. */
  async setUnits(actor: Actor, id: string, body: z.infer<typeof UnitsBody>) {
    const tenantId = actor.tenantId;
    return this.inTenant(actor, async (tx) => {
      const item = await tx.item.findUnique({ where: { id }, select: { baseUnit: true } });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      const names = body.units.map((u) => u.unit);
      if (new Set(names).size !== names.length || names.includes(item.baseUnit)) {
        throw new ConflictException({ code: 'DUPLICATE_UNIT' });
      }
      await tx.itemUnit.deleteMany({ where: { itemId: id } });
      await tx.itemUnit.createMany({
        data: body.units.map((u) => ({ tenantId, itemId: id, ...u })),
      });
      await writeAudit(tx, {
        tenantId,
        actorId: actor.userId,
        action: 'inventory.item.units',
        entity: 'item',
        entityId: id,
        after: { units: body.units },
      });
      return body.units;
    });
  }

  async barcodes(actor: Actor, id: string) {
    return this.inTenant(actor, async (tx) => {
      if (!(await tx.item.findUnique({ where: { id }, select: { id: true } }))) {
        throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      }
      const rows = await tx.itemBarcode.findMany({
        where: { itemId: id },
        select: { code: true },
        orderBy: { code: 'asc' },
      });
      return rows.map((r) => r.code);
    });
  }

  /** Replaces the further barcodes; the main one is edited with the item. */
  async setBarcodes(actor: Actor, id: string, { barcodes }: z.infer<typeof BarcodesBody>) {
    const tenantId = actor.tenantId;
    return this.inTenant(actor, async (tx) => {
      // The item first, as when the item itself is edited.
      await tx.$executeRaw`SELECT 1 FROM items WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
      const item = await tx.item.findUnique({ where: { id }, select: { barcode: true } });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      if (new Set(barcodes).size !== barcodes.length || barcodes.includes(item.barcode ?? '')) {
        throw new ConflictException({ code: 'DUPLICATE_BARCODE' });
      }
      await this.barcodesFree(tx, tenantId, barcodes, id);
      await tx.itemBarcode.deleteMany({ where: { itemId: id } });
      await tx.itemBarcode.createMany({
        data: barcodes.map((code) => ({ tenantId, itemId: id, code })),
      });
      await writeAudit(tx, {
        tenantId,
        actorId: actor.userId,
        action: 'inventory.item.barcodes',
        entity: 'item',
        entityId: id,
        after: { barcodes },
      });
      return barcodes;
    });
  }

  /**
   * A scanned code names one item: none of these may be another item's, main or further. The
   * two live in different tables, so barcode writes of a company (the import too) queue here.
   */
  private async barcodesFree(tx: TenantTx, tenantId: string, codes: string[], itemId?: string) {
    await lockBarcodes(tx, tenantId);
    const main = await tx.item.findFirst({
      where: { barcode: { in: codes }, ...(itemId ? { id: { not: itemId } } : {}) },
      select: { id: true },
    });
    const further = await tx.itemBarcode.findFirst({
      where: { code: { in: codes }, ...(itemId ? { itemId: { not: itemId } } : {}) },
      select: { itemId: true },
    });
    if (main || further) throw new ConflictException({ code: 'BARCODE_TAKEN' });
  }
}
