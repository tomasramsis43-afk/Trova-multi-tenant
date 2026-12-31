import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
import { SessionGuard } from '../auth/session.guard.js';
import { warehouseIds } from '../authz/branch-docs.js';
import { BranchScoped, BranchShared, branchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { bothPrices, changedItemPrice, newItemPrice } from './item-price.js';

/** Sizes and colours one style may have, and items it may make. */
const MAX_VALUES = 30;
const MAX_VARIANTS = 300;

const value = z.string().trim().min(1).max(30);
const values = z
  .array(value)
  .max(MAX_VALUES)
  .default([])
  .refine((v) => new Set(v.map((x) => x.toLowerCase())).size === v.length, 'duplicate');
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const name = z.string().trim().min(1).max(120);

const NewStyle = z.strictObject({
  /** The style takes it, so sending the request again finds it. */
  requestId: z.string().uuid().optional(),
  nameAr: name,
  nameEn: name.nullable().default(null),
  skuPrefix: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z._-]{1,30}$/),
  sizes: values,
  colors: values,
  baseUnit: z.string().trim().min(1).max(20),
  salePrice: price.nullable().default(null),
  salePriceGross: price.nullable().default(null),
  saleTaxCodeId: z.string().uuid().nullable().default(null),
  categoryId: z.string().uuid().nullable().default(null),
});
const MoreVariants = z.strictObject({ sizes: values, colors: values });
const StylePatch = z.strictObject({
  nameAr: name.optional(),
  nameEn: name.optional(),
  salePrice: price.nullable().optional(),
  salePriceGross: price.nullable().optional(),
});

/** `تيشيرت - أحمر - L`: the colour before the size, as a shelf label reads. */
export const variantName = (base: string, color: string | null, size: string | null): string =>
  [base, color, size].filter(Boolean).join(' - ');

const comboKey = (size: string | null, color: string | null) =>
  `${(size ?? '').toLowerCase()} ${(color ?? '').toLowerCase()}`;

/** Every pairing of the sizes and colours; with only one of the two, one item for each. */
export function combos(
  sizes: string[],
  colors: string[],
): { size: string | null; color: string | null }[] {
  const s: (string | null)[] = sizes.length ? sizes : [null];
  const c: (string | null)[] = colors.length ? colors : [null];
  return c.flatMap((color) => s.map((size) => ({ size, color }))).filter((v) => v.size || v.color);
}

