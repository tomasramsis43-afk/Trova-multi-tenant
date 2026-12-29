import { describe, expect, it } from 'vitest';
import {
  company,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

/** Today as a company in Riyadh counts it, and the days before it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const ago = (days: number) =>
  new Date(Date.parse(DAY) - days * 86_400_000).toISOString().slice(0, 10);

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, from = ago(40), to = DAY): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?from=${from}&to=${to}`).expect(200)).body as Answer;
const now = async (s: Sess, id: string): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** Six weeks of a small shop, every step through the screens' own calls. */
async function shop() {
  const c = await company(`${ago(150).slice(0, 7)}-01`);
  const branchB = (await post(c, '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' })).id;
  const whB = (
    await post(c, '/v1/inventory/warehouses', {
      branchId: branchB,
      code: 'WHB',
      nameAr: 'فرعي',
      nameEn: 'Second',
    })
  ).id;
  const item = async (sku: string) =>
    (
      await post(c, '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
      })
    ).id;
  const a = c.itemA;
  const [b, x] = [await item('B'), await item('C')];
  await send(c.s, 'patch', `/v1/inventory/items/${a}`, { reorderLevel: '100' }).expect(200);
  await send(c.s, 'patch', `/v1/inventory/items/${x}`, { reorderLevel: '10' }).expect(200);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  await send(c.s, 'put', '/v1/purchases/settings', {
    expenseAccountId: c.pick('expense'),
  }).expect(200);
  const customer = await post(c, '/v1/sales/customers', {
    code: 'C1',
    nameAr: 'عميل',
    nameEn: 'Customer',
  });
  const supplier = await post(c, '/v1/purchases/suppliers', {
    code: 'S1',
    nameAr: 'مورد',
    nameEn: 'Vendor',
  });

  const adjust = async (body: object) => {
    const doc = await post(c, '/v1/inventory/adjustments', {
      warehouseId: c.wh,
      offsetAccountId: c.pick('expense'),
      ...body,
    });
    await post(c, `/v1/inventory/adjustments/${doc.id}/post`);
    return doc.id;
  };
  await adjust({
    kind: 'opening',
    date: ago(40),
    offsetAccountId: c.acc['3101'],
    lines: [
      { itemId: a, qty: '100', unitCost: '10' },
      { itemId: b, qty: '200', unitCost: '5' },
      { itemId: x, qty: '50', unitCost: '2' },
    ],
  });
  const line = (itemId: string, qty: string, unitPrice: string) => ({
    itemId,
    qty,
    unitPrice,
    taxCodeId: tax.id,
  });
  const sale = await post(c, '/v1/sales/invoices', {
    customerId: customer.id,
    warehouseId: c.wh,
    date: ago(25),
    lines: [line(a, '60', '20'), line(b, '10', '8'), line(x, '1', '10')],
  });
  await post(c, `/v1/sales/invoices/${sale.id}/post`);
  const buy = async (date: string, ref: string, unitPrice: string) => {
    const doc = await post(c, '/v1/purchases/invoices', {
      supplierId: supplier.id,
      supplierRef: ref,
      warehouseId: c.wh,
      date,
      lines: [line(a, '10', unitPrice)],
    });
    await post(c, `/v1/purchases/invoices/${doc.id}/post`);
  };
  await buy(ago(20), 'P1', '10');
  const note = await post(c, '/v1/sales/credit-notes', {
    invoiceId: sale.id,
    date: ago(5),
    reason: 'x',
    lines: [{ invoiceLineNo: 1, qty: '10' }],
  });
  await post(c, `/v1/sales/credit-notes/${note.id}/post`);
  await post(c, '/v1/inventory/transfers', {
    id: crypto.randomUUID(),
    fromWarehouseId: c.wh,
    toWarehouseId: whB,
    date: ago(3),
    lines: [{ itemId: b, qty: '20' }],
  });
  await buy(ago(2), 'P2', '12');
  // Thirty ordered, ten arrived.
  const order = await post(c, '/v1/purchases/orders', {
    supplierId: supplier.id,
    warehouseId: c.wh,
    date: ago(2),
    lines: [line(a, '30', '12')],
  });
  await post(c, `/v1/purchases/orders/${order.id}/confirm`);
  const [ordered] = (
    (await get(c.s, `/v1/purchases/orders/${order.id}`).expect(200)).body as {
      lines: { id: string }[];
    }
  ).lines;
  const receipt = await post(c, '/v1/purchases/receipts', {
    orderId: order.id,
    date: ago(1),
    lines: [{ orderLineId: ordered!.id, qty: '10' }],
  });
  await post(c, `/v1/purchases/receipts/${receipt.id}/post`);
  const shortage = await adjust({
    kind: 'adjustment',
    date: ago(1),
    lines: [{ itemId: x, qty: '-4' }],
  });
  const counted = await post(c, '/v1/inventory/counts', {
    warehouseId: c.wh,
    date: DAY,
    offsetAccountId: c.pick('expense'),
    itemIds: [x],
  });
  await send(c.s, 'put', `/v1/inventory/counts/${counted.id}/lines`, {
    lines: [{ itemId: x, qty: '47' }],
  }).expect((r) => expect(r.status).toBeLessThan(300));
  const done = (await post(c, `/v1/inventory/counts/${counted.id}/complete`)) as unknown as {
    adjustmentId: string;
  };
  await post(c, `/v1/inventory/adjustments/${done.adjustmentId}/post`);
  return { c, branchB, shortage };
}

