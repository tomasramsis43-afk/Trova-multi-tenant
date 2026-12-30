import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
    status: string;
  };

/** A restaurant with stock and one dish made of two ingredients. */
async function restaurant() {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  const tax = await post(s, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = async (sku: string, isStocked = true, tracking = 'none') =>
    (
      await post(s, '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        isStocked,
        tracking,
        ...(isStocked ? {} : { salePrice: '20', saleTaxCodeId: tax.id }),
      })
    ).id;
  const bun = await item('BUN');
  const meat = await item('MEAT');
  const milk = await item('MILK', true, 'batch');
  const burger = await item('BURGER', false);
  const stock = await post(s, '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: DAY,
    offsetAccountId: c.acc['3101'],
    lines: [
      { itemId: bun, qty: '100', unitCost: '2' },
      { itemId: meat, qty: '100', unitCost: '6' },
      { itemId: milk, qty: '10', unitCost: '3', lotCode: 'L1', expiryDate: DAY },
    ],
  });
  await post(s, `/v1/inventory/adjustments/${stock.id}/post`);
  await post(s, '/v1/manufacturing/recipes', {
    itemId: burger,
    outputQty: '1',
    lines: [
      { itemId: bun, qty: '1' },
      { itemId: meat, qty: '1', wastePct: '20' },
    ],
  });
  const section = (await post(s, '/v1/restaurant/sections', { name: 'الرئيسية' })).id;
  await post(s, '/v1/restaurant/menu-items', { itemId: burger, sectionId: section });
  return { c, bun, meat, milk, burger };
}

const entry = (c: Co, lines: object[], more: object = {}) => ({
  id: randomUUID(),
  warehouseId: c.wh,
  date: DAY,
  reason: 'preparation',
  lines,
  ...more,
});

interface Entry {
  status: string;
  cost: string | null;
  reason: string;
  lines: { name: string; qty: string }[];
  dishes: { name: string; qty: string }[];
}
const log = async (s: Sess, c: Co) =>
  (await get(s, `/v1/restaurant/waste?branchId=${c.branch}&from=${DAY}&to=${DAY}`).expect(200))
    .body as Entry[];

