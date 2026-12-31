import { createHash, randomInt } from 'node:crypto';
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
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import type { Prisma, TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { NotifyService } from '../notifications/notify.service.js';
import { lockFor, PHONE, text, uuid } from '../website/common.js';
import { PublicSiteResolver, type Caller } from '../website/public-resolver.js';
import {
  currencyOf,
  deliveryItem,
  methodOf,
  priceCart,
  PRODUCT_SELECT,
  SELLABLE,
  shopPrices,
  discountTaxOf,
  shownName,
  stockOf,
  unitsLeft,
  withTax,
  beforeDiscount,
  feePrice,
} from './cart.js';
import { effectivePrice } from '../sales/list-prices.js';
import { publicProducts, stockState } from './catalogue.js';

const CartLines = z
  .array(z.strictObject({ productId: uuid, qty: z.number().int().min(1).max(999) }))
  .min(1)
  .max(50)
  .refine((l) => new Set(l.map((x) => x.productId.toLowerCase())).size === l.length)
  .transform((l) => l.map((x) => ({ ...x, productId: x.productId.toLowerCase() })));
const coupon = z.string().trim().min(1).max(40).optional();
const CartBody = z.strictObject({ lines: CartLines, deliveryMethodId: uuid.optional(), coupon });
const optional = (max: number) => text(max).nullable().default(null);
const OrderBody = z.strictObject({
  key: uuid,
  lines: CartLines,
  deliveryMethodId: uuid,
  coupon,
  paymentMethod: z.enum(['cod', 'bank_transfer']),
  name: z.string().trim().min(2).max(120),
  phone: PHONE,
  email: z.email().max(200).nullable().default(null),
  city: optional(100),
  address: optional(300),
  notes: optional(500),
  expectedTotal: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/),
  website: z.string().max(500).optional(),
});
const ProductsQuery = z.strictObject({
  category: uuid.optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['position', 'new', 'price_asc', 'price_desc']).default('position'),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});

const hashKey = (key: string) => createHash('sha256').update(key.toLowerCase()).digest('hex');

