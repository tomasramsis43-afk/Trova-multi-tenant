import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, ownerOf, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const TODAY = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const weekday = () => new Date(`${TODAY()}T00:00:00Z`).getUTCDay();

async function customer(c: Co, n: number) {
  return (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: `C-${n}`,
      nameAr: `محل ${n}`,
      nameEn: `Shop ${n}`,
    }).expect(201)
  ).body.id as string;
}

let seq = 0;
async function setup() {
  const c = await company('2026-01-01');
  const email = `rep${++seq}@example.com`;
  const person = await member(c, email, ['branches.view', 'distribution.route.work']);
  const members = (await get(c.s, '/v1/distribution/members').expect(200)).body as {
    userId: string;
    login: string;
  }[];
  const userId = members.find((m) => m.login === email)!.userId;
  const rep = (
    await send(c.s, 'post', '/v1/distribution/reps', {
      name: 'Sami',
      userId,
      branchId: c.branch,
    }).expect(201)
  ).body.id as string;
  const shops = [await customer(c, 1), await customer(c, 2), await customer(c, 3)];
  const route = (
    await send(c.s, 'post', '/v1/distribution/routes', {
      name: 'North',
      repId: rep,
      weekdays: [weekday()],
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', `/v1/distribution/routes/${route}/stops`, {
    customerIds: [shops[1], shops[0]],
  }).expect(200);
  return { c, person, rep, route, shops };
}

const round = async (s: Sess, query = '') =>
  (await get(s, `/v1/distribution/round${query}`).expect(200)).body as {
    rep: { id: string } | null;
    stops: { customer: { id: string }; visit: { outcome: string; note: string | null } | null }[];
  };

describe('distribution: reps, routes and visits', () => {
  it('opens a van warehouse for every rep', async () => {
    const { c } = await setup();
    const reps = (await get(c.s, '/v1/distribution/reps').expect(200)).body;
    expect(reps[0].van.code).toBe('VAN-1');
    const warehouses = (await get(c.s, '/v1/inventory/warehouses').expect(200)).body;
    expect(warehouses.some((w: { code: string }) => w.code === 'VAN-1')).toBe(true);
    await send(c.s, 'post', '/v1/distribution/reps', { name: 'Sami', branchId: c.branch }).expect(
      409,
    );
  });

  it('gives the rep their day in route order and records what happened', async () => {
    const { c, person, rep, shops } = await setup();
    const day = await round(person);
    expect(day.rep!.id).toBe(rep);
    expect(day.stops.map((s) => s.customer.id)).toEqual([shops[1], shops[0]]);

    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[1],
      outcome: 'no_sale',
      reason: 'has_stock',
      note: 'عنده بضاعة',
      latitude: 24.7,
      longitude: 46.6,
    }).expect(201);
    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[1],
      outcome: 'closed',
    }).expect(201);
    expect((await round(person)).stops[0]!.visit).toMatchObject({
      outcome: 'closed',
      reason: null,
    });
    // Not on the rep's routes.
    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[2],
      outcome: 'visited',
    }).expect(403);

    const summary = (await get(c.s, '/v1/distribution/summary').expect(200)).body;
    expect(summary.reps).toEqual([{ id: rep, name: 'Sami', planned: 2, visited: 1, noSale: 1 }]);
  });

  it('keeps the rep to their own round and out of the setup', async () => {
    const { c, person, rep } = await setup();
    const other = (
      await send(c.s, 'post', '/v1/distribution/reps', { name: 'Ali', branchId: c.branch }).expect(
        201,
      )
    ).body.id as string;
    await get(person, `/v1/distribution/round?repId=${other}`).expect(403);
    await get(person, '/v1/distribution/reps').expect(403);
    await get(person, '/v1/distribution/customers').expect(403);
    await send(person, 'post', '/v1/distribution/routes', {
      name: 'x',
      repId: rep,
      weekdays: [1],
    }).expect(403);
  });

  it('keeps each company to its own reps and routes', async () => {
    const { route, rep, shops } = await setup();
    const b = await ownerOf(`other${seq}@example.com`, 'Other Co');
    await get(b.s, `/v1/distribution/routes/${route}`).expect(404);
    await send(b.s, 'patch', `/v1/distribution/reps/${rep}`, { name: 'z' }).expect(404);
    await send(b.s, 'put', `/v1/distribution/routes/${route}/stops`, {
      customerIds: [shops[0]],
    }).expect(404);
    expect((await get(b.s, '/v1/distribution/reps').expect(200)).body).toEqual([]);
  });

  it('renames the salesperson and van with the rep, and frees the old name', async () => {
    const { c, rep } = await setup();
    await send(c.s, 'patch', `/v1/distribution/reps/${rep}`, { name: 'Ali' }).expect(200);
    const reps = (await get(c.s, '/v1/distribution/reps').expect(200)).body;
    expect(reps[0].van.nameAr).toBe('سيارة Ali');
    await send(c.s, 'post', '/v1/distribution/reps', { name: 'Sami', branchId: c.branch }).expect(
      201,
    );
  });

  it('loads a van from a request and takes goods back, never more than it holds', async () => {
    const { c, person, rep } = await setup();
    const opening = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: c.wh,
        date: TODAY(),
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);

    const asked = (await get(person, '/v1/distribution/items').expect(200)).body;
    expect(asked[0].id).toBe(c.itemA);
    const load = (
      await send(person, 'post', '/v1/distribution/loads', {
        lines: [{ itemId: c.itemA, qty: '6' }],
      }).expect(201)
    ).body.id as string;
    await send(person, 'post', `/v1/distribution/loads/${load}/approve`, {
      fromWarehouseId: c.wh,
      lines: [{ itemId: c.itemA, qty: '6' }],
    }).expect(403);
    const approve = () =>
      send(c.s, 'post', `/v1/distribution/loads/${load}/approve`, {
        fromWarehouseId: c.wh,
        lines: [{ itemId: c.itemA, qty: '4' }],
      });
    await approve().expect(200);
    await approve().expect(409);
    const van = (await get(person, '/v1/distribution/van').expect(200)).body;
    expect(van.items).toMatchObject([{ itemId: c.itemA, qty: '4' }]);
    const loads = (await get(person, '/v1/distribution/loads').expect(200)).body;
    expect(loads[0]).toMatchObject({ status: 'loaded', lines: [{ qty: '6', qtyLoaded: '4' }] });

    const back = (qty: string, id: string) =>
      send(c.s, 'post', '/v1/distribution/van-moves', {
        id,
        repId: rep,
        direction: 'unload',
        warehouseId: c.wh,
        lines: [{ itemId: c.itemA, qty }],
      });
    await back('5', randomUUID()).expect(409);
    const id = randomUUID();
    await back('1', id).expect(200);
    await back('1', id).expect(200);
    const after = (await get(person, '/v1/distribution/van').expect(200)).body;
    expect(after.items).toMatchObject([{ qty: '3' }]);
    // A full return that is sent again answers the same instead of finding the van empty.
    const all = randomUUID();
    await back('3', all).expect(200);
    await back('3', all).expect(200);
  });
});