/** Models sold in sizes and colours. Each size and colour is an ordinary item. */
@Controller('inventory/item-styles')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class ItemStylesController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  @Get(':id')
  @RequirePermission('inventory.items.view')
  @BranchShared()
  one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.view(tx, id));
  }

  /** What is on hand of each size and colour, in the caller's warehouses. */
  @Get(':id/stock')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  stock(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const own = await warehouseIds(tx, branchScope(req));
      const rows = await tx.stockBalance.findMany({
        where: {
          item: { styleId: id },
          ...(own ? { warehouseId: { in: own } } : {}),
        },
        select: { itemId: true, qty: true },
      });
      const sums: Record<string, string> = {};
      for (const r of rows) sums[r.itemId] = add(sums[r.itemId] ?? '0', r.qty.toString());
      return sums;
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('inventory.items.manage')
  create(@Req() req: AuthzRequest, @Body(new ZodPipe(NewStyle)) body: z.infer<typeof NewStyle>) {
    const tenantId = req.auth!.tenantId!;
    const { requestId, sizes, colors, skuPrefix, nameAr, ...rest } = body;
    const nameEn = body.nameEn ?? nameAr;
    const wanted = combos(sizes, colors);
    if (!wanted.length) throw new BadRequestException({ code: 'STYLE_NO_VARIANTS' });
    if (wanted.length > MAX_VARIANTS) throw new BadRequestException({ code: 'STYLE_TOO_LARGE' });
    return this.inTenant(req, async (tx) => {
      await this.lock(tx, tenantId);
      if (requestId) {
        const earlier = await tx.itemStyle.findUnique({ where: { id: requestId } });
        if (earlier) {
          if (earlier.nameAr !== nameAr) {
            throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
          }
          return { ...(await this.view(tx, earlier.id)), replayed: true };
        }
      }
      await this.nameFree(tx, nameAr);
      await this.assertRefs(tx, rest.saleTaxCodeId, rest.categoryId);
      const style = await tx.itemStyle.create({
        data: { id: requestId, tenantId, nameAr, nameEn, sizes, colors },
        select: { id: true },
      });
      const priced = await newItemPrice(tx, {
        salePrice: rest.salePrice,
        salePriceGross: rest.salePriceGross,
        saleTaxCodeId: rest.saleTaxCodeId,
      });
      await this.make(tx, tenantId, style.id, wanted, skuPrefix, {
        nameAr,
        nameEn,
        baseUnit: rest.baseUnit,
        categoryId: rest.categoryId,
        ...priced,
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.style.create',
        entity: 'item_style',
        entityId: style.id,
        after: { nameAr, items: wanted.length },
      });
      return this.view(tx, style.id);
    });
  }

  /** New sizes or colours; only the pairings the style does not have yet are made. */
  @Post(':id/variants')
  @HttpCode(201)
  @RequirePermission('inventory.items.manage')
  addVariants(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(MoreVariants)) body: z.infer<typeof MoreVariants>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await this.lock(tx, tenantId);
      const style = await this.find(tx, id);
      const merged = (have: string[], more: string[]) => {
        const known = new Map(have.map((v) => [v.toLowerCase(), v]));
        for (const v of more) if (!known.has(v.toLowerCase())) known.set(v.toLowerCase(), v);
        return [...known.values()];
      };
      const sizes = merged(style.sizes, body.sizes);
      const colors = merged(style.colors, body.colors);
      // A style of one kind only cannot gain the other: what exists would have none of it.
      if (
        (style.sizes.length === 0 && body.sizes.length > 0) ||
        (style.colors.length === 0 && body.colors.length > 0)
      ) {
        throw new ConflictException({ code: 'STYLE_AXIS_FIXED' });
      }
      if (sizes.length > MAX_VALUES || colors.length > MAX_VALUES) {
        throw new BadRequestException({ code: 'STYLE_TOO_LARGE' });
      }
      const held = await tx.item.findMany({
        where: { styleId: id },
        select: {
          sku: true,
          size: true,
          color: true,
          baseUnit: true,
          tracking: true,
          reorderLevel: true,
          categoryId: true,
          salePrice: true,
          salePriceGross: true,
          saleTaxCodeId: true,
          isActive: true,
        },
        orderBy: { createdAt: 'desc' },
      });
      const have = new Set(held.map((i) => comboKey(i.size, i.color)));
      // Only what the request asks for: pairings removed on purpose are not remade.
      const asked = combos(sizes, colors).filter(
        (v) =>
          !have.has(comboKey(v.size, v.color)) &&
          (body.sizes.some((s) => s.toLowerCase() === v.size?.toLowerCase()) ||
            body.colors.some((c) => c.toLowerCase() === v.color?.toLowerCase())),
      );
      if (!asked.length) throw new ConflictException({ code: 'STYLE_VARIANTS_EXIST' });
      if (held.length + asked.length > MAX_VARIANTS) {
        throw new BadRequestException({ code: 'STYLE_TOO_LARGE' });
      }
      const like = held.find((i) => i.isActive) ?? held[0];
      if (!like) throw new ConflictException({ code: 'STYLE_EMPTY' });
      await tx.itemStyle.update({ where: { id }, data: { sizes, colors }, select: { id: true } });
      await this.make(tx, tenantId, id, asked, like.sku.replace(/-\d+$/, ''), {
        nameAr: style.nameAr,
        nameEn: style.nameEn,
        baseUnit: like.baseUnit,
        categoryId: like.categoryId,
        salePrice: like.salePrice?.toFixed() ?? null,
        salePriceGross: like.salePriceGross?.toFixed() ?? null,
        saleTaxCodeId: like.saleTaxCodeId,
        tracking: like.tracking,
        reorderLevel: like.reorderLevel?.toFixed() ?? null,
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.style.variants',
        entity: 'item_style',
        entityId: id,
        after: { items: asked.length },
      });
      return this.view(tx, id);
    });
  }

  /** The name and the price of every size and colour, together. */
  @Patch(':id')
  @RequirePermission('inventory.items.manage')
  update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(StylePatch)) body: z.infer<typeof StylePatch>,
  ) {
    const tenantId = req.auth!.tenantId!;
    if (bothPrices(body)) throw new BadRequestException({ code: 'PRICE_AMBIGUOUS' });
    return this.inTenant(req, async (tx) => {
      await this.lock(tx, tenantId);
      const style = await this.find(tx, id);
      const nameAr = body.nameAr ?? style.nameAr;
      const nameEn = body.nameEn ?? style.nameEn;
      if (body.nameAr && body.nameAr !== style.nameAr) await this.nameFree(tx, body.nameAr, id);
      await tx.itemStyle.update({ where: { id }, data: { nameAr, nameEn }, select: { id: true } });
      const items = await tx.item.findMany({
        where: { styleId: id },
        select: { id: true, size: true, color: true },
      });
      const renamed = body.nameAr !== undefined || body.nameEn !== undefined;
      const repriced = body.salePrice !== undefined || body.salePriceGross !== undefined;
      for (const i of items) {
        await tx.item.update({
          where: { id: i.id },
          data: {
            ...(renamed
              ? {
                  nameAr: variantName(nameAr, i.color, i.size),
                  nameEn: variantName(nameEn, i.color, i.size),
                }
              : {}),
            ...(repriced
              ? {
                  salePrice: body.salePrice,
                  salePriceGross: body.salePriceGross,
                  ...(await changedItemPrice(tx, i.id, body)),
                }
              : {}),
          },
          select: { id: true },
        });
      }
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'inventory.style.update',
        entity: 'item_style',
        entityId: id,
        after: { ...body, items: items.length },
      });
      return this.view(tx, id);
    });
  }

  /** One writer of styles at a time in a company, so codes and pairings cannot collide. */
  private async lock(tx: TenantTx, tenantId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`item_style:${tenantId}`}, 0))`;
  }

  private async find(tx: TenantTx, id: string) {
    const style = await tx.itemStyle.findUnique({ where: { id } });
    if (!style) throw new NotFoundException({ code: 'STYLE_NOT_FOUND' });
    return style;
  }

  private async nameFree(tx: TenantTx, nameAr: string, except?: string) {
    const taken = await tx.itemStyle.findFirst({
      where: { nameAr, ...(except ? { id: { not: except } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException({ code: 'STYLE_NAME_TAKEN' });
  }

  private async assertRefs(tx: TenantTx, taxCodeId: string | null, categoryId: string | null) {
    if (taxCodeId && !(await tx.taxCode.findFirst({ where: { id: taxCodeId, isActive: true } }))) {
      throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
    }
    if (categoryId && !(await tx.itemCategory.findUnique({ where: { id: categoryId } }))) {
      throw new NotFoundException({ code: 'CATEGORY_NOT_FOUND' });
    }
  }

  /** Codes are the prefix and a running number, skipping the numbers already taken. */
  private async make(
    tx: TenantTx,
    tenantId: string,
    styleId: string,
    wanted: { size: string | null; color: string | null }[],
    prefix: string,
    shared: {
      nameAr: string;
      nameEn: string;
      baseUnit: string;
      categoryId: string | null;
      salePrice: string | null;
      salePriceGross: string | null;
      saleTaxCodeId: string | null;
      tracking?: 'none' | 'batch' | 'serial';
      reorderLevel?: string | null;
    },
  ) {
    const taken = new Set(
      (
        await tx.item.findMany({
          where: { sku: { startsWith: `${prefix}-` } },
          select: { sku: true },
        })
      ).map((i) => i.sku),
    );
    const { nameAr, nameEn, ...columns } = shared;
    // Enough digits for the style's largest size, so the codes read in order.
    const width = String(taken.size + wanted.length).length;
    let n = 0;
    const next = () => {
      let sku: string;
      do sku = `${prefix}-${String(++n).padStart(Math.max(2, width), '0')}`;
      while (taken.has(sku));
      return sku;
    };
    // One at a time: the list reads in the order the sizes and colours were typed.
    for (const v of wanted) {
      await tx.item.create({
        data: {
          tenantId,
          styleId,
          size: v.size,
          color: v.color,
          sku: next(),
          nameAr: variantName(nameAr, v.color, v.size),
          nameEn: variantName(nameEn, v.color, v.size),
          ...columns,
        },
        select: { id: true },
      });
    }
  }

  private async view(tx: TenantTx, id: string) {
    const style = await this.find(tx, id);
    const items = await tx.item.findMany({
      where: { styleId: id },
      select: {
        id: true,
        sku: true,
        barcode: true,
        size: true,
        color: true,
        salePrice: true,
        salePriceGross: true,
        saleTaxCodeId: true,
        isActive: true,
      },
      orderBy: { sku: 'asc' },
    });
    return {
      id: style.id,
      nameAr: style.nameAr,
      nameEn: style.nameEn,
      sizes: style.sizes,
      colors: style.colors,
      items: items.map((i) => ({
        ...i,
        salePrice: i.salePrice?.toFixed() ?? null,
        salePriceGross: i.salePriceGross?.toFixed() ?? null,
      })),
    };
  }
}