@Controller('public/sites/:slug')
export class PublicShopController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sites: PublicSiteResolver,
    private readonly notices: NotifyService,
  ) {}

  @Get('products')
  async products(
    @Param('slug') slug: string,
    @Query(new ZodPipe(ProductsQuery)) q: z.infer<typeof ProductsQuery>,
  ) {
    const site = await this.sites.resolve(slug);
    return this.sites.inShop(site, async (tx, settings) => {
      const currency = await currencyOf(tx, site.tenantId);
      const where: Prisma.ShopProductWhereInput = {
        ...SELLABLE,
        parentId: null,
        ...(q.category ? { categoryId: q.category } : {}),
        ...(q.q
          ? {
              OR: [
                { title: { contains: q.q, mode: 'insensitive' } },
                { title: null, item: { nameAr: { contains: q.q, mode: 'insensitive' } } },
              ],
            }
          : {}),
      };
      const total = await tx.shopProduct.count({ where });
      const rows =
        q.sort === 'position' || q.sort === 'new'
          ? await tx.shopProduct.findMany({
              where,
              select: PRODUCT_SELECT,
              orderBy:
                q.sort === 'new'
                  ? [{ createdAt: 'desc' }, { id: 'desc' }]
                  : [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
              skip: q.offset,
              take: q.limit,
            })
          : await this.byPrice(tx, where, currency, settings.priceListId, q);
      return { rows: await publicProducts(tx, currency, settings, rows, site.tenantId), total };
    });
  }

  /** By the price the visitor sees, tax included, which the database does not hold. */
  private async byPrice(
    tx: TenantTx,
    where: Prisma.ShopProductWhereInput,
    currency: string,
    priceListId: string | null,
    q: z.infer<typeof ProductsQuery>,
  ) {
    const prices = await shopPrices(tx, priceListId);
    const all = await tx.shopProduct.findMany({
      where,
      select: {
        id: true,
        itemId: true,
        item: {
          select: {
            salePrice: true,
            salePriceGross: true,
            saleTaxCode: { select: { rate: true } },
          },
        },
      },
      orderBy: { id: 'asc' },
    });
    const sign = q.sort === 'price_asc' ? 1 : -1;
    const ids = all
      .map((p) => ({
        id: p.id,
        price: withTax(
          effectivePrice(prices.get(p.itemId), p.item)!,
          p.item.saleTaxCode!.rate.toFixed(),
          currency,
        ),
      }))
      .sort((a, b) => sign * compare(a.price, b.price))
      .slice(q.offset, q.offset + q.limit)
      .map((p) => p.id);
    const rows = await tx.shopProduct.findMany({
      where: { id: { in: ids } },
      select: PRODUCT_SELECT,
    });
    return ids.map((id) => rows.find((r) => r.id === id)!);
  }

  @Get('products/:id')
  async product(@Param('slug') slug: string, @Param('id', new ParseUUIDPipe()) id: string) {
    const site = await this.sites.resolve(slug);
    return this.sites.inShop(site, async (tx, settings) => {
      const p = await tx.shopProduct.findFirst({
        where: { ...SELLABLE, id },
        select: { ...PRODUCT_SELECT, description: true },
      });
      if (!p) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND' });
      const currency = await currencyOf(tx, site.tenantId);
      const [view] = await publicProducts(tx, currency, settings, [p], site.tenantId);
      const root = p.parentId ?? p.id;
      const family = await tx.shopProduct.findMany({
        where: { ...SELLABLE, OR: [{ id: root }, { parentId: root }] },
        select: PRODUCT_SELECT,
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      });
      const prices = await shopPrices(tx, settings.priceListId);
      const stocks = await stockOf(tx, settings.warehouseId, family);
      const left = unitsLeft((await stockOf(tx, settings.warehouseId, [p])).get(p.itemId));
      return {
        ...view!,
        description: p.description,
        imageIds: p.images.map((i) => i.imageId),
        variants:
          family.length < 2
            ? []
            : family.map((v) => ({
                id: v.id,
                label: v.variantLabel ?? shownName(v),
                price: withTax(
                  effectivePrice(prices.get(v.itemId), v.item)!,
                  v.item.saleTaxCode!.rate.toFixed(),
                  currency,
                ),
                stock: stockState(unitsLeft(stocks.get(v.itemId))),
              })),
        left: stockState(left) === 'low' ? left : null,
      };
    });
  }

  @Get('checkout')
  async checkout(@Param('slug') slug: string) {
    const site = await this.sites.resolve(slug);
    return this.sites.inShop(site, async (tx, settings) => {
      const currency = await currencyOf(tx, site.tenantId);
      const methods = await tx.shopDeliveryMethod.findMany({
        where: { isActive: true },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
      });
      const item = await deliveryItem(tx, site.tenantId, settings.deliveryItemId);
      return {
        currency,
        methods: methods.flatMap((m) => {
          const fee = m.fee.toFixed();
          const charged = compare(fee, '0') > 0;
          if (charged && !item) return [];
          return {
            id: m.id,
            name: m.name,
            kind: m.kind,
            feeWithTax: charged
              ? withTax(feePrice(m), item!.rate, currency)
              : roundToCurrency('0', currency),
            freeOver: m.freeOver ? roundToCurrency(m.freeOver.toFixed(), currency) : null,
            note: m.note,
          };
        }),
        cod: settings.cod,
        bankTransfer: settings.bankTransfer,
        minOrder: settings.minOrder ? roundToCurrency(settings.minOrder.toFixed(), currency) : null,
        note: settings.note,
      };
    });
  }

  @Post('cart')
  @HttpCode(200)
  async cart(
    @Param('slug') slug: string,
    @Req() req: Caller,
    @Body(new ZodPipe(CartBody)) body: z.infer<typeof CartBody>,
  ) {
    this.sites.limitIp(req, 'shop-cart', 120, 60_000);
    const site = await this.sites.resolve(slug);
    return this.sites.inShop(site, async (tx, settings) => {
      const method = body.deliveryMethodId ? await methodOf(tx, body.deliveryMethodId) : null;
      const { view } = await priceCart(tx, settings, body.lines, method, body.coupon);
      if (body.coupon) this.sites.limitCouponGuess(req, view.couponProblem === 'INVALID');
      return view;
    });
  }

  @Post('orders')
  @HttpCode(201)
  async order(
    @Param('slug') slug: string,
    @Req() req: Caller,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    // Mobile networks put many buyers behind one address, so this cannot be tight.
    this.sites.limitIp(req, 'shop-order', 30);
    const site = await this.sites.resolve(slug);
    const { tenantId } = site;
    return this.sites.inShop(site, async (tx, settings) => {
      // A filled honeypot is answered like a real order and forgotten.
      if (body.website) return { number: randomInt(1000, 10000), total: body.expectedTotal };
      this.sites.limitCompany(site, 'shop-order', 300);
      // One order of a company at a time: the number, and the same key arriving twice.
      await lockFor(tx, 'shop_order', tenantId);
      const keyHash = hashKey(body.key);
      const first = await tx.shopOrder.findFirst({
        where: { keyHash },
        select: { number: true, total: true },
      });
      if (first) {
        const currency = await currencyOf(tx, tenantId);
        return { number: first.number, total: roundToCurrency(first.total.toFixed(), currency) };
      }

      const method = await methodOf(tx, body.deliveryMethodId);
      if (!(body.paymentMethod === 'cod' ? settings.cod : settings.bankTransfer)) {
        throw new BadRequestException({ code: 'PAYMENT_METHOD_OFF' });
      }
      if (method.kind === 'delivery' && (!body.city || !body.address)) {
        throw new BadRequestException({ code: 'ADDRESS_NEEDED' });
      }
      // Two orders never spend a coupon's last use: its row is held from here to the commit.
      if (body.coupon) {
        await tx.$executeRaw`SELECT 1 FROM shop_coupons
                              WHERE code = ${body.coupon.toUpperCase()} FOR UPDATE`;
      }
      const priced = await priceCart(tx, settings, body.lines, method, body.coupon);
      const { stored, netTotal, view } = priced;
      if (body.coupon) this.sites.limitCouponGuess(req, view.couponProblem === 'INVALID');
      if (view.couponProblem) {
        throw new ConflictException({ code: 'COUPON_NOT_USABLE', problem: view.couponProblem });
      }
      if (view.lines.some((l) => l.problem)) {
        throw new ConflictException({ code: 'CART_CHANGED', lines: view.lines });
      }
      if (view.belowMinimum) throw new ConflictException({ code: 'BELOW_MINIMUM' });
      if (compare(view.total, body.expectedTotal) !== 0) {
        throw new ConflictException({ code: 'PRICE_CHANGED', total: view.total });
      }

      const last = await tx.shopOrder.aggregate({ _max: { number: true } });
      const number = (last._max.number ?? 0) + 1;
      const order = await tx.shopOrder.create({
        data: {
          tenantId,
          number,
          keyHash,
          customerName: body.name,
          phone: body.phone,
          email: body.email,
          city: body.city,
          address: body.address,
          notes: body.notes,
          deliveryName: method.name,
          deliveryKind: method.kind,
          paymentMethod: body.paymentMethod,
          warehouseId: settings.warehouseId,
          netTotal,
          taxTotal: view.tax,
          total: view.total,
          couponId: priced.coupon?.id ?? null,
          couponCode: priced.coupon?.code ?? null,
          discount: priced.discount,
        },
        select: { id: true },
      });
      if (priced.coupon) {
        await tx.shopCoupon.update({
          where: { id: priced.coupon.id },
          data: { used: { increment: 1 } },
          select: { id: true },
        });
      }
      await tx.shopOrderLine.createMany({
        data: stored.map((l, i) => ({ ...l, lineNo: i + 1, tenantId, orderId: order.id })),
      });
      await this.notices.notify(
        tx,
        tenantId,
        await this.notices.holders(tx, tenantId, 'shop.orders.manage'),
        {
          kind: 'shop.order',
          titleAr: `طلب جديد من المتجر رقم ${number}`,
          titleEn: `New shop order ${number}`,
          link: `/shop/orders/${order.id}`,
        },
      );
      return { number, total: view.total };
    });
  }

  /** For whoever holds the key the order was made with. Nothing personal comes back. */
  @Get('orders/:key')
  async track(@Param('slug') slug: string, @Param('key', new ParseUUIDPipe()) key: string) {
    const site = await this.sites.resolve(slug);
    // Closing the shop stops new orders. Buyers still follow the ones they made.
    return this.prisma.forTenant(site.tenantId, async (tx) => {
      const settings = site.modules.has('shop') ? await tx.shopSettings.findFirst() : null;
      if (!settings) throw new NotFoundException({ code: 'SHOP_CLOSED' });
      const order = await tx.shopOrder.findFirst({
        where: { keyHash: hashKey(key) },
        include: { lines: { orderBy: { lineNo: 'asc' } } },
      });
      if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
      const currency = await currencyOf(tx, site.tenantId);
      const amount = (v: string) => roundToCurrency(v, currency);
      const awaitingPayment =
        order.paymentMethod === 'bank_transfer' &&
        (order.status === 'new' || order.status === 'accepted');
      const lines = order.lines.map((l) => {
        const total = amount(add(l.net.toFixed(), l.tax.toFixed()));
        const full = order.couponCode && !l.isDelivery ? beforeDiscount(l, currency) : total;
        return { name: l.name, qty: l.qty, total, fullTotal: full };
      });
      return {
        number: order.number,
        status: order.status,
        createdAt: order.createdAt,
        lines,
        // The cut the buyer sees, tax included.
        couponOff: amount(sub(add('0', ...lines.map((l) => l.fullTotal)), order.total.toFixed())),
        total: amount(order.total.toFixed()),
        couponCode: order.couponCode,
        discount: amount(order.discount.toFixed()),
        discountTax: discountTaxOf(order.lines),
        currency,
        deliveryName: order.deliveryName,
        deliveryKind: order.deliveryKind,
        paymentMethod: order.paymentMethod,
        ...(awaitingPayment ? { bankDetails: settings.bankDetails } : {}),
      };
    });
  }
}