/** A van holding ten of an item that sells for 10 before 15% tax, and a second item. */
async function loadedVan() {
  const x = await setup();
  const { c, rep } = x;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = (
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'VAT15X',
      nameAr: 'ضريبة',
      nameEn: 'VAT',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const item = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'B',
      nameAr: 'B',
      nameEn: 'B',
      baseUnit: 'pcs',
      salePrice: '10',
      saleTaxCodeId: tax,
    }).expect(201)
  ).body.id as string;
  const opening = (
    await send(c.s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: c.wh,
      date: TODAY(),
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: item, qty: '20', unitCost: '5' }],
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
  await send(c.s, 'post', '/v1/distribution/van-moves', {
    id: randomUUID(),
    repId: rep,
    direction: 'load',
    warehouseId: c.wh,
    lines: [{ itemId: item, qty: '10' }],
  }).expect(200);
  return { ...x, item, tax };
}

type Snapshot = {
  items: { itemId: string; qty: string; unitPrice: string; taxCodeId: string }[];
  customers: {
    id: string;
    balance: string;
    visit: string | null;
    invoices: { id: string; lines: { lineNo: number; left: string }[] }[];
  }[];
};
const snapshot = async (s: Sess) =>
  (await get(s, '/v1/distribution/phone').expect(200)).body as Snapshot;
