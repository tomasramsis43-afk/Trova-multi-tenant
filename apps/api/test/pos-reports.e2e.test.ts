import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  company,
  get,
  member,
  send,
  tokenFromLastMail,
  signUpAndIn,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

/** Today as a company in Riyadh counts it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const RANGE = `from=${DAY}&to=${DAY}`;

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = RANGE): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** A registered device that signs what it sells, with an open shift. */
async function till(c: Co, code: string, warehouseId: string, customerId: string) {
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const device = await post(c, '/v1/pos/devices', {
    code,
    name: `Till ${code}`,
    warehouseId,
    cashAccountId: c.acc['1101'],
    customerId,
    publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  });
  await post(c, `/v1/pos/devices/${device.id}/blocks`, { size: 20 });
  const shift = await post(c, `/v1/pos/devices/${device.id}/shifts`, { cash: '100' });
  let prevHash = '';
  let seq = 0;
  /** `hour` is the hour in Riyadh. */
  const document = (hour: number, body: object) => {
    seq += 1;
    const payload = JSON.stringify({
      deviceId: device.id,
      shiftId: shift.id,
      clientTxnId: randomUUID(),
      seq,
      prevHash,
      soldAt: `${DAY}T${String(hour - 3).padStart(2, '0')}:15:00.000Z`,
      ...body,
    });
    prevHash = createHash('sha256').update(payload).digest('hex');
    const signature = sign('sha256', Buffer.from(payload), {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    return { payload, signature };
  };
  const sync = async (...sales: object[]) =>
    (await send(c.s, 'post', `/v1/pos/devices/${device.id}/sync`, { sales }).expect(200)).body
      .results as { status: string; errorCode?: string }[];
  return { device: device.id, shift: shift.id, document, sync };
}

/** One day at a shop's till, every step through the screens' and the device's own calls. */
async function shop() {
  const c = await company(`${DAY.slice(0, 4)}-01-01`);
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
  const opening = await post(c, '/v1/inventory/adjustments', {
    kind: 'opening',
    warehouseId: c.wh,
    date: DAY,
    offsetAccountId: c.acc['3101'],
    lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
  });
  await post(c, `/v1/inventory/adjustments/${opening.id}/post`);
  const wrap = await post(c, '/v1/inventory/items', {
    sku: 'WRAP',
    nameAr: 'تغليف',
    nameEn: 'Wrapping',
    baseUnit: 'pcs',
    isStocked: false,
  });
  for (const [id, salePrice] of [
    [c.itemA, '20'],
    [wrap.id, '10'],
  ]) {
    await send(c.s, 'patch', `/v1/inventory/items/${id}`, {
      salePrice,
      saleTaxCodeId: tax.id,
    }).expect(200);
  }
  const walkIn = await post(c, '/v1/sales/customers', {
    code: 'CASH',
    nameAr: 'عميل نقدي',
    nameEn: 'Walk-in',
  });
  const card = await post(c, '/v1/pos/payment-methods', {
    name: 'مدى',
    accountId: c.acc['1102'],
  });
  const t = await till(c, 'T1', c.wh, walkIn.id);

  const line = (itemId: string, qty: string, unitPrice: string, more: object = {}) => ({
    itemId,
    qty,
    unitPrice,
    taxCodeId: tax.id,
    ...more,
  });
  const first = t.document(9, { total: '69', lines: [line(c.itemA, '3', '20')] });
  const discounted = t.document(10, {
    total: '18.4',
    lines: [line(c.itemA, '1', '20', { discount: '4' })],
    payments: [{ methodId: card.id, amount: '18.4' }],
  });
  const mixed = t.document(10, {
    total: '23',
    lines: [line(wrap.id, '2', '10')],
    payments: [{ methodId: card.id, amount: '13' }],
  });
  const back = t.document(11, {
    kind: 'return',
    originalTxnId: JSON.parse(first.payload).clientTxnId,
    reason: 'تالف',
    total: '23',
    lines: [{ lineNo: 1, qty: '1' }],
  });
  // The device and the books disagree on the total: the money is in the drawer, not posted.
  const wrong = t.document(11, { total: '20', lines: [line(c.itemA, '1', '20')] });
  const results = await t.sync(first, discounted, mixed, back, wrong);
  expect(results.map((r) => r.status)).toEqual(['posted', 'posted', 'posted', 'posted', 'failed']);

  // One wrapping credited from the sales screen: no money leaves the till.
  const invoices = (await get(c.s, '/v1/sales/invoices').expect(200)).body as {
    id: string;
    total: string;
  }[];
  const note = await post(c, '/v1/sales/credit-notes', {
    invoiceId: invoices.find((i) => Number(i.total) === 23)!.id,
    date: DAY,
    reason: 'خطأ',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(c, `/v1/sales/credit-notes/${note.id}/post`);

  const move = (kind: string, amount: string, accountId: string) =>
    post(c, `/v1/pos/shifts/${t.shift}/cash-moves`, {
      requestId: randomUUID(),
      kind,
      amount,
      accountId,
      note: kind === 'in' ? 'فكة' : 'ضيافة',
    });
  await move('in', '50', c.acc['1102']!);
  await move('out', '30', c.pick('expense'));
  await post(c, `/v1/pos/shifts/${t.shift}/close`, { cash: '190' });
  return { c, t, walkIn: walkIn.id, tax: tax.id };
}

const IDS = [
  'pos-daily',
  'pos-hours',
  'pos-cashiers',
  'pos-payments',
  'pos-shifts',
  'pos-cash-moves',
  'pos-items',
  'pos-returns',
  'pos-discounts',
  'pos-review',
  'pos-devices',
];

describe('point of sale reports', () => {
  it('adds up one day the way the till lived it', async () => {
    const { c } = await shop();
    const { s } = c;
    const owner = expect.stringContaining('@example.com');

    const daily = await read(s, 'pos-daily');
    expect(daily.rows).toEqual([
      {
        day: DAY,
        tickets: 3,
        sales: '110.40',
        returnCount: 2,
        returned: '34.50',
        total: '75.90',
        average: '36.80',
        net: '66.00',
        tax: '9.90',
        cash: '56.00',
        nonCash: '31.40',
      },
    ]);
    expect(daily.figures).toEqual({ average: '36.80' });

    const hours = await read(s, 'pos-hours');
    expect(hours.rows).toEqual([
      expect.objectContaining({ hour: 540, tickets: 1, share: '33.3', sales: '69.00' }),
      expect.objectContaining({ hour: 600, tickets: 2, share: '66.7', sales: '41.40' }),
    ]);
    const weekday = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(DAY).getUTCDay()]!;
    expect(hours.totals[weekday]).toBe('3');

    expect((await read(s, 'pos-cashiers')).rows).toEqual([
      {
        cashier: owner,
        tickets: 3,
        sales: '110.40',
        returnCount: 1,
        returned: '23.00',
        total: '87.40',
        average: '36.80',
        flagged: 1,
      },
    ]);

    expect((await read(s, 'pos-payments')).rows).toEqual([
      {
        method: '_cash',
        sales: 2,
        taken: '79.00',
        returns: 1,
        back: '23.00',
        net: '56.00',
        share: '71.6',
      },
      {
        method: 'مدى',
        sales: 2,
        taken: '31.40',
        returns: 0,
        back: '0.00',
        net: '31.40',
        share: '28.4',
      },
    ]);

    // 100 + (69 + 10 + 20 not posted) - 23 + 50 - 30.
    expect((await read(s, 'pos-shifts')).rows).toEqual([
      {
        day: DAY,
        device: 'T1 Till T1',
        openedBy: owner,
        closedBy: owner,
        opening: '100.00',
        cashSales: '99.00',
        cashReturns: '23.00',
        movedIn: '50.00',
        movedOut: '30.00',
        expected: '196.00',
        counted: '190.00',
        difference: '-6.00',
        booked: 'open',
      },
    ]);

    const moves = await read(s, 'pos-cash-moves');
    expect(moves.rows).toMatchObject([
      { movedIn: '50.00', movedOut: null, note: 'فكة', by: owner },
      { movedIn: null, movedOut: '30.00', note: 'ضيافة' },
    ]);
    expect(moves.totals).toEqual({ movedIn: '50', movedOut: '30' });

    const items = await read(s, 'pos-items');
    expect(items.rows).toEqual([
      {
        sku: 'A',
        item: 'A',
        qty: '4.0000',
        returnedQty: '1.0000',
        netQty: '3.0000',
        net: '56.00',
        cost: '15.00',
        profit: '41.00',
        margin: '73.2',
      },
      {
        sku: 'WRAP',
        item: 'تغليف',
        qty: '2.0000',
        returnedQty: '1.0000',
        netQty: '1.0000',
        net: '10.00',
        cost: null,
        profit: null,
        margin: null,
      },
    ]);
    expect(items.figures).toEqual({ margin: '73.2' });

    // The same figures as the books: posted invoices less posted credit notes.
    const books = (
      await get(s, `/v1/accounting/reports/trade?side=sales&by=item&${RANGE}`).expect(200)
    ).body as { total: { net: string; cost: string } };
    expect([books.total.net, books.total.cost]).toEqual(['66.00', '15.00']);

    const returns = await read(s, 'pos-returns');
    expect(returns.rows).toEqual([
      expect.objectContaining({
        receipt: 'T1-1',
        cashier: owner,
        method: '_cash',
        reason: 'تالف',
        net: '20.00',
        tax: '3.00',
        total: '23.00',
      }),
      expect.objectContaining({
        receipt: 'T1-3',
        cashier: null,
        method: null,
        reason: 'خطأ',
        total: '11.50',
      }),
    ]);
    expect(returns.totals).toEqual({ net: '30', tax: '4.5', total: '34.5' });

    const discounts = await read(s, 'pos-discounts');
    expect(discounts.rows).toEqual([
      {
        day: DAY,
        receipt: 'T1-2',
        cashier: owner,
        before: '20.00',
        discount: '4.00',
        net: '16.00',
        share: '20.0',
        points: null,
      },
    ]);
    expect(discounts.figures).toEqual({ share: '20.0' });

    const review = await read(s, 'pos-review');
    expect(review.rows).toEqual([
      expect.objectContaining({
        receipt: 'T1-2',
        time: 615,
        kind: 'sale',
        reason: 'DISCOUNT_HIGH',
        total: '18.40',
        state: 'open',
        approvedBy: null,
      }),
      expect.objectContaining({ receipt: 'T1-5', reason: 'NOT_POSTED', state: 'unposted' }),
    ]);

    expect((await read(s, 'pos-devices')).rows).toEqual([
      expect.objectContaining({
        device: 'T1 Till T1',
        tickets: 3,
        sales: '110.40',
        returnCount: 2,
        returned: '34.50',
        total: '75.90',
      }),
    ]);

    // Another day holds nothing of it.
    for (const id of IDS) {
      expect((await read(s, id, 'from=2020-01-01&to=2020-01-01')).rows, id).toEqual([]);
    }
  });

  it('is closed without the key, keeps to the branch, and to the company', async () => {
    const { c, walkIn, tax } = await shop();
    const seller = await member(c, `seller-${randomUUID()}@example.com`, ['pos.sales.view']);
    for (const id of IDS) await get(seller, `/v1/reports/${id}?${RANGE}`).expect(403);

    const jed = await post(c, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const wh = await post(c, '/v1/inventory/warehouses', {
      branchId: jed.id,
      code: 'JED',
      nameAr: 'جدة',
      nameEn: 'Jeddah',
    });
    const t2 = await till(c, 'T2', wh.id, walkIn);
    await t2.sync(
      t2.document(12, {
        total: '11.5',
        lines: [{ itemId: c.itemA, qty: '1', unitPrice: '10', taxCodeId: tax }],
      }),
    );
    await post(c, `/v1/pos/shifts/${t2.shift}/close`, { cash: '111.5' });

    const role = await post(c, '/v1/roles', {
      key: 'branch_reports',
      nameAr: 'تقارير',
      nameEn: 'Reports',
      permissions: ['pos.reports.view'],
    });
    const email = `jed-${randomUUID()}@example.com`;
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: jed.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);

    expect((await read(local, 'pos-daily')).rows).toMatchObject([{ tickets: 1, sales: '11.50' }]);
    expect((await read(local, 'pos-devices')).rows).toMatchObject([{ device: 'T2 Till T2' }]);
    for (const id of IDS) {
      const text = JSON.stringify((await read(local, id)).rows);
      expect(text, id).not.toContain('T1');
    }
    expect((await read(c.s, 'pos-daily')).rows).toMatchObject([{ tickets: 4, sales: '121.90' }]);

    const other = await company(`${DAY.slice(0, 4)}-01-01`);
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);
  });

  it('never lists the ingredients of a dish as goods sold at a loss', async () => {
    const { c, walkIn, tax } = await shop();
    const make = async (sku: string, isStocked: boolean) =>
      (
        await post(c, '/v1/inventory/items', {
          sku,
          nameAr: sku,
          nameEn: sku,
          baseUnit: 'pcs',
          isStocked,
          ...(isStocked ? {} : { salePrice: '20', saleTaxCodeId: tax }),
        })
      ).id;
    const [dish, tomato] = [await make('DISH', false), await make('TOMATO', true)];
    const stock = await post(c, '/v1/inventory/adjustments', {
      kind: 'adjustment',
      warehouseId: c.wh,
      date: DAY,
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: tomato, qty: '10', unitCost: '3' }],
    });
    await post(c, `/v1/inventory/adjustments/${stock.id}/post`);
    await post(c, '/v1/manufacturing/recipes', {
      itemId: dish,
      outputQty: '1',
      lines: [{ itemId: tomato, qty: '1' }],
    });
    const before = await read(c.s, 'pos-items');
    const t2 = await till(c, 'T2', c.wh, walkIn);
    const sold = await t2.sync(
      t2.document(12, {
        total: '23',
        lines: [{ itemId: dish, qty: '1', unitPrice: '20', taxCodeId: tax }],
      }),
    );
    expect(sold.map((r) => r.status)).toEqual(['posted']);
    const after = await read(c.s, 'pos-items');
    expect(after.rows.map((r) => r.sku).sort()).toEqual(['A', 'DISH', 'WRAP']);
    expect(after.totals.profit).toBe(before.totals.profit);
  });
});
