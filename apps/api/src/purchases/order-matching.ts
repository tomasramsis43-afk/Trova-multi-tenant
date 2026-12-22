import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare, div, mul, roundToCurrency, sub } from '@trova/money';

/**
 * What `qty` is worth out of a quantity and value still open. Taking all that is left takes
 * exactly what is left, so the parts always add up to the whole.
 */
export function shareOfRest(
  restValue: string,
  restQty: string,
  qty: string,
  currency: string,
): string {
  return compare(qty, restQty) === 0
    ? restValue
    : roundToCurrency(div(mul(restValue, qty), restQty, 10), currency);
}

/** Quantity received and billed so far on each line of the given orders, by order line id. */
export async function orderProgress(
  tx: TenantTx,
  orderIds: string[],
): Promise<Map<string, { received: string; receivedValue: string; billed: string }>> {
  const lines = await tx.purchaseOrderLine.findMany({
    where: { orderId: { in: orderIds } },
    select: { id: true },
  });
  const received = await tx.goodsReceiptLine.groupBy({
    by: ['orderLineId'],
    where: { receipt: { orderId: { in: orderIds }, status: 'posted' } },
    _sum: { qty: true, value: true },
  });
  // An invoice waiting for approval already claims its quantity.
  const billed = await tx.purchaseInvoiceLine.groupBy({
    by: ['orderLineId'],
    where: {
      orderLineId: { not: null },
      invoice: { orderId: { in: orderIds }, status: { in: ['posted', 'pending_approval'] } },
    },
    _sum: { qty: true },
  });
  const r = new Map(received.map((x) => [x.orderLineId, x._sum]));
  const b = new Map(billed.map((x) => [x.orderLineId, x._sum.qty?.toFixed()]));
  return new Map(
    lines.map((l) => [
      l.id,
      {
        received: r.get(l.id)?.qty?.toFixed() ?? '0',
        receivedValue: r.get(l.id)?.value?.toFixed() ?? '0',
        billed: b.get(l.id) ?? '0',
      },
    ]),
  );
}

interface MatchInput {
  supplierId: string;
  warehouseId: string;
  orderId?: string;
  lines: { itemId: string; qty: string; receiptLineId?: string; orderLineId?: string }[];
}

export interface MatchedLine {
  orderLineId: string | null;
  receiptLineId: string | null;
  lotCode: string | null;
  expiryDate: Date | null;
  /** What the billed goods were received at; null when the line bills no receipt. */
  receivedValue: string | null;
}

const NO_MATCH: MatchedLine = {
  orderLineId: null,
  receiptLineId: null,
  lotCode: null,
  expiryDate: null,
  receivedValue: null,
};

/**
 * Checks an invoice against its order and receipts: same supplier, only what was received, never
 * twice. Locks the order, so invoices and receipts of one order queue up.
 */
export async function matchOrder(
  tx: TenantTx,
  input: MatchInput,
  currency: string,
  invoiceId?: string,
): Promise<MatchedLine[]> {
  if (!input.orderId) {
    if (input.lines.some((l) => l.receiptLineId || l.orderLineId)) {
      throw new BadRequestException({ code: 'ORDER_REQUIRED' });
    }
    return input.lines.map(() => NO_MATCH);
  }
  await tx.$executeRaw`SELECT 1 FROM purchase_orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;
  const order = await tx.purchaseOrder.findUnique({
    where: { id: input.orderId },
    select: { status: true, supplierId: true, warehouseId: true, lines: true },
  });
  if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
  if (order.status !== 'confirmed' && order.status !== 'closed') {
    throw new ConflictException({ code: 'ORDER_NOT_CONFIRMED' });
  }
  if (order.supplierId !== input.supplierId || order.warehouseId !== input.warehouseId) {
    throw new BadRequestException({ code: 'ORDER_MISMATCH' });
  }
  const refs = input.lines.flatMap((l) => l.receiptLineId ?? l.orderLineId ?? []);
  if (new Set(refs).size !== refs.length) throw new BadRequestException({ code: 'DUPLICATE_LINE' });

  const receiptLines = new Map(
    (
      await tx.goodsReceiptLine.findMany({
        where: { id: { in: input.lines.flatMap((l) => l.receiptLineId ?? []) } },
        include: { receipt: { select: { orderId: true, status: true } } },
      })
    ).map((l) => [l.id, l]),
  );
  const orderLines = new Map(order.lines.map((l) => [l.id, l]));
  const earlier = await tx.purchaseInvoiceLine.findMany({
    where: {
      OR: [{ receiptLineId: { in: refs } }, { receiptLineId: null, orderLineId: { in: refs } }],
      invoice: {
        status: { in: ['posted', 'pending_approval'] },
        ...(invoiceId ? { id: { not: invoiceId } } : {}),
      },
    },
    select: {
      receiptLineId: true,
      orderLineId: true,
      qty: true,
      receivedValue: true,
      invoice: { select: { status: true } },
    },
  });
  /** What is left of `qty` and `value`, over all earlier invoices or over the posted ones only. */
  const rest = (ref: string, qty: string, value: string, postedOnly: boolean) =>
    earlier
      .filter((e) => (e.receiptLineId ?? e.orderLineId) === ref)
      .filter((e) => !postedOnly || e.invoice.status === 'posted')
      .reduce(
        (left, e) => ({
          qty: sub(left.qty, e.qty.toFixed()),
          value: sub(left.value, e.receivedValue?.toFixed() ?? '0'),
        }),
        { qty, value },
      );
  const stocked = new Set(
    (
      await tx.item.findMany({
        where: { id: { in: input.lines.map((l) => l.itemId) }, isStocked: true },
        select: { id: true },
      })
    ).map((i) => i.id),
  );

  return input.lines.map((l, i) => {
    const over = (billable: string) =>
      new ConflictException({ code: 'BILL_EXCEEDS_RECEIVED', lineNo: i + 1, remaining: billable });
    if (l.receiptLineId) {
      const line = receiptLines.get(l.receiptLineId);
      if (!line || line.receipt.orderId !== input.orderId || line.itemId !== l.itemId) {
        throw new BadRequestException({ code: 'RECEIPT_LINE_NOT_FOUND' });
      }
      if (line.receipt.status !== 'posted') {
        throw new ConflictException({ code: 'RECEIPT_NOT_POSTED' });
      }
      const qty = line.qty.toFixed();
      const value = line.value.toFixed();
      const free = rest(line.id, qty, value, false);
      if (compare(l.qty, free.qty) > 0) throw over(free.qty);
      // Invoices still waiting for approval have not taken their value yet.
      const booked = rest(line.id, qty, value, true);
      return {
        orderLineId: line.orderLineId,
        receiptLineId: line.id,
        lotCode: line.lotCode,
        expiryDate: line.expiryDate,
        receivedValue: shareOfRest(booked.value, booked.qty, l.qty, currency),
      };
    }
    if (l.orderLineId) {
      const line = orderLines.get(l.orderLineId);
      if (!line || line.itemId !== l.itemId) {
        throw new BadRequestException({ code: 'ORDER_LINE_NOT_FOUND' });
      }
      if (line.isStocked) throw new BadRequestException({ code: 'RECEIPT_LINE_REQUIRED' });
      const free = rest(line.id, line.qty.toFixed(), '0', false);
      if (compare(l.qty, free.qty) > 0) throw over(free.qty);
      return { ...NO_MATCH, orderLineId: line.id };
    }
    // Freight and the like may be added; goods must come through a receipt.
    if (stocked.has(l.itemId)) throw new BadRequestException({ code: 'RECEIPT_LINE_REQUIRED' });
    return NO_MATCH;
  });
}