const push = async (s: Sess, ...ops: object[]) =>
  (await send(s, 'post', '/v1/distribution/phone/ops', { ops }).expect(200)).body.results as {
    id: string;
    status: string;
    errorCode: string | null;
    number: string | null;
  }[];

describe("distribution: the rep's phone", () => {
  const sale = (
    customerId: string,
    itemId: string,
    taxCodeId: string,
    paid: string,
    qty = '2',
  ) => ({
    id: randomUUID(),
    at: new Date().toISOString(),
    customerId,
    kind: 'sale',
    lines: [{ itemId, qty, unitPrice: '10', taxCodeId }],
    total: String(Number(qty) * 11.5),
    paid,
  });

  it('sells from the van, collects and takes back, once each however often it is sent', async () => {
    const { c, person, item, tax, shops } = await loadedVan();
    const before = await snapshot(person);
    expect(before.items).toMatchObject([
      { itemId: item, qty: '10', unitPrice: '10', taxCodeId: tax },
    ]);

    const credit = sale(shops[1]!, item, tax, '0');
    const cash = sale(shops[0]!, item, tax, '23');
    const first = await push(person, credit, cash);
    expect(first.map((r) => r.status)).toEqual(['posted', 'posted']);
    expect(await push(person, credit, cash)).toEqual(first);

    let now = await snapshot(person);
    expect(now.items[0]!.qty).toBe('6');
    const debtor = now.customers.find((x) => x.id === shops[1])!;
    expect(debtor).toMatchObject({ balance: '23', visit: 'sold' });
    expect(now.customers.find((x) => x.id === shops[0])!.balance).toBe('0');

    const collect = {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'collect',
      amount: '10',
    };
    expect((await push(person, collect))[0]!.status).toBe('posted');
    await push(person, collect);

    const back = {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'return',
      invoiceId: debtor.invoices[0]!.id,
      lines: [{ invoiceLineNo: 1, qty: '1' }],
      reason: 'تالف',
    };
    expect((await push(person, back))[0]!.status).toBe('posted');
    now = await snapshot(person);
    expect(now.items[0]!.qty).toBe('7');
    const after = now.customers.find((x) => x.id === shops[1])!;
    expect(after.balance).toBe('1.5');
    expect(after.invoices[0]!.lines[0]!.left).toBe('1');

    // The cash is in the rep's own account.
    const accounts = (await get(c.s, '/v1/accounting/accounts').expect(200)).body as {
      code: string;
    }[];
    expect(accounts.filter((a) => a.code === 'REP-1')).toHaveLength(1);
  });

  it('sends damaged returns to their own store and moves goods between vans', async () => {
    const { c, person, rep, item, tax, shops } = await loadedVan();
    await push(person, sale(shops[1]!, item, tax, '0'));
    const invoice = (await snapshot(person)).customers.find((x) => x.id === shops[1])!.invoices[0]!;
    const back = {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'return',
      invoiceId: invoice.id,
      lines: [{ invoiceLineNo: 1, qty: '1' }],
      reason: 'crushed',
      condition: 'damaged',
    };
    expect((await push(person, back))[0]!.status).toBe('posted');
    await push(person, back);
    // Ten loaded, two sold, the damaged one does not come back on sale.
    expect((await snapshot(person)).items[0]!.qty).toBe('8');
    const stores = (await get(c.s, '/v1/distribution/stores').expect(200)).body as {
      id: string;
      code: string;
      damaged: boolean;
    }[];
    const damaged = stores.at(-1)!;
    expect(damaged).toMatchObject({ code: 'DMG', damaged: true });
    await send(c.s, 'post', '/v1/distribution/van-moves', {
      id: randomUUID(),
      repId: rep,
      direction: 'load',
      warehouseId: damaged.id,
      lines: [{ itemId: item, qty: '1' }],
    }).expect(400);

    const other = (
      await send(c.s, 'post', '/v1/distribution/reps', { name: 'Ali', branchId: c.branch }).expect(
        201,
      )
    ).body.id as string;
    const swap = (qty: string, toRepId: string, id = randomUUID()) =>
      send(c.s, 'post', '/v1/distribution/van-swaps', {
        id,
        repId: rep,
        toRepId,
        lines: [{ itemId: item, qty }],
      });
    await swap('9', other).expect(409);
    await swap('1', rep).expect(400);
    await send(person, 'post', '/v1/distribution/van-swaps', {
      id: randomUUID(),
      repId: rep,
      toRepId: other,
      lines: [{ itemId: item, qty: '1' }],
    }).expect(403);
    const id = randomUUID();
    await swap('3', other, id).expect(200);
    await swap('3', other, id).expect(200);
    expect((await snapshot(person)).items[0]!.qty).toBe('5');
    const theirs = (await get(c.s, `/v1/distribution/van?repId=${other}`).expect(200)).body;
    expect(theirs.items).toMatchObject([{ itemId: item, qty: '3' }]);
  });

  it('answers a repeated move the same when it emptied the lot', async () => {
    const { c, rep } = await loadedVan();
    const other = (
      await send(c.s, 'post', '/v1/distribution/reps', { name: 'Ali', branchId: c.branch }).expect(
        201,
      )
    ).body.id as string;
    const milk = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'M',
        nameAr: 'M',
        nameEn: 'M',
        baseUnit: 'pcs',
        tracking: 'batch',
      }).expect(201)
    ).body.id as string;
    const opening = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: c.wh,
        date: TODAY(),
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: milk, qty: '2', unitCost: '5', lotCode: 'L1', expiryDate: '2030-01-01' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
    await send(c.s, 'post', '/v1/distribution/van-moves', {
      id: randomUUID(),
      repId: rep,
      direction: 'load',
      warehouseId: c.wh,
      lines: [{ itemId: milk, qty: '2', lotCode: 'L1' }],
    }).expect(200);
    const id = randomUUID();
    const swap = () =>
      send(c.s, 'post', '/v1/distribution/van-swaps', {
        id,
        repId: rep,
        toRepId: other,
        lines: [{ itemId: milk, qty: '2', lotCode: 'L1' }],
      });
    await swap().expect(200);
    await swap().expect(200);
  });

  it('keeps what it cannot accept for a supervisor, who retries or sets it aside', async () => {
    const { c, person, item, tax, shops } = await loadedVan();
    const oversold = sale(shops[1]!, item, tax, '0', '11');
    await send(c.s, 'patch', `/v1/inventory/items/${item}`, { salePrice: '12' }).expect(200);
    const stale = sale(shops[1]!, item, tax, '0');
    const offRoute = sale(shops[2]!, item, tax, '0');
    const results = await push(person, oversold, stale, offRoute);
    expect(results.map((r) => r.status)).toEqual(['refused', 'refused', 'refused']);
    expect(results[1]!.errorCode).toBe('PRICE_CHANGED');
    expect(results[2]!.errorCode).toBe('CUSTOMER_NOT_ON_ROUTE');

    await get(person, '/v1/distribution/ops').expect(403);
    const waiting = (await get(c.s, '/v1/distribution/ops').expect(200)).body;
    expect(waiting).toHaveLength(3);

    await send(person, 'post', `/v1/distribution/ops/${stale.id}/retry`).expect(403);
    const again = await send(c.s, 'post', `/v1/distribution/ops/${stale.id}/retry`).expect(200);
    expect(again.body.status).toBe('posted');
    await send(c.s, 'post', `/v1/distribution/ops/${stale.id}/retry`).expect(409);
    await send(c.s, 'post', `/v1/distribution/ops/${oversold.id}/retry`).expect(409);
    await send(c.s, 'post', `/v1/distribution/ops/${offRoute.id}/void`).expect(200);
    expect((await get(c.s, '/v1/distribution/ops').expect(200)).body).toHaveLength(1);
    // The phone asking again is told what became of it.
    expect((await push(person, stale))[0]!.status).toBe('posted');
  });

  it('records a visit made without a network, on the day it was made', async () => {
    const { person, shops } = await loadedVan();
    const visit = {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[0],
      kind: 'visit',
      outcome: 'no_sale',
    };
    expect((await push(person, visit))[0]!.status).toBe('posted');
    expect((await snapshot(person)).customers.find((x) => x.id === shops[0])!.visit).toBe(
      'no_sale',
    );
  });

  it('takes a fully paid sale past a credit limit, and one bad operation alone is refused', async () => {
    const { c, person, item, tax, shops } = await loadedVan();
    await send(c.s, 'patch', `/v1/sales/customers/${shops[1]}`, { creditLimit: '1' }).expect(200);
    const results = await push(
      person,
      sale(shops[1]!, item, tax, '23'),
      sale(shops[1]!, item, tax, '0'),
      { id: randomUUID(), kind: 'sale' },
    );
    expect(results.map((r) => [r.status, r.errorCode])).toEqual([
      ['posted', null],
      ['refused', 'CREDIT_LIMIT_EXCEEDED'],
      ['refused', 'VALIDATION_FAILED'],
    ]);
    const waiting = (await get(c.s, '/v1/distribution/ops').expect(200)).body;
    expect(waiting[0].lines).toMatchObject([{ qty: '2', unitPrice: '10', current: '10' }]);
  });

  it('is only for a rep, and never shows another rep their invoices', async () => {
    const { c, item, tax, shops } = await loadedVan();
    await get(c.s, '/v1/distribution/phone').expect(403);
    await send(c.s, 'post', '/v1/distribution/phone/ops', {
      ops: [sale(shops[1]!, item, tax, '0')],
    }).expect(403);
  });
});

