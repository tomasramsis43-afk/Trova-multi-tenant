import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { toDate } from '../accounting/dates.js';
import { today } from '../projects/projects.service.js';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { SalesOrderService } from '../sales/sales-order.service.js';
import { audit, type Ctx } from '../website/common.js';
import { availability } from './availability.js';
import { discountTaxOf } from './cart.js';

export const ORDER_STATUSES = ['new', 'accepted', 'shipped', 'delivered', 'cancelled'] as const;
type Status = (typeof ORDER_STATUSES)[number];

export interface OrderFilter {
  status?: Status | undefined;
  q?: string | undefined;
  limit: number;
  before?: number | undefined;
}

@Injectable()
export class ShopOrdersService {
  constructor(private readonly sales: SalesOrderService) {}

  async list(tx: TenantTx, f: OrderFilter) {
    const number = f.q && /^\d{1,9}$/.test(f.q) ? Number(f.q) : null;
    const rows = await tx.shopOrder.findMany({
      where: {
        ...(f.status ? { status: f.status } : {}),
        ...(f.before ? { number: { lt: f.before } } : {}),
        ...(f.q
          ? {
              OR: [
                ...(number === null ? [] : [{ number }]),
                { customerName: { contains: f.q, mode: 'insensitive' as const } },
                { phone: { contains: f.q } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        number: true,
        status: true,
        customerName: true,
        phone: true,
        city: true,
        deliveryName: true,
        paymentMethod: true,
        total: true,
        createdAt: true,
        salesOrderId: true,
        _count: { select: { lines: { where: { isDelivery: false } } } },
      },
      orderBy: { number: 'desc' },
      take: f.limit + 1,
    });
    const grouped = await tx.shopOrder.groupBy({ by: ['status'], _count: { _all: true } });
    const counts = Object.fromEntries(
      ORDER_STATUSES.map((s) => [s, grouped.find((g) => g.status === s)?._count._all ?? 0]),
    ) as Record<Status, number>;
    const page = rows.slice(0, f.limit);
    const invoiced = await this.invoiced(
      tx,
      page.flatMap((r) => r.salesOrderId ?? []),
    );
    return {
      rows: page.map(({ _count, total, salesOrderId, ...r }) => ({
        ...r,
        invoiced: salesOrderId !== null && invoiced.has(salesOrderId),
        total: total.toFixed(),
        itemsCount: _count.lines,
      })),
      counts,
      next: rows.length > f.limit ? String(page.at(-1)!.number) : null,
    };
  }

  /** Which of these sales orders have a posted invoice. */
  private async invoiced(tx: TenantTx, salesOrderIds: string[]): Promise<Set<string>> {
    const orders = await tx.salesOrder.findMany({
      where: { id: { in: salesOrderIds }, invoiceId: { not: null } },
      select: { id: true, invoiceId: true },
    });
    const posted = new Set(
      (
        await tx.salesInvoice.findMany({
          where: { id: { in: orders.map((o) => o.invoiceId!) }, status: 'posted' },
          select: { id: true },
        })
      ).map((i) => i.id),
    );
    return new Set(orders.filter((o) => posted.has(o.invoiceId!)).map((o) => o.id));
  }

  /** `canAccept`: only whoever picks the customer sees who the buyer might be. */
  async one(tx: TenantTx, id: string, canAccept: boolean) {
    const order = await tx.shopOrder.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const salesOrder =
      order.salesOrderId === null
        ? null
        : await tx.salesOrder.findUnique({
            where: { id: order.salesOrderId },
            select: { id: true, number: true, status: true, invoiceId: true },
          });
    const invoice = salesOrder?.invoiceId
      ? await tx.salesInvoice.findUnique({
          where: { id: salesOrder.invoiceId },
          select: { id: true, number: true, status: true },
        })
      : null;

    // Shortage only means something while the goods are still to leave the warehouse.
    const open = ['new', 'accepted', 'shipped'].includes(order.status);
    const products = await tx.shopProduct.findMany({
      where: { itemId: { in: order.lines.map((l) => l.itemId) }, madeToOrder: true },
      select: { itemId: true },
    });
    const items = await tx.item.findMany({
      where: { id: { in: order.lines.map((l) => l.itemId) }, isStocked: true },
      select: { id: true },
    });
    const unlimited = new Set(products.map((p) => p.itemId));
    const stock =
      open && (salesOrder?.status === 'confirmed' || invoice?.status !== 'posted')
        ? await availability(
            tx,
            order.warehouseId,
            items.map((i) => i.id).filter((i) => !unlimited.has(i)),
            order.id,
          )
        : new Map<string, string>();

    const warehouse = await tx.warehouse.findUniqueOrThrow({
      where: { id: order.warehouseId },
      select: { id: true, nameAr: true },
    });
    const customer = order.customerId
      ? await tx.customer.findUnique({
          where: { id: order.customerId },
          select: { id: true, code: true, nameAr: true },
        })
      : null;

    const { lines, netTotal, taxTotal, total, discount, ...stored } = order;
    const header: Partial<typeof stored> = { ...stored };
    delete header.tenantId;
    delete header.keyHash;
    delete header.warehouseId;
    delete header.customerId;
    delete header.salesOrderId;
    delete header.couponId;
    return {
      ...header,
      netTotal: netTotal.toFixed(),
      taxTotal: taxTotal.toFixed(),
      total: total.toFixed(),
      discount: discount.toFixed(),
      discountTax: discountTaxOf(lines),
      lines: lines.map((l) => {
        const available = stock.get(l.itemId) ?? null;
        return {
          itemId: l.itemId,
          isDelivery: l.isDelivery,
          name: l.name,
          qty: l.qty,
          unitPrice: l.unitPrice.toFixed(),
          grossUnitPrice: l.grossUnitPrice?.toFixed() ?? null,
          grossDiscount: l.grossDiscount?.toFixed() ?? null,
          taxRate: l.taxRate.toFixed(),
          net: l.net.toFixed(),
          tax: l.tax.toFixed(),
          available,
          short: available !== null && compare(available, String(l.qty)) < 0,
        };
      }),
      warehouse,
      customer,
      salesOrder: salesOrder && {
        id: salesOrder.id,
        number: salesOrder.number,
        status: salesOrder.status,
      },
      invoice,
      matches:
        canAccept && order.status === 'new' ? await this.matches(tx, order.phone, order.email) : [],
    };
  }

  /** Customers who look like the buyer: the same phone (last nine digits) or email. */
  private matches(tx: TenantTx, phone: string, email: string | null) {
    const digits = phone.replace(/\D/g, '').slice(-9);
    const byEmail = email ? Prisma.sql`OR lower(email) = lower(${email})` : Prisma.empty;
    return tx.$queryRaw<{ id: string; code: string; nameAr: string; phone: string | null }[]>`
      SELECT id, code, name_ar AS "nameAr", phone
        FROM customers
       WHERE is_active
         AND (right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${digits}
              ${byEmail})
       ORDER BY code
       LIMIT 5`;
  }

  async accept(tx: TenantTx, ctx: Ctx, id: string, customerId: string | null | undefined) {
    const order = await this.lock(tx, id);
    if (order.status !== 'new') throw new ConflictException({ code: 'ORDER_NOT_NEW' });
    if (customerId) {
      const c = await tx.customer.findUnique({
        where: { id: customerId },
        select: { isActive: true },
      });
      if (!c?.isActive) throw new BadRequestException({ code: 'CUSTOMER_NOT_FOUND' });
    }
    const customer = customerId ?? (await this.newCustomer(tx, ctx, order));
    const date = toDate(await today(tx, ctx.tenantId));
    const draft = await this.sales.createDraft(tx, ctx, COMPANY_SCOPE, 'order', {
      customerId: customer,
      warehouseId: order.warehouseId,
      date,
      memo: `طلب المتجر رقم ${order.number}`,
      lines: order.lines.map((l) => ({
        itemId: l.itemId,
        description: l.name,
        qty: String(l.qty),
        unitPrice: (l.grossUnitPrice ?? l.unitPrice).toFixed(),
        discount: (l.grossDiscount ?? l.discount).toFixed(),
        ...(l.grossUnitPrice ? { priceIncludesTax: true as const } : {}),
        taxCodeId: l.taxCodeId,
      })),
    });
    const made = await tx.salesOrder.findUniqueOrThrow({
      where: { id: draft.id },
      select: { total: true },
    });
    // The buyer agreed to one figure. A tax rate changed since then is for staff to sort out.
    if (!made.total.equals(order.total)) {
      throw new ConflictException({ code: 'ORDER_TOTAL_CHANGED' });
    }
    const { status } = await this.sales.confirm(tx, ctx, COMPANY_SCOPE, 'order', draft.id);
    await tx.shopOrder.update({
      where: { id },
      data: {
        status: 'accepted',
        customerId: customer,
        salesOrderId: draft.id,
        acceptedAt: new Date(),
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'shop.order.accept', 'shop_order', id, { salesOrderId: draft.id });
    return { id, salesOrderId: draft.id, salesOrderStatus: status };
  }

  async ship(tx: TenantTx, ctx: Ctx, id: string) {
    await this.move(tx, id, ['accepted'], { status: 'shipped', shippedAt: new Date() });
    await audit(tx, ctx, 'shop.order.ship', 'shop_order', id);
    return { id };
  }

  async deliver(tx: TenantTx, ctx: Ctx, id: string) {
    await this.move(tx, id, ['accepted', 'shipped'], {
      status: 'delivered',
      deliveredAt: new Date(),
    });
    await audit(tx, ctx, 'shop.order.deliver', 'shop_order', id);
    return { id };
  }

  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string | null) {
    const order = await this.lock(tx, id);
    if (!['new', 'accepted', 'shipped'].includes(order.status)) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: order.status });
    }
    if (order.salesOrderId) await this.cancelSalesOrder(tx, ctx, order.salesOrderId);
    if (order.couponId) {
      // The use goes back to the coupon.
      await tx.shopCoupon.updateMany({
        where: { id: order.couponId, used: { gt: 0 } },
        data: { used: { decrement: 1 } },
      });
    }
    await tx.shopOrder.update({
      where: { id },
      data: { status: 'cancelled', cancelReason: reason, cancelledAt: new Date() },
      select: { id: true },
    });
    await audit(tx, ctx, 'shop.order.cancel', 'shop_order', id);
    return { id };
  }

  async invoice(tx: TenantTx, ctx: Ctx, id: string) {
    const order = await this.lock(tx, id);
    if (!order.salesOrderId || !['accepted', 'shipped', 'delivered'].includes(order.status)) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: order.status });
    }
    const date = toDate(await today(tx, ctx.tenantId));
    const { id: invoiceId } = await this.sales.toInvoice(
      tx,
      ctx,
      COMPANY_SCOPE,
      order.salesOrderId,
      date,
    );
    return { invoiceId };
  }

  private async cancelSalesOrder(tx: TenantTx, ctx: Ctx, salesOrderId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM sales_orders WHERE id = ${salesOrderId}::uuid FOR UPDATE`;
    const { status } = await tx.salesOrder.findUniqueOrThrow({
      where: { id: salesOrderId },
      select: { status: true },
    });
    if (status === 'pending_approval') {
      throw new ConflictException({ code: 'SALES_ORDER_PENDING' });
    }
    if (status === 'draft' || status === 'confirmed') {
      await this.sales.cancel(tx, ctx, COMPANY_SCOPE, 'order', salesOrderId);
    } else if (status === 'converted') {
      await this.sales.cancelUninvoiced(tx, ctx, salesOrderId);
    }
  }

  private async move(
    tx: TenantTx,
    id: string,
    from: Status[],
    data: Prisma.ShopOrderUpdateInput,
  ): Promise<void> {
    const order = await this.lock(tx, id);
    if (!from.includes(order.status)) {
      throw new ConflictException({ code: 'WRONG_STATUS', status: order.status });
    }
    await tx.shopOrder.update({ where: { id }, data, select: { id: true } });
  }

  /** Every change of an order starts here, so two of them never work from the same picture. */
  private async lock(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM shop_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const order = await tx.shopOrder.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    return order;
  }

  private async newCustomer(
    tx: TenantTx,
    ctx: Ctx,
    order: {
      number: number;
      customerName: string;
      phone: string;
      email: string | null;
      city: string | null;
      address: string | null;
    },
  ): Promise<string> {
    const base = `WEB-${String(order.number).padStart(6, '0')}`;
    let code = base;
    for (let n = 2; await tx.customer.count({ where: { code } }); n++) code = `${base}-${n}`;
    const c = await tx.customer.create({
      data: {
        tenantId: ctx.tenantId,
        code,
        nameAr: order.customerName,
        nameEn: order.customerName,
        phone: order.phone,
        email: order.email,
        city: order.city,
        address: order.address,
      },
      select: { id: true },
    });
    await audit(tx, ctx, 'sales.customer.create', 'customer', c.id, { code });
    return c.id;
  }
}