/** A member who reads stock in one branch only. */
async function branchMember(c: Co, branchId: string): Promise<Sess> {
  const role = (
    await post(c, '/v1/roles', {
      key: 'branch_stock',
      nameAr: 'مخزن',
      nameEn: 'Stock',
      permissions: ['inventory.stock.view', 'accounting.reports.view', 'purchases.invoices.view'],
    })
  ).id;
  const email = `branch-${crypto.randomUUID()}@example.com`;
  await send(c.s, 'post', '/v1/invitations', {
    email,
    roleId: role,
    scopeType: 'branch',
    scopeId: branchId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

const RANGED = [
  'inv-movement',
  'inv-transfers',
  'inv-adjustments',
  'inv-abc',
  'inv-purchase-prices',
];
const NOW = ['inv-reorder', 'inv-overstock'];

describe('inventory reports', () => {
  it('adds up six weeks of stock, and shows each reader only what is theirs', async () => {
    const { c, branchB, shortage } = await shop();
    const { s } = c;

    expect((await now(s, 'inv-reorder')).rows).toEqual([
      // 100 to hold and 50 used (60 sold, 10 returned), less 80 held and 20 still on order.
      {
        sku: 'A',
        item: 'A',
        unit: 'pcs',
        onHand: '80.0000',
        level: '100.0000',
        used: '50.0000',
        onOrder: '20.0000',
        suggested: '50.0000',
        price: '12.0000',
        value: '600.00',
      },
    ]);

    const over = await now(s, 'inv-overstock');
    // Paced over 41 days of history: A lasts 66 days, so it is not listed.
    expect(over.rows).toEqual([
      expect.objectContaining({
        sku: 'B',
        onHand: '190.0000',
        used: '10.0000',
        cover: 779,
        excess: '168.0488',
        value: '950.00',
        excessValue: '840.24',
      }),
      expect.objectContaining({
        sku: 'C',
        onHand: '47.0000',
        cover: 1927,
        excess: '44.8049',
        excessValue: '89.61',
      }),
    ]);
    expect(over.totals).toEqual({ value: '1044', excessValue: '929.85' });

    const movement = await read(s, 'inv-movement', ago(10));
    const moved = (
      sku: string,
      [openingQty, openingValue]: string[],
      [inQty, inValue]: string[],
      [outQty, outValue]: string[],
      [closingQty, closingValue]: string[],
    ) => ({
      sku,
      item: sku,
      unit: 'pcs',
      openingQty,
      openingValue,
      inQty,
      inValue,
      outQty,
      outValue,
      transferQty: '0.0000',
      transferValue: '0.00',
      costValue: '0.00',
      closingQty,
      closingValue,
    });
    const none = ['0.0000', '0.00'];
    expect(movement.rows).toEqual([
      moved('A', ['50.0000', '500.00'], ['30.0000', '340.00'], none, ['80.0000', '840.00']),
      moved('B', ['190.0000', '950.00'], none, none, ['190.0000', '950.00']),
      moved(
        'C',
        ['49.0000', '98.00'],
        ['2.0000', '4.00'],
        ['4.0000', '8.00'],
        ['47.0000', '94.00'],
      ),
    ]);
    const valuation = (await get(s, '/v1/inventory/valuation').expect(200)).body as {
      total: string;
    };
    expect(Number(movement.totals.closingValue)).toBe(Number(valuation.total));
    // A day already past reads the same after later moves.
    expect((await read(s, 'inv-movement', ago(40), ago(25))).totals.closingValue).toBe('1448');

    expect((await read(s, 'inv-transfers')).rows).toEqual([
      {
        from: 'MAIN',
        to: 'فرعي',
        sku: 'B',
        item: 'B',
        unit: 'pcs',
        transfers: 1,
        qty: '20.0000',
        value: '100.00',
      },
    ]);

    const adjusted = await read(s, 'inv-adjustments');
    expect(adjusted.rows).toEqual([
      expect.objectContaining({
        sku: 'C',
        source: 'count',
        documents: 1,
        inQty: '2.0000',
        outQty: '0.0000',
        inValue: '4.00',
        net: '4.00',
      }),
      expect.objectContaining({
        sku: 'C',
        source: 'manual',
        outQty: '4.0000',
        outValue: '8.00',
        net: '-8.00',
      }),
    ]);
    expect(adjusted.totals).toEqual({ inValue: '4', outValue: '8', net: '-4' });

    const abc = await read(s, 'inv-abc');
    expect(abc.rows.map((r) => [r.class, r.sku, r.qty, r.net, r.share, r.cumulative])).toEqual([
      ['A', 'A', '50.0000', '1000.00', '91.7', '91.7'],
      ['B', 'B', '10.0000', '80.00', '7.3', '99.1'],
      ['C', 'C', '1.0000', '10.00', '0.9', '100.0'],
    ]);
    expect(abc.figures).toEqual({ a: 1, b: 1, c: 1 });

    expect((await read(s, 'inv-purchase-prices')).rows).toEqual([
      {
        sku: 'A',
        item: 'A',
        unit: 'pcs',
        invoices: 2,
        qty: '20.0000',
        net: '220.00',
        lowest: '10.0000',
        highest: '12.0000',
        average: '11.0000',
        first: '10.0000',
        last: '12.0000',
        change: '20.0',
        lastDay: ago(2),
      },
    ]);

    // Without the permission: nothing.
    const outsider = await member(c, 'nobody@example.com', ['inventory.items.view']);
    for (const id of NOW) await get(outsider, `/v1/reports/${id}`).expect(403);
    for (const id of RANGED) {
      await get(outsider, `/v1/reports/${id}?from=${DAY}&to=${DAY}`).expect(403);
    }

    // The second branch holds only the twenty it was sent.
    const second = await branchMember(c, branchB);
    expect((await read(second, 'inv-movement')).rows).toEqual([
      expect.objectContaining({
        sku: 'B',
        transferQty: '20.0000',
        transferValue: '100.00',
        closingQty: '20.0000',
        closingValue: '100.00',
      }),
    ]);
    for (const id of ['inv-transfers', 'inv-adjustments', 'inv-abc', 'inv-purchase-prices']) {
      expect((await read(second, id)).rows, id).toEqual([]);
    }
    expect((await now(second, 'inv-overstock')).rows).toEqual([]);
    expect((await now(second, 'inv-reorder')).rows).toEqual([
      expect.objectContaining({ sku: 'A', onHand: '0.0000', onOrder: '0.0000', price: null }),
      expect.objectContaining({ sku: 'C', onHand: '0.0000' }),
    ]);
    await get(second, `/v1/reports/inv-reorder?branchId=${c.branch}`).expect(403);

    const other = await company(`${ago(150).slice(0, 7)}-01`);
    for (const id of NOW) expect((await now(other.s, id)).rows, id).toEqual([]);
    for (const id of RANGED) expect((await read(other.s, id)).rows, id).toEqual([]);
    await get(other.s, `/v1/reports/inv-movement?from=${DAY}&to=${DAY}&branchId=${branchB}`).expect(
      200,
    );

    // Who only keeps stock reads neither what items sell for nor what suppliers charge.
    const keeper = await member(c, 'keeper@example.com', ['inventory.stock.view']);
    for (const id of ['inv-abc', 'inv-purchase-prices']) {
      await get(keeper, `/v1/reports/${id}?from=${DAY}&to=${DAY}`).expect(403);
    }

    // An opening balance undone is no adjustment either.
    const opened = await post(c, '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: c.wh,
      date: DAY,
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: c.itemA, qty: '3', unitCost: '10' }],
    });
    await post(c, `/v1/inventory/adjustments/${opened.id}/post`);
    await send(c.s, 'post', `/v1/inventory/adjustments/${opened.id}/reverse`, {
      date: DAY,
      reason: 'خطأ',
    }).expect((r) => expect(r.status).toBeLessThan(300));
    expect((await read(c.s, 'inv-adjustments')).rows.filter((r) => r.sku === 'A')).toEqual([]);

    // Undone, the shortage leaves nothing on its own side and no gain on the other.
    await send(c.s, 'post', `/v1/inventory/adjustments/${shortage}/reverse`, {
      date: DAY,
      reason: 'خطأ',
    }).expect((r) => expect(r.status).toBeLessThan(300));
    expect((await read(c.s, 'inv-adjustments')).rows).toContainEqual(
      expect.objectContaining({
        source: 'manual',
        documents: 1,
        inQty: '0.0000',
        outQty: '0.0000',
        outValue: '0.00',
        net: '0.00',
      }),
    );
  });
});