describe('distribution: the end of the day', () => {
  it('takes the cash over once, and opens a count only for what differs', async () => {
    const { c, person, rep, item, tax, shops } = await loadedVan();
    await push(person, {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'sale',
      lines: [{ itemId: item, qty: '2', unitPrice: '10', taxCodeId: tax }],
      total: '23',
      paid: '23',
    });
    const day = async () =>
      (await get(c.s, `/v1/distribution/settlements/${rep}/day`).expect(200)).body;
    const before = await day();
    expect(before).toMatchObject({
      cashExpected: '23',
      salesTotal: '23',
      collected: '23',
      planned: 2,
      stock: [{ itemId: item, qty: '8' }],
    });
    await get(person, `/v1/distribution/settlements/${rep}/day`).expect(403);

    const body = {
      id: randomUUID(),
      repId: rep,
      cashReceived: '20',
      accountId: c.acc['1101'],
      counts: [{ itemId: item, qty: '7' }],
    };
    // More than was collected, or a difference with nowhere to book it, saves nothing.
    await send(c.s, 'post', '/v1/distribution/settlements', {
      ...body,
      cashReceived: '24',
    }).expect(409);
    await send(c.s, 'post', '/v1/distribution/settlements', body).expect(400);
    expect((await day()).cashExpected).toBe('23');
    const full = { ...body, offsetAccountId: c.pick('expense') };
    await send(c.s, 'post', '/v1/distribution/settlements', full).expect(201);
    await send(c.s, 'post', '/v1/distribution/settlements', full).expect(201);
    await send(c.s, 'post', '/v1/distribution/settlements', {
      ...full,
      counts: [{ itemId: item, qty: '5' }],
    }).expect(409);
    const after = await day();
    // What was not handed over stays owed by the rep.
    expect(after.cashExpected).toBe('3');
    expect(after.history).toMatchObject([
      { cashReceived: '20', differences: [{ book: '8', counted: '7' }] },
    ]);
    const counts = (await get(c.s, '/v1/inventory/counts').expect(200)).body;
    expect(counts).toHaveLength(1);
    // The van's stock waits for whoever completes the count.
    expect(after.stock[0].qty).toBe('8');
    // Once completed, its difference waits to be posted; counting again would book it twice.
    await send(c.s, 'post', `/v1/inventory/counts/${counts[0].id}/complete`).expect(200);
    await send(c.s, 'post', '/v1/distribution/settlements', {
      ...full,
      id: randomUUID(),
      cashReceived: '0',
    }).expect(409);
    // A count that misses a line on the van is refused.
    await send(c.s, 'post', '/v1/distribution/settlements', {
      id: randomUUID(),
      repId: rep,
      cashReceived: '0',
      counts: [],
    }).expect(409);
  });
});

