import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REPORTS } from '../src/reports/registry.js';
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

/** Today as a company in Riyadh counts it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const shift = (n: number) => {
  const d = new Date(`${DAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const RANGE = `from=${shift(-30)}&to=${shift(30)}`;
const IDS = REPORTS.filter((r) => r.id.startsWith('pur-')).map((r) => r.id);

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, q = RANGE): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${q}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/**
 * Four orders (one half received and late, one received late, one not due yet, one on time), a
 * receipt partly billed, a service bill, a return, a payment with money over and one reversed,
 * and three purchase requests.
 */
async function workingDay() {
  const first = new Date(`${shift(-90).slice(0, 7)}-01`).toISOString().slice(0, 10);
  const c = await company(first);
  await send(c.s, 'put', '/v1/purchases/settings', {
    expenseAccountId: c.pick('expense'),
  }).expect(200);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'VAT15X',
    nameAr: 'ضريبة',
    nameEn: 'VAT',
    rate: '15',
    category: 'S',
  });
  const service = await post(c, '/v1/inventory/items', {
    sku: 'SRV',
    nameAr: 'خدمة',
    nameEn: 'Service',
    baseUnit: 'pcs',
    isStocked: false,
  });
  const supplier = async (code: string, nameAr: string) =>
    (await post(c, '/v1/purchases/suppliers', { code, nameAr, nameEn: code })).id;
  const one = await supplier('S1', 'الأول');
  const two = await supplier('S2', 'الثاني');

  const order = async (supplierId: string, qty: string, expectedDate: string) => {
    const { id } = await post(c, '/v1/purchases/orders', {
      supplierId,
      warehouseId: c.wh,
      date: shift(-10),
      expectedDate,
      lines: [{ itemId: c.itemA, qty, unitPrice: '5', taxCodeId: tax.id }],
    });
    await post(c, `/v1/purchases/orders/${id}/confirm`);
    const doc = (await get(c.s, `/v1/purchases/orders/${id}`).expect(200)).body as {
      lines: { id: string }[];
    };
    return { id, line: doc.lines[0]!.id };
  };
  const receive = async (o: { id: string; line: string }, qty: string, date: string) => {
    const { id } = await post(c, '/v1/purchases/receipts', {
      orderId: o.id,
      date,
      lines: [{ orderLineId: o.line, qty }],
    });
    await post(c, `/v1/purchases/receipts/${id}/post`);
  };
  const half = await order(one, '10', shift(-5));
  await receive(half, '6', shift(-3));
  await receive(await order(two, '2', shift(-5)), '2', shift(-2));
  await order(two, '4', shift(5));
  await receive(await order(one, '1', shift(-6)), '1', shift(-8));

  const billable = (await get(c.s, `/v1/purchases/orders/${half.id}/billable`).expect(200))
    .body as { lines: { receiptLineId: string }[] };
  const invoice = async (body: object) => {
    const { id } = await post(c, '/v1/purchases/invoices', {
      warehouseId: c.wh,
      date: DAY,
      ...body,
    });
    await post(c, `/v1/purchases/invoices/${id}/post`);
    return id;
  };
  const goods = await invoice({
    supplierId: one,
    supplierRef: 'A-1',
    orderId: half.id,
    lines: [
      {
        itemId: c.itemA,
        qty: '4',
        unitPrice: '5',
        taxCodeId: tax.id,
        receiptLineId: billable.lines[0]!.receiptLineId,
      },
    ],
  });
  const serviceLine = { itemId: service.id, qty: '1', unitPrice: '100', taxCodeId: tax.id };
  const fee = await invoice({ supplierId: two, supplierRef: 'B-1', lines: [serviceLine] });

  const pay = (supplierId: string, invoiceId: string, amount: string, allocated: string) =>
    post(c, '/v1/purchases/payments', {
      requestId: randomUUID(),
      supplierId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount,
      allocations: [{ invoiceId, amount: allocated }],
    });
  await pay(one, goods, '30', '20');
  const mistake = await pay(two, fee, '15', '15');
  await post(c, `/v1/purchases/payments/${mistake.id}/reverse`, { date: DAY, reason: 'خطأ' });

  const back = await post(c, '/v1/purchases/returns', {
    invoiceId: goods,
    date: DAY,
    reason: 'تالف',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(c, `/v1/purchases/returns/${back.id}/post`);

  const request = async () => {
    const { id } = await post(c, '/v1/purchases/requests', {
      warehouseId: c.wh,
      date: DAY,
      lines: [{ itemId: c.itemA, qty: '1' }],
    });
    await post(c, `/v1/purchases/requests/${id}/submit`);
    return id;
  };
  await request();
  await post(c, `/v1/purchases/requests/${await request()}/approve`);
  await post(c, `/v1/purchases/requests/${await request()}/reject`, { reason: 'غير لازم' });
  return { c, one, two, serviceLine, invoice, fee };
}

describe('purchase reports', () => {
  it('reports the documents of one company exactly', async () => {
    const { c } = await workingDay();
    const { s } = c;
    const month = {
      invoices: 2,
      purchases: '120.00',
      returns: '5.00',
      netPurchases: '115.00',
    };

    expect((await read(s, 'pur-months')).rows).toEqual([
      { month: DAY.slice(0, 7), ...month, tax: '17.25', total: '132.25' },
    ]);

    const share = await read(s, 'pur-suppliers');
    expect(share.rows).toEqual([
      expect.objectContaining({
        supplier: 'الثاني',
        netPurchases: '100.00',
        share: '87.0',
        cumulative: '87.0',
      }),
      expect.objectContaining({
        supplier: 'الأول',
        purchases: '20.00',
        returns: '5.00',
        netPurchases: '15.00',
        share: '13.0',
        cumulative: '100.0',
      }),
    ]);
    expect(share.figures).toEqual({ suppliers: 2, topShare: '87.0', topFiveShare: '100.0' });

    const open = await read(s, 'pur-open-orders', '');
    expect(
      open.rows.map((r) => [r.supplier, r.ordered, r.received, r.remaining, r.value, r.daysLate]),
    ).toEqual([
      ['الأول', '10.0000', '6.0000', '4.0000', '20.00', 5],
      ['الثاني', '4.0000', '0', '4.0000', '20.00', null],
    ]);
    expect(open.totals).toEqual({ value: '40' });

    const late = await read(s, 'pur-late');
    expect(late.rows.map((r) => [r.supplier, r.state, r.daysLate, r.lastReceipt]).sort()).toEqual(
      [
        ['الأول', 'waiting', 5, shift(-3)],
        ['الثاني', 'late', 3, shift(-2)],
      ].sort(),
    );
    expect(late.figures).toEqual({ judged: 3, late: 2, onTime: '33.3' });

    const unbilled = await read(s, 'pur-unbilled', '');
    expect(unbilled.rows.map((r) => [r.day, r.value, r.billed, r.remaining])).toEqual([
      [shift(-8), '5.00', '0.00', '5.00'],
      [shift(-3), '30.00', '20.00', '10.00'],
      [shift(-2), '10.00', '0.00', '10.00'],
    ]);
    // The same money the ledger holds as goods received and not invoiced.
    const trial = (await get(s, `/v1/accounting/reports/trial-balance?to=${DAY}`).expect(200))
      .body as { rows: { code: string; closing: string }[] };
    expect(Math.abs(Number(trial.rows.find((r) => r.code === '2103')!.closing))).toBe(25);

    expect((await read(s, 'pur-requests')).rows).toEqual([
      { status: 'submitted', requests: 1, decided: 0, avgWait: null, longest: null },
      { status: 'approved', requests: 1, decided: 1, avgWait: 0, longest: 0 },
      { status: 'rejected', requests: 1, decided: 1, avgWait: 0, longest: 0 },
    ]);

    expect((await read(s, 'pur-payments')).rows).toEqual([
      expect.objectContaining({
        day: DAY,
        payments: 2,
        paid: '45.00',
        withheld: '0.00',
        reversed: '15.00',
        refunded: '0.00',
        netPaid: '30.00',
      }),
    ]);
    expect((await read(s, 'pur-advances', '')).rows).toEqual([
      expect.objectContaining({
        day: DAY,
        supplier: 'الأول',
        amount: '30.00',
        unallocated: '10.00',
        age: 0,
        cheque: null,
      }),
    ]);
    expect((await read(s, 'pur-returns')).rows).toEqual([
      {
        supplier: 'الأول',
        reason: 'تالف',
        item: 'A',
        unit: 'pcs',
        notes: 1,
        qty: '1.0000',
        value: '5.00',
      },
    ]);
  });

  it('takes the withholding of a reversed payment off the withheld total', async () => {
    const { c, two, fee } = await workingDay();
    const held = await post(c, '/v1/accounting/accounts', {
      code: '2199',
      nameAr: 'ضريبة مستقطعة',
      nameEn: 'Withheld',
      type: 'liability',
      parentId: c.acc['2100'],
    });
    await send(c.s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      receivableAccountId: null,
      payableAccountId: held.id,
    }).expect(200);
    const rate = await post(c, '/v1/accounting/withholding/rates', { name: 'خدمات', rate: '5' });
    // 110 in cash and 5 withheld settle the service bill's 115.
    const paid = await post(c, '/v1/purchases/payments', {
      requestId: randomUUID(),
      supplierId: two,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount: '110',
      withholding: { rateId: rate.id, base: '100' },
      allocations: [{ invoiceId: fee, amount: '115' }],
    });
    const row = async () => (await read(c.s, 'pur-payments')).rows[0];
    expect(await row()).toMatchObject({ withheld: '5.00', netPaid: '140.00' });
    await post(c, `/v1/purchases/payments/${paid.id}/reverse`, { date: DAY, reason: 'خطأ' });
    expect(await row()).toMatchObject({ withheld: '0.00', reversed: '125.00', netPaid: '30.00' });
  });

  it('opens each report only with its permissions, to its branch and its company', async () => {
    const { c, two, serviceLine, invoice } = await workingDay();

    const buyer = await member(c, 'pur-buyer@example.com', ['purchases.invoices.view']);
    for (const id of IDS) {
      await get(buyer, `/v1/reports/${id}?${RANGE}`).expect(id === 'pur-months' ? 200 : 403);
    }

    const second = await post(c, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const wh = await post(c, '/v1/inventory/warehouses', {
      branchId: second.id,
      code: 'JED',
      nameAr: 'جدة',
      nameEn: 'Jeddah',
    });
    await invoice({
      supplierId: two,
      supplierRef: 'J-1',
      warehouseId: wh.id,
      lines: [serviceLine],
    });

    const role = await post(c, '/v1/roles', {
      key: 'r_pur_branch',
      nameAr: 'مشرف فرع',
      nameEn: 'Branch supervisor',
      permissions: [
        'purchases.invoices.view',
        'purchases.orders.view',
        'purchases.requests.view',
        'purchases.payments.view',
        'purchases.suppliers.view',
      ],
    });
    const email = 'pur-branch@example.com';
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);

    expect((await read(local, 'pur-months')).rows).toEqual([
      expect.objectContaining({ invoices: 1, netPurchases: '100.00' }),
    ]);
    expect((await read(local, 'pur-suppliers')).rows).toEqual([
      expect.objectContaining({ supplier: 'الثاني', share: '100.0' }),
    ]);
    for (const id of IDS.filter((x) => !['pur-months', 'pur-suppliers'].includes(x))) {
      expect((await read(local, id)).rows, id).toEqual([]);
      await get(local, `/v1/reports/${id}?${RANGE}&branchId=${c.branch}`).expect(403);
    }

    const other = await company();
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);
  });
});
