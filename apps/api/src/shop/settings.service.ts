import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { audit, lockFor, type Ctx } from '../website/common.js';
import { bestTaxCode, currencyOf, deliveryItem, withTax } from './cart.js';

export interface SettingsInput {
  isOpen: boolean;
  warehouseId: string;
  cod: boolean;
  bankTransfer: boolean;
  bankDetails: string | null;
  minOrder: string | null;
  note: string | null;
  priceListId?: string | null;
}

export interface CouponInput {
  code: string;
  kind: 'percent' | 'amount';
  value: string;
  maxUses: number | null;
  expiresOn: string | null;
  isActive: boolean;
}

export interface MethodInput {
  name: string;
  kind: 'delivery' | 'pickup';
  fee: string;
  freeOver: string | null;
  note: string | null;
  isActive: boolean;
  position?: number;
}

@Injectable()
export class ShopSettingsService {
  async read(tx: TenantTx, tenantId: string) {
    const s = await tx.shopSettings.findUnique({ where: { tenantId } });
    const currency = await currencyOf(tx, tenantId);
    const item = await deliveryItem(tx, s?.deliveryItemId ?? null);
    const methods = await tx.shopDeliveryMethod.findMany({
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
    const warehouses = await tx.warehouse.findMany({
      where: { isActive: true },
      select: { id: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    const site = await tx.site.findUnique({
      where: { tenantId },
      select: { slug: true, isPublished: true },
    });
    return {
      settings: s && {
        isOpen: s.isOpen,
        warehouseId: s.warehouseId,
        cod: s.cod,
        bankTransfer: s.bankTransfer,
        bankDetails: s.bankDetails,
        minOrder: s.minOrder?.toFixed() ?? null,
        note: s.note,
        priceListId: s.priceListId,
      },
      priceLists: await tx.priceList.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      methods: methods.map((m) => {
        const fee = m.fee.toFixed();
        return {
          id: m.id,
          name: m.name,
          kind: m.kind,
          fee,
          feeWithTax: compare(fee, '0') > 0 && item ? withTax('1', fee, item.rate, currency) : fee,
          freeOver: m.freeOver?.toFixed() ?? null,
          note: m.note,
          isActive: m.isActive,
          position: m.position,
        };
      }),
      warehouses,
      currency,
      siteSlug: site?.slug ?? null,
      sitePublished: site?.isPublished ?? false,
    };
  }

  async save(tx: TenantTx, ctx: Ctx, input: SettingsInput) {
    const { tenantId } = ctx;
    await lockFor(tx, 'shop_settings', tenantId);
    const wh = await tx.warehouse.findUnique({
      where: { id: input.warehouseId },
      select: { isActive: true },
    });
    if (!wh?.isActive) throw new BadRequestException({ code: 'WAREHOUSE_NOT_FOUND' });
    if (input.bankTransfer && !input.bankDetails) {
      throw new BadRequestException({ code: 'BANK_DETAILS_NEEDED' });
    }
    if (input.priceListId) {
      if (!(await tx.priceList.count({ where: { id: input.priceListId } }))) {
        throw new BadRequestException({ code: 'PRICE_LIST_NOT_FOUND' });
      }
    }
    if (input.isOpen) {
      if (!(await tx.site.count())) throw new ConflictException({ code: 'SITE_MISSING' });
      if (!(await tx.shopDeliveryMethod.count({ where: { isActive: true } }))) {
        throw new ConflictException({ code: 'DELIVERY_METHOD_NEEDED' });
      }
      if (!input.cod && !input.bankTransfer) {
        throw new BadRequestException({ code: 'PAYMENT_METHOD_NEEDED' });
      }
    }
    await tx.shopSettings.upsert({
      where: { tenantId },
      create: { tenantId, ...input },
      update: input,
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'shop.settings.save', 'tenant', tenantId, {
      isOpen: input.isOpen,
      warehouseId: input.warehouseId,
    });
    return this.read(tx, tenantId);
  }

  async coupons(tx: TenantTx) {
    const rows = await tx.shopCoupon.findMany({ orderBy: { code: 'asc' } });
    return rows.map(({ tenantId: _, value, expiresOn, ...c }) => ({
      ...c,
      value: value.toFixed(),
      expiresOn: expiresOn ? fmt(expiresOn) : null,
    }));
  }

  async saveCoupon(tx: TenantTx, ctx: Ctx, input: CouponInput, id?: string) {
    if (input.kind === 'percent' && compare(input.value, '100') > 0) {
      throw new BadRequestException({ code: 'COUPON_VALUE' });
    }
    if (id && !(await tx.shopCoupon.count({ where: { id } }))) {
      throw new NotFoundException({ code: 'COUPON_NOT_FOUND' });
    }
    const data = {
      ...input,
      code: input.code.toUpperCase(),
      expiresOn: input.expiresOn ? toDate(input.expiresOn) : null,
    };
    const row = id
      ? await tx.shopCoupon.update({ where: { id }, data, select: { id: true } })
      : await tx.shopCoupon.create({
          data: { ...data, tenantId: ctx.tenantId },
          select: { id: true },
        });
    await audit(tx, ctx, 'shop.coupon.save', 'shop_coupon', row.id, { code: data.code });
    return row;
  }

  async addMethod(tx: TenantTx, ctx: Ctx, input: MethodInput) {
    await lockFor(tx, 'shop_settings', ctx.tenantId);
    await this.checkFee(tx, ctx, input.kind, input.fee);
    const last = await tx.shopDeliveryMethod.aggregate({ _max: { position: true } });
    const method = await tx.shopDeliveryMethod.create({
      data: {
        ...input,
        position: input.position ?? (last._max.position ?? 0) + 1,
        tenantId: ctx.tenantId,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'shop.delivery_method.create', 'shop_delivery_method', method.id);
    return method;
  }

  async updateMethod(tx: TenantTx, ctx: Ctx, id: string, patch: Partial<MethodInput>) {
    await lockFor(tx, 'shop_settings', ctx.tenantId);
    const old = await this.expectMethod(tx, id);
    await this.checkFee(tx, ctx, patch.kind ?? old.kind, patch.fee ?? old.fee.toFixed());
    if (old.isActive && patch.isActive === false) await this.keepOne(tx, ctx.tenantId, id);
    await tx.shopDeliveryMethod.update({ where: { id }, data: patch, select: { id: true } });
    await audit(tx, ctx, 'shop.delivery_method.update', 'shop_delivery_method', id);
    return { id };
  }

  async removeMethod(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await lockFor(tx, 'shop_settings', ctx.tenantId);
    const old = await this.expectMethod(tx, id);
    if (old.isActive) await this.keepOne(tx, ctx.tenantId, id);
    await tx.shopDeliveryMethod.delete({ where: { id }, select: { id: true } });
    await audit(tx, ctx, 'shop.delivery_method.delete', 'shop_delivery_method', id);
  }

  private async expectMethod(tx: TenantTx, id: string) {
    const method = await tx.shopDeliveryMethod.findUnique({ where: { id } });
    if (!method) throw new NotFoundException({ code: 'DELIVERY_METHOD_NOT_FOUND' });
    return method;
  }

  /** An open shop always has a way to get the goods to the buyer. */
  private async keepOne(tx: TenantTx, tenantId: string, leaving: string): Promise<void> {
    const settings = await tx.shopSettings.findUnique({ where: { tenantId } });
    if (!settings?.isOpen) return;
    if (!(await tx.shopDeliveryMethod.count({ where: { isActive: true, id: { not: leaving } } }))) {
      throw new ConflictException({ code: 'DELIVERY_METHOD_NEEDED' });
    }
  }

  private async checkFee(tx: TenantTx, ctx: Ctx, kind: string, fee: string): Promise<void> {
    if (compare(fee, '0') === 0) return;
    if (kind === 'pickup') throw new BadRequestException({ code: 'PICKUP_FEE' });
    await this.ensureDeliveryItem(tx, ctx);
  }

  /** Fees are invoiced as a service item, made the first time one is needed. */
  private async ensureDeliveryItem(tx: TenantTx, ctx: Ctx): Promise<void> {
    const { tenantId } = ctx;
    const settings = await tx.shopSettings.findUnique({ where: { tenantId } });
    if (!settings) throw new ConflictException({ code: 'SHOP_SETTINGS_MISSING' });
    if (settings.deliveryItemId) return;
    // A company that is not registered for VAT charges none on its delivery either.
    const { vatNumber } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { vatNumber: true },
    });
    const zeros = vatNumber
      ? []
      : await tx.taxCode.findMany({
          where: { isActive: true, rate: 0 },
          select: { id: true, category: true },
          orderBy: { code: 'asc' },
        });
    // Out of scope before exempt or zero-rated, as the screens choose for products.
    const zero = zeros.find((c) => c.category === 'O') ?? zeros[0];
    const taxCode = zero ?? (await bestTaxCode(tx));
    if (!taxCode) throw new ConflictException({ code: 'TAX_CODE_NEEDED' });
    let sku = 'DELIVERY';
    for (let n = 2; await tx.item.count({ where: { sku } }); n++) sku = `DELIVERY-${n}`;
    const item = await tx.item.create({
      data: {
        tenantId,
        sku,
        nameAr: 'رسوم التوصيل',
        nameEn: 'Delivery fee',
        baseUnit: 'قطعة',
        isStocked: false,
        saleTaxCodeId: taxCode.id,
      },
      select: { id: true },
    });
    await tx.shopSettings.update({
      where: { tenantId },
      data: { deliveryItemId: item.id },
      select: { tenantId: true },
    });
    await audit(tx, ctx, 'inventory.item.create', 'item', item.id, { sku });
  }
}