describe('distribution: offers on the phone', () => {
  it('sells with the company offer and refuses any other discount', async () => {
    const { c, person, rep, item, tax, shops } = await loadedVan();
    await send(c.s, 'post', '/v1/sales/offers', {
      itemId: item,
      name: 'عشرة في المية',
      kind: 'percent',
      minQty: '2',
      percent: '10',
      startsOn: '2020-01-01',
    }).expect(201);
    await get(person, '/v1/sales/offers').expect(403);
    const snapshot = (await get(person, '/v1/distribution/phone').expect(200)).body;
    expect(snapshot.items[0].offers).toMatchObject([{ kind: 'percent', percent: '10' }]);
    const sale = (discount: string | undefined, total: string) => ({
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'sale',
      lines: [
        {
          itemId: item,
          qty: '2',
          unitPrice: '10',
          taxCodeId: tax,
          ...(discount ? { discount } : {}),
        },
      ],
      total,
      paid: total,
    });
    expect((await push(person, sale('10', '11.5')))[0]).toMatchObject({
      status: 'refused',
      errorCode: 'OFFER_CHANGED',
    });
    expect((await push(person, sale('2', '20.7')))[0]).toMatchObject({ status: 'posted' });
    expect(rep).toBeTruthy();
  });
});

describe('commissions', () => {
  it('pays on sales, collections and above the target, once per finished month', async () => {
    const { c, person, rep, item, tax, shops } = await loadedVan();
    await push(person, {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'sale',
      lines: [{ itemId: item, qty: '5', unitPrice: '10', taxCodeId: tax }],
      total: '57.5',
      paid: '23',
    });
    const thisMonth = new Date().toISOString().slice(0, 7);
    const salesperson = (await get(c.s, `/v1/sales/commissions?month=${thisMonth}`).expect(200))
      .body.rows[0].id;
    expect(rep).toBeTruthy();
    await send(c.s, 'put', `/v1/sales/commissions/plans/${salesperson}`, {
      salesPercent: '10',
      collectPercent: '5',
      target: '40',
      overPercent: '20',
    }).expect(200);
    const month = new Date().toISOString().slice(0, 7);
    const report = (await get(c.s, `/v1/sales/commissions?month=${month}`).expect(200)).body;
    const row = report.rows.find((r: { id: string }) => r.id === salesperson);
    // 10% of 50, 5% of 23 and 20% of the 10 above the target.
    expect(row.figures).toMatchObject({ sales: '50', collected: '23' });
    expect(Number(row.figures.overPart)).toBe(2);
    expect(Number(row.figures.amount)).toBe(8.15);
    await get(person, `/v1/sales/commissions?month=${month}`).expect(403);
    const body = {
      salespersonId: salesperson,
      month,
      amount: row.figures.amount,
      expenseAccountId: c.pick('expense'),
      payableAccountId: c.pick('liability'),
    };
    // The month is still running.
    await send(c.s, 'post', '/v1/sales/commissions/approve', body).expect(409);
    const past = { ...body, month: '2020-01' };
    await send(c.s, 'post', '/v1/sales/commissions/approve', past).expect(409);

    // A finished month, with one invoice of a service, is approved once and booked.
    const d = new Date();
    d.setUTCDate(0);
    const before = d.toISOString().slice(0, 10);
    const service = await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'SRV-1',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'PCE',
      isStocked: false,
    }).expect(201);
    const warehouses = (await get(c.s, '/v1/inventory/warehouses').expect(200)).body;
    const invoice = await send(c.s, 'post', '/v1/sales/invoices', {
      customerId: shops[0],
      warehouseId: warehouses[0].id,
      salespersonId: salesperson,
      date: before,
      lines: [{ itemId: service.body.id, qty: '1', unitPrice: '100', taxCodeId: tax }],
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/invoices/${invoice.body.id}/post`).expect(200);
    const closed = { ...body, month: before.slice(0, 7), amount: '22.00' };
    // An account of the wrong kind is refused whatever the screen offers.
    await send(c.s, 'post', '/v1/sales/commissions/approve', {
      ...closed,
      payableAccountId: c.acc['1101'],
    }).expect(400);
    await send(c.s, 'post', '/v1/sales/commissions/approve', closed).expect(201);
    await send(c.s, 'post', '/v1/sales/commissions/approve', closed).expect(409);
    const after = (
      await get(c.s, `/v1/sales/commissions?month=${closed.month}`).expect(200)
    ).body.rows.find((r: { id: string }) => r.id === salesperson);
    // 10% of 100 and 20% of the 60 above the target.
    expect(after).toMatchObject({ approved: true, figures: { sales: '100' } });
    expect(Number(after.figures.amount)).toBe(22);
    // An invoice dated in the approved month, entered after it, is paid with the next one.
    const late = await send(c.s, 'post', '/v1/sales/invoices', {
      customerId: shops[0],
      warehouseId: warehouses[0].id,
      salespersonId: salesperson,
      date: before,
      lines: [{ itemId: service.body.id, qty: '1', unitPrice: '30', taxCodeId: tax }],
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/invoices/${late.body.id}/post`).expect(200);
    const next = (
      await get(c.s, `/v1/sales/commissions?month=${thisMonth}`).expect(200)
    ).body.rows.find((r: { id: string }) => r.id === salesperson);
    expect(Number(next.figures.earlierSales)).toBe(30);
  });
});