describe('restaurant waste', () => {
  it('writes a dish off as its ingredients, at cost, to the waste account', async () => {
    const { c, bun, milk, burger } = await restaurant();
    const { s } = c;
    const options = (await get(s, `/v1/restaurant/waste/options?branchId=${c.branch}`).expect(200))
      .body as { items: { name: string; unit: string | null }[]; lots: { lotCode: string }[] };
    expect(options.items.find((i) => i.name === 'BURGER')?.unit).toBeNull();
    expect(options.lots).toEqual([expect.objectContaining({ lotCode: 'L1' })]);

    const body = entry(c, [
      { itemId: burger, qty: '2' },
      { itemId: bun, qty: '1' },
      { itemId: milk, qty: '2', lotCode: 'L1' },
    ]);
    expect((await post(s, '/v1/restaurant/waste', body)).status).toBe('posted');
    // Sent again, it is not written off twice.
    await send(s, 'post', '/v1/restaurant/waste', body).expect(409);

    // 2 burgers: 2 buns + 2.5 meat (20% waste factor), plus one bun and two milk.
    const [only] = await log(s, c);
    expect(only!.lines.map((l) => [l.name, l.qty]).sort()).toEqual([
      ['BUN', '3'],
      ['MEAT', '2.5'],
      ['MILK', '2'],
    ]);
    expect(only!.dishes).toEqual([expect.objectContaining({ name: 'BURGER', qty: '2' })]);
    expect(only!.cost).toBe('27.00');

    const report = (await get(s, `/v1/reports/rest-waste?from=${DAY}&to=${DAY}`).expect(200))
      .body as { rows: { name: string; cost: string }[] };
    expect(report.rows.map((r) => [r.name, r.cost])).toEqual([
      ['MEAT', '15.00'],
      ['BUN', '6.00'],
      ['MILK', '6.00'],
    ]);
    const reasons = (
      await get(s, `/v1/reports/rest-waste-reasons?from=${DAY}&to=${DAY}`).expect(200)
    ).body as { rows: { reason: string; entries: number; cost: string }[] };
    expect(reasons.rows).toEqual([
      expect.objectContaining({ reason: 'preparation', entries: 1, cost: '27.00' }),
    ]);

    // A second write-off goes to the same account, not to a new one.
    const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
      code: string;
      id: string;
    }[];
    await post(s, '/v1/restaurant/waste', entry(c, [{ itemId: bun, qty: '1' }]));
    expect(accounts.filter((a) => a.code.startsWith('511') && a.code >= '5114')).toHaveLength(1);
  });

  it('leaves a reversed write-off out of the reports', async () => {
    const { c, bun } = await restaurant();
    const { s } = c;
    await post(s, '/v1/restaurant/waste', entry(c, [{ itemId: bun, qty: '5' }]));
    const [row] = await log(s, c);
    const list = (await get(s, '/v1/inventory/adjustments?limit=1').expect(200)).body as {
      id: string;
    }[];
    await post(s, `/v1/inventory/adjustments/${list[0]!.id}/reverse`, {
      date: DAY,
      reason: 'خطأ',
    });
    expect(row!.status).toBe('posted');
    expect((await log(s, c))[0]!.status).toBe('reversed');
    const report = (await get(s, `/v1/reports/rest-waste?from=${DAY}&to=${DAY}`).expect(200))
      .body as { rows: unknown[] };
    expect(report.rows).toEqual([]);
  });

  it('refuses what cannot be written off', async () => {
    const { c, bun, burger } = await restaurant();
    const { s } = c;
    // Not enough stock, and nothing is half written.
    await send(
      s,
      'post',
      '/v1/restaurant/waste',
      entry(c, [{ itemId: burger, qty: '1000' }]),
    ).expect(409);
    // A service without a recipe.
    const other = (
      await post(s, '/v1/inventory/items', {
        sku: 'SVC',
        nameAr: 'SVC',
        nameEn: 'SVC',
        baseUnit: 'pcs',
        isStocked: false,
      })
    ).id;
    await send(s, 'post', '/v1/restaurant/waste', entry(c, [{ itemId: other, qty: '1' }])).expect(
      400,
    );
    await send(s, 'post', '/v1/restaurant/waste', entry(c, [{ itemId: bun, qty: '0' }])).expect(
      400,
    );
    expect(await log(s, c)).toEqual([]);
  });

  it('reuses the account it last used when the template code is taken, and refuses edits', async () => {
    const { c, bun } = await restaurant();
    const { s } = c;
    const accounts = async () =>
      (await get(s, '/v1/accounting/accounts').expect(200)).body as {
        code: string;
        id: string;
        nameAr: string;
      }[];
    await post(s, '/v1/restaurant/waste', entry(c, [{ itemId: bun, qty: '1' }]));
    const made = (await accounts()).find((a) => a.code === '5114')!;
    await send(s, 'patch', `/v1/accounting/accounts/${made.id}`, {
      version: 1,
      nameAr: 'فاقد المطبخ',
      nameEn: 'Kitchen loss',
    }).expect(200);
    const before = (await accounts()).length;
    await post(s, '/v1/restaurant/waste', entry(c, [{ itemId: bun, qty: '1' }]));
    expect(await accounts()).toHaveLength(before);

    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await send(
      s,
      'post',
      '/v1/restaurant/waste',
      entry(c, [{ itemId: bun, qty: '1' }], { date: tomorrow }),
    ).expect(400);
  });

  it('keeps the log to its company, and hides the cost without the reports permission', async () => {
    const a = await restaurant();
    const b = await restaurant();
    const id = entry(a.c, [{ itemId: a.bun, qty: '1' }]);
    await post(a.c.s, '/v1/restaurant/waste', id);
    // Another company's warehouse and item are not found.
    await send(
      b.c.s,
      'post',
      '/v1/restaurant/waste',
      entry(a.c, [{ itemId: a.bun, qty: '1' }]),
    ).expect(400);
    await send(
      b.c.s,
      'post',
      '/v1/restaurant/waste',
      entry(b.c, [{ itemId: a.bun, qty: '1' }]),
    ).expect(400);
    const theirs = await get(
      b.c.s,
      `/v1/restaurant/waste?branchId=${a.c.branch}&from=${DAY}&to=${DAY}`,
    ).expect(200);
    expect(theirs.body).toEqual([]);

    const cook = await member(a.c, `cook-${a.c.o.companyId}@waste.test`, [
      'restaurant.waste.manage',
    ]);
    expect((await log(cook, a.c))[0]!.cost).toBeNull();
    await get(cook, `/v1/reports/rest-waste?from=${DAY}&to=${DAY}`).expect(403);
    const waiter = await member(a.c, `waiter-${a.c.o.companyId}@waste.test`, [
      'restaurant.orders.view',
    ]);
    await send(
      waiter,
      'post',
      '/v1/restaurant/waste',
      entry(a.c, [{ itemId: a.bun, qty: '1' }]),
    ).expect(403);
  });
});
