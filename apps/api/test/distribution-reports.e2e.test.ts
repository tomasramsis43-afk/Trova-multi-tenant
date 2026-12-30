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
const daysAgo = (n: number) => {
  const d = new Date(`${DAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};
const OLD = daysAgo(60);
const WEEKDAY = new Date(`${DAY}T00:00:00Z`).getUTCDay();
const RANGE = `from=${DAY}&to=${DAY}`;
const IDS = REPORTS.filter((r) => r.module === 'distribution').map((r) => r.id);
const NAMED = ['dist-no-sale', 'dist-quiet-customers'];

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = RANGE): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const ask = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };
const post = (c: Co, path: string, body: object = {}) => ask(c.s, path, body);

let seq = 0;

/** A rep with a member of their own, a route of today and its shops. */
async function rep(c: Co, name: string, branchId: string, shopNames: string[]) {
  const email = `dist-rep${++seq}@example.com`;
  const person = await member(c, email, ['branches.view', 'distribution.route.work']);
  const members = (await get(c.s, '/v1/distribution/members').expect(200)).body as {
    userId: string;
    login: string;
  }[];
  const userId = members.find((m) => m.login === email)!.userId;
  const { id } = await post(c, '/v1/distribution/reps', { name, userId, branchId });
  const shops: string[] = [];
  for (const shop of shopNames) {
    const code = `C-${++seq}`;
    shops.push(
      (await post(c, '/v1/sales/customers', { code, nameAr: shop, nameEn: shop, phone: '0501' }))
        .id,
    );
  }
  const route = await post(c, '/v1/distribution/routes', {
    name: `خط ${name}`,
    repId: id,
    weekdays: [WEEKDAY],
  });
  await send(c.s, 'put', `/v1/distribution/routes/${route.id}/stops`, {
    customerIds: shops,
  }).expect(200);
  return { id, person, shops };
}

/**
 * One working day: a van loaded directly and on request, a cash and a credit sale, a return, a
 * visit without a sale, collections with one reversed, and a settlement short of one piece.
 */
async function workingDay() {
  const first = new Date(`${daysAgo(90).slice(0, 7)}-01`).toISOString().slice(0, 10);
  const c = await company(first);
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'VAT15X',
    nameAr: 'ضريبة',
    nameEn: 'VAT',
    rate: '15',
    category: 'S',
  });
  const item = await post(c, '/v1/inventory/items', {
    sku: 'B',
    nameAr: 'عصير',
    nameEn: 'Juice',
    baseUnit: 'pcs',
    salePrice: '10',
    saleTaxCodeId: tax.id,
  });
  const opening = await post(c, '/v1/inventory/adjustments', {
    kind: 'opening',
    warehouseId: c.wh,
    date: OLD,
    offsetAccountId: c.acc['3101'],
    lines: [{ itemId: item.id, qty: '20', unitCost: '5' }],
  });
  await post(c, `/v1/inventory/adjustments/${opening.id}/post`);

  const sami = await rep(c, 'Sami', c.branch, ['محل نقدي', 'محل آجل', 'محل مغلق', 'محل قديم']);
  const [cashShop, creditShop, noSaleShop, oldShop] = sami.shops as [
    string,
    string,
    string,
    string,
  ];

  // Sold by the office long ago, with no rep's name on it.
  const old = await post(c, '/v1/sales/invoices', {
    customerId: oldShop,
    warehouseId: c.wh,
    date: OLD,
    lines: [{ itemId: item.id, qty: '1', unitPrice: '10', taxCodeId: tax.id }],
  });
  await post(c, `/v1/sales/invoices/${old.id}/post`);

  await post(c, '/v1/distribution/van-moves', {
    id: randomUUID(),
    repId: sami.id,
    direction: 'load',
    warehouseId: c.wh,
    lines: [{ itemId: item.id, qty: '10' }],
  });
  const asked = await ask(sami.person, '/v1/distribution/loads', {
    lines: [{ itemId: item.id, qty: '6' }],
  });
  await post(c, `/v1/distribution/loads/${asked.id}/approve`, {
    fromWarehouseId: c.wh,
    lines: [{ itemId: item.id, qty: '4' }],
  });
  const refused = await ask(sami.person, '/v1/distribution/loads', {
    lines: [{ itemId: item.id, qty: '2' }],
  });
  await post(c, `/v1/distribution/loads/${refused.id}/reject`);

  const push = async (op: object) => {
    const body = (
      await send(sami.person, 'post', '/v1/distribution/phone/ops', {
        ops: [{ id: randomUUID(), at: new Date().toISOString(), ...op }],
      }).expect(200)
    ).body as { results: { status: string }[] };
    expect(body.results[0]!.status).toBe('posted');
  };
  const sale = (customerId: string, paid: string) =>
    push({
      kind: 'sale',
      customerId,
      lines: [{ itemId: item.id, qty: '2', unitPrice: '10', taxCodeId: tax.id }],
      total: '23',
      paid,
    });
  await sale(creditShop, '0');
  await sale(cashShop, '23');
  const phone = (await get(sami.person, '/v1/distribution/phone').expect(200)).body as {
    customers: { id: string; invoices: { id: string }[] }[];
  };
  const collect = (customerId: string, amount: string) =>
    push({ kind: 'collect', customerId, amount });
  await collect(creditShop, '10');
  await collect(oldShop, '5');
  await collect(creditShop, '1');
  const receipts = (await get(c.s, '/v1/sales/receipts').expect(200)).body as
    { id: string; amount: string }[] | { items: { id: string; amount: string }[] };
  const mistake = (Array.isArray(receipts) ? receipts : receipts.items).find(
    (r) => Number(r.amount) === 1,
  )!;
  await post(c, `/v1/sales/receipts/${mistake.id}/reverse`, { date: DAY, reason: 'خطأ' });
  await push({
    kind: 'return',
    customerId: creditShop,
    invoiceId: phone.customers.find((x) => x.id === creditShop)!.invoices[0]!.id,
    lines: [{ invoiceLineNo: 1, qty: '1' }],
    reason: 'تالف',
  });
  await ask(sami.person, '/v1/distribution/visits', {
    customerId: noSaleShop,
    outcome: 'no_sale',
    note: 'لديه مخزون',
  });
  await post(c, '/v1/distribution/settlements', {
    id: randomUUID(),
    repId: sami.id,
    cashReceived: '35',
    accountId: c.acc['1101'],
    counts: [{ itemId: item.id, qty: '10' }],
    offsetAccountId: c.pick('expense'),
    note: 'ينقص قطعة',
  });
  return { c, sami, item: item.id };
}

describe('distribution reports', () => {
  it('reports one working day of a rep exactly', async () => {
    const { c } = await workingDay();
    const { s } = c;
    const activity = {
      rep: 'Sami',
      visits: 3,
      productive: 2,
      invoices: 2,
      sales: '40.00',
      returns: '10.00',
      netSales: '30.00',
      collected: '38.00',
    };

    const performance = await read(s, 'dist-performance');
    expect(performance.rows).toEqual([{ ...activity, strikeRate: '66.7', avgInvoice: '20.00' }]);
    expect(performance.figures).toEqual({ strikeRate: '66.7', avgInvoice: '20.00' });
    expect(performance.totals).toMatchObject({ visits: '3', netSales: '30', collected: '38' });
    expect((await read(s, 'dist-rep-days')).rows).toEqual([{ day: DAY, ...activity }]);

    const coverage = await read(s, 'dist-coverage');
    expect(coverage.rows).toEqual([
      {
        rep: 'Sami',
        route: 'خط Sami',
        weekday: String(WEEKDAY),
        stops: 4,
        days: 1,
        planned: 4,
        visited: 3,
        sold: 2,
        coverage: '75.0',
      },
    ]);
    expect(coverage.figures).toEqual({ coverage: '75.0' });

    expect((await read(s, 'dist-outcomes')).rows).toEqual([
      { rep: 'Sami', outcome: 'sold', visits: 2, share: '66.7', noted: 0 },
      { rep: 'Sami', outcome: 'no_sale', visits: 1, share: '33.3', noted: 1 },
    ]);
    expect((await read(s, 'dist-no-sale')).rows).toEqual([
      {
        day: DAY,
        rep: 'Sami',
        customer: 'محل مغلق',
        phone: '0501',
        outcome: 'no_sale',
        reason: null,
        note: 'لديه مخزون',
      },
    ]);

    // The shops that bought today are not quiet; the other two never bought, or not lately.
    const quiet = await read(s, 'dist-quiet-customers', '');
    expect(quiet.rows).toEqual([
      expect.objectContaining({
        customer: 'محل مغلق',
        lastVisit: DAY,
        sinceVisit: 0,
        lastPurchase: null,
        sincePurchase: null,
        open: '0.00',
      }),
      expect.objectContaining({
        customer: 'محل قديم',
        rep: 'Sami',
        lastVisit: null,
        lastPurchase: OLD,
        sincePurchase: 60,
        open: '6.50',
      }),
    ]);

    expect((await read(s, 'dist-items')).rows).toEqual([
      {
        rep: 'Sami',
        item: 'عصير',
        unit: 'pcs',
        sold: '4.0000',
        returned: '1.0000',
        sales: '40.00',
        returns: '10.00',
        netSales: '30.00',
      },
    ]);

    const collections = await read(s, 'dist-collections');
    expect(collections.rows).toEqual([
      {
        rep: 'Sami',
        receipts: 4,
        sameDay: '34.00',
        other: '5.00',
        back: '1.00',
        collected: '38.00',
        billed: '34.50',
        rate: '110.1',
        handed: '35.00',
      },
    ]);
    expect(collections.figures).toEqual({ rate: '110.1' });

    const settlements = await read(s, 'dist-settlements');
    expect(settlements.rows).toEqual([
      {
        day: DAY,
        rep: 'Sami',
        expected: '38.00',
        received: '35.00',
        remaining: '3.00',
        short: 1,
        over: 0,
        note: 'ينقص قطعة',
      },
    ]);
    expect((await read(s, 'dist-stock-differences')).rows).toEqual([
      {
        day: DAY,
        rep: 'Sami',
        item: 'عصير',
        lot: null,
        book: '11',
        counted: '10',
        difference: '-1',
      },
    ]);

    expect((await read(s, 'dist-loads')).rows).toEqual([
      {
        rep: 'Sami',
        item: 'عصير',
        unit: 'pcs',
        requests: 2,
        asked: '8.0000',
        loaded: '4.0000',
        short: '2.0000',
        rejected: '2.0000',
        waiting: '0',
        direct: '10.0000',
      },
    ]);
    const van = await read(s, 'dist-van-stock', '');
    expect(van.rows).toEqual([
      { rep: 'Sami', sku: 'B', item: 'عصير', unit: 'pcs', qty: '11.0000', value: '55.00' },
    ]);
    expect(van.totals).toEqual({ value: '55' });

    // A period before the day holds none of it.
    const before = `from=${daysAgo(10)}&to=${daysAgo(1)}`;
    for (const id of IDS.filter((x) => !['dist-van-stock', 'dist-quiet-customers'].includes(x))) {
      expect((await read(s, id, before)).rows, id).toEqual([]);
    }
  });

  it('opens each report only with its permissions, to its branch and its company', async () => {
    const { c, sami, item } = await workingDay();
    const second = await post(c, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const ali = await rep(c, 'Ali', second.id, ['محل جدة']);
    await post(c, '/v1/distribution/van-moves', {
      id: randomUUID(),
      repId: ali.id,
      direction: 'load',
      warehouseId: c.wh,
      lines: [{ itemId: item, qty: '2' }],
    });
    await ask(ali.person, '/v1/distribution/visits', {
      customerId: ali.shops[0],
      outcome: 'closed',
    });

    const ids = async (s: Sess) =>
      ((await get(s, '/v1/reports').expect(200)).body as { reports: { id: string }[] }).reports
        .map((r) => r.id)
        .filter((id) => id.startsWith('dist-'))
        .sort();
    expect(await ids(sami.person)).toEqual([]);
    for (const id of IDS) await get(sami.person, `/v1/reports/${id}?${RANGE}`).expect(403);

    const manager = await member(c, 'dist-manager@example.com', ['distribution.reports.view']);
    expect(await ids(manager)).toEqual(IDS.filter((id) => !NAMED.includes(id)).sort());
    for (const id of NAMED) await get(manager, `/v1/reports/${id}?${RANGE}`).expect(403);

    const role = await post(c, '/v1/roles', {
      key: 'r_dist_branch',
      nameAr: 'مشرف فرع',
      nameEn: 'Branch supervisor',
      permissions: ['distribution.reports.view', 'sales.customers.view'],
    });
    const email = 'dist-branch@example.com';
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);
    for (const id of IDS) {
      const { rows } = await read(local, id);
      for (const row of rows) expect(row.rep, id).toBe('Ali');
      await get(local, `/v1/reports/${id}?${RANGE}&branchId=${c.branch}`).expect(403);
    }
    expect((await read(local, 'dist-performance')).rows).toEqual([
      expect.objectContaining({ rep: 'Ali', visits: 1, productive: 0, netSales: '0.00' }),
    ]);
    expect((await read(local, 'dist-van-stock', '')).rows).toEqual([
      expect.objectContaining({ rep: 'Ali', qty: '2.0000' }),
    ]);
    expect((await read(local, 'dist-quiet-customers', '')).rows).toEqual([
      expect.objectContaining({ customer: 'محل جدة' }),
    ]);

    const other = await company();
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);
  });
});