describe('distribution: in the field', () => {
  const month = () => TODAY().slice(0, 7);

  it('keeps areas and tells what was covered in them', async () => {
    const { c, person, shops } = await setup();
    const area = (await send(c.s, 'post', '/v1/distribution/areas', { name: 'North' }).expect(201))
      .body.id as string;
    await send(c.s, 'post', '/v1/distribution/areas', { name: 'North' }).expect(409);
    await send(c.s, 'put', `/v1/distribution/areas/${area}/customers`, {
      customerIds: [shops[0], shops[2]],
    }).expect(200);
    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[0],
      outcome: 'visited',
    }).expect(201);
    const report = (await get(c.s, `/v1/distribution/coverage?month=${month()}`).expect(200)).body;
    expect(report.areas).toEqual([
      { id: area, name: 'North', customers: 2, onRoute: 1, visited: 1, bought: 0 },
      { id: null, name: null, customers: 1, onRoute: 1, visited: 0, bought: 0 },
    ]);
    expect(report.uncovered.map((x: { id: string }) => x.id)).toEqual([shops[2]]);
    await send(person, 'post', '/v1/distribution/areas', { name: 'x' }).expect(403);
    const other = await ownerOf(`field${++seq}@example.com`, 'Field Co');
    await get(other.s, `/v1/distribution/areas/${area}/customers`).expect(404);
    await send(c.s, 'delete', `/v1/distribution/areas/${area}`).expect(200);
  });

  it('measures visit and item targets against what was done', async () => {
    const { c, person, rep, item, tax, shops } = await loadedVan();
    await send(c.s, 'put', `/v1/distribution/reps/${rep}/target`, {
      visits: 20,
      items: [{ itemId: item, qty: '50' }],
    }).expect(200);
    await push(person, {
      id: randomUUID(),
      at: new Date().toISOString(),
      customerId: shops[1],
      kind: 'sale',
      lines: [{ itemId: item, qty: '3', unitPrice: '10', taxCodeId: tax }],
      total: '34.5',
      paid: '0',
    });
    const got = (await get(c.s, `/v1/distribution/targets?month=${month()}`).expect(200)).body;
    expect(got.reps).toMatchObject([
      { visits: { target: 20, done: 1 }, items: [{ itemId: item, target: '50', sold: '3' }] },
    ]);
    await send(person, 'put', `/v1/distribution/reps/${rep}/target`, {
      visits: 1,
      items: [],
    }).expect(403);
  });

  it('places the company fridges at customers and keeps their history', async () => {
    const { c, person, shops } = await setup();
    const asset = (
      await send(c.s, 'post', '/v1/distribution/assets', { code: 'F1', kind: 'fridge' }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', '/v1/distribution/assets', { code: 'F1', kind: 'stand' }).expect(409);
    const move = (body: object) => send(c.s, 'post', `/v1/distribution/assets/${asset}/move`, body);
    await move({ customerId: shops[0] }).expect(200);
    await move({ customerId: shops[0] }).expect(409);
    const phone = (await get(person, '/v1/distribution/phone').expect(200)).body;
    expect(phone.customers.find((x: { id: string }) => x.id === shops[0]).assets).toMatchObject([
      { code: 'F1', kind: 'fridge' },
    ]);
    await move({ customerId: null, retire: true }).expect(200);
    await move({ customerId: shops[1] }).expect(409);
    const list = (await get(c.s, '/v1/distribution/assets').expect(200)).body;
    expect(list[0]).toMatchObject({ isActive: false, customer: null });
    expect(list[0].moves).toHaveLength(2);
  });
});
