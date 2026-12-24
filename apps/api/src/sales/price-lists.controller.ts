import {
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
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { BranchShared } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { priceBeforeTax, rateOf } from '../inventory/item-price.js';

const name = z.string().trim().min(1).max(100);
const ListBody = z.strictObject({ name });
const ListPatch = z
  .strictObject({ name, isActive: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0);
const price = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
/**
 * Before tax, or with it inside; exactly one of the two. A null `unitPrice` takes the item off
 * the list, so it sells at its own price again.
 */
const PriceBody = z.union([
  z.strictObject({ unitPrice: price.nullable() }),
  z.strictObject({ unitPriceGross: price }),
]);

const ImportBody = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        row: z.number().int().positive(),
        sku: z.string().trim().min(1).max(100),
        unitPrice: price,
      }),
    )
    .min(1)
    .max(2000),
  /** The rows' prices are with the tax inside. */
  pricesIncludeTax: z.literal(true).optional(),
});

/**
 * Named sales prices. A list only decides the price a new document line starts from; the
 * document keeps the price it was saved with.
 */
@Controller('sales/price-lists')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class PriceListsController {
  constructor(private readonly prisma: PrismaService) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private audit(tx: TenantTx, req: AuthzRequest, action: string, entityId: string, after: object) {
    return writeAudit(tx, {
      tenantId: req.auth!.tenantId!,
      actorId: req.auth!.userId,
      action,
      entity: 'price_list',
      entityId,
      after,
    });
  }

  private async exists(tx: TenantTx, id: string) {
    if (!(await tx.priceList.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundException({ code: 'PRICE_LIST_NOT_FOUND' });
    }
  }

  private async nameFree(tx: TenantTx, value: string, except?: string) {
    const other = await tx.priceList.findFirst({ where: { name: value }, select: { id: true } });
    if (other && other.id !== except) {
      throw new ConflictException({ code: 'PRICE_LIST_NAME_TAKEN' });
    }
  }

  @Get()
  @RequirePermission('sales.invoices.view')
  @BranchShared()
  async lists(@Req() req: AuthzRequest) {
    const rows = await this.inTenant(req, (tx) =>
      tx.priceList.findMany({
        select: { id: true, name: true, isActive: true, _count: { select: { items: true } } },
        orderBy: { name: 'asc' },
      }),
    );
    return rows.map(({ _count, ...r }) => ({ ...r, itemCount: _count.items }));
  }

  /** What a new line for this customer starts from. Empty: no list, or a stopped one. */
  @Get('for-customer/:customerId')
  @RequirePermission('sales.invoices.view')
  @BranchShared()
  async forCustomer(
    @Req() req: AuthzRequest,
    @Param('customerId', new ParseUUIDPipe()) customerId: string,
  ) {
    const rows = await this.inTenant(req, async (tx) => {
      const c = await tx.customer.findUnique({
        where: { id: customerId },
        select: { priceList: { select: { id: true, isActive: true } } },
      });
      if (!c) throw new NotFoundException({ code: 'CUSTOMER_NOT_FOUND' });
      if (!c.priceList?.isActive) return [];
      return tx.priceListItem.findMany({
        where: { priceListId: c.priceList.id },
        select: { itemId: true, unitPrice: true, unitPriceGross: true },
      });
    });
    return rows.map((r) => ({
      itemId: r.itemId,
      unitPrice: r.unitPrice.toFixed(),
      unitPriceGross: r.unitPriceGross?.toFixed() ?? null,
    }));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('sales.settings.manage')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ListBody)) body: z.infer<typeof ListBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await this.nameFree(tx, body.name);
      const l = await tx.priceList.create({
        data: { tenantId: req.auth!.tenantId!, name: body.name },
        select: { id: true },
      });
      await this.audit(tx, req, 'sales.price_list.create', l.id, body);
      return l;
    });
  }

  @Patch(':id')
  @RequirePermission('sales.settings.manage')
  async update(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ListPatch)) body: z.infer<typeof ListPatch>,
  ): Promise<{ id: string }> {
    return this.inTenant(req, async (tx) => {
      await this.exists(tx, id);
      if (body.name) await this.nameFree(tx, body.name, id);
      await tx.priceList.update({ where: { id }, data: body, select: { id: true } });
      await this.audit(tx, req, 'sales.price_list.update', id, body);
      return { id };
    });
  }

  @Get(':id/items')
  @RequirePermission('sales.invoices.view')
  @BranchShared()
  async items(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const rows = await this.inTenant(req, async (tx) => {
      await this.exists(tx, id);
      return tx.priceListItem.findMany({
        where: { priceListId: id },
        select: {
          itemId: true,
          unitPrice: true,
          unitPriceGross: true,
          item: { select: { sku: true, nameAr: true, salePrice: true, salePriceGross: true } },
        },
        orderBy: { item: { sku: 'asc' } },
      });
    });
    return rows.map((r) => ({
      itemId: r.itemId,
      sku: r.item.sku,
      nameAr: r.item.nameAr,
      salePrice: r.item.salePrice?.toFixed() ?? null,
      salePriceGross: r.item.salePriceGross?.toFixed() ?? null,
      unitPrice: r.unitPrice.toFixed(),
      unitPriceGross: r.unitPriceGross?.toFixed() ?? null,
    }));
  }

  /** Prices from a sheet, by item code. A code that does not exist refuses the whole sheet. */
  @Post(':id/import')
  @HttpCode(200)
  @RequirePermission('sales.settings.manage')
  async importPrices(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ImportBody)) body: z.infer<typeof ImportBody>,
  ): Promise<{ saved: number; unknown: { row: number; sku: string }[] }> {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await this.exists(tx, id);
      const items = await tx.item.findMany({
        where: { sku: { in: body.rows.map((r) => r.sku) } },
        select: { id: true, sku: true, saleTaxCode: { select: { rate: true } } },
      });
      const bySku = new Map(items.map((i) => [i.sku, i.id]));
      const unknown = body.rows
        .filter((r) => !bySku.has(r.sku))
        .map((r) => ({ row: r.row, sku: r.sku }));
      if (unknown.length > 0) return { saved: 0, unknown };
      // The last row wins when a code is written twice.
      const prices = new Map(body.rows.map((r) => [bySku.get(r.sku)!, r.unitPrice]));
      const rates = new Map(items.map((i) => [i.id, i.saleTaxCode?.rate.toFixed() ?? '0']));
      await tx.priceListItem.deleteMany({
        where: { priceListId: id, itemId: { in: [...prices.keys()] } },
      });
      await tx.priceListItem.createMany({
        data: [...prices].map(([itemId, typed]) => ({
          tenantId,
          priceListId: id,
          itemId,
          ...(body.pricesIncludeTax
            ? { unitPrice: priceBeforeTax(typed, rates.get(itemId)!), unitPriceGross: typed }
            : { unitPrice: typed }),
        })),
      });
      await this.audit(tx, req, 'sales.price_list.import', id, {
        prices: [...prices].map(([itemId, unitPrice]) => ({ itemId, unitPrice })),
        ...(body.pricesIncludeTax ? { pricesIncludeTax: true } : {}),
      });
      return { saved: prices.size, unknown: [] };
    });
  }

  @Put(':id/items/:itemId')
  @RequirePermission('sales.settings.manage')
  async setPrice(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body(new ZodPipe(PriceBody)) body: z.infer<typeof PriceBody>,
  ): Promise<{ id: string }> {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      await this.exists(tx, id);
      const item = await tx.item.findUnique({
        where: { id: itemId },
        select: { saleTaxCodeId: true },
      });
      if (!item) throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
      const key = { tenantId_priceListId_itemId: { tenantId, priceListId: id, itemId } };
      const before = await tx.priceListItem.findUnique({
        where: key,
        select: { unitPrice: true, unitPriceGross: true },
      });
      const gross = 'unitPriceGross' in body ? body.unitPriceGross : null;
      const unitPrice =
        'unitPrice' in body
          ? body.unitPrice
          : priceBeforeTax(body.unitPriceGross, await rateOf(tx, item.saleTaxCodeId));
      if (unitPrice === null) {
        await tx.priceListItem.deleteMany({ where: { priceListId: id, itemId } });
      } else {
        const data = { unitPrice, unitPriceGross: gross };
        await tx.priceListItem.upsert({
          where: key,
          create: { tenantId, priceListId: id, itemId, ...data },
          update: data,
          select: { id: true },
        });
      }
      await this.audit(tx, req, 'sales.price_list.price', id, {
        itemId,
        from: before?.unitPrice.toFixed() ?? null,
        to: unitPrice,
        // Set where the price was typed with the tax inside.
        fromGross: before?.unitPriceGross?.toFixed() ?? null,
        toGross: gross,
      });
      return { id };
    });
  }
}
