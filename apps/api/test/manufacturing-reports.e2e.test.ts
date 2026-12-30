import { describe, expect, it } from 'vitest';
import { MANUFACTURING_REPORTS } from '../src/reports/manufacturing.js';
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

const dayAt = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    Date.now() + offset * 86_400_000,
  );
const DAY = dayAt(0);
const BEFORE = dayAt(-1);
const RANGE = `from=${BEFORE}&to=${DAY}`;

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = RANGE): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (s: Sess, path: string, body: object = {}) =>
  (
    await send(s, 'post', path, body).expect((r) =>
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300),
    )
  ).body as {
    id: string;
  };

/** Numbers by value, whatever their trailing zeros. */
const plain = (rows: Answer['rows']) =>
  rows.map((r) =>
    Object.fromEntries(
      Object.entries(r)
        .filter(([k]) => k !== 'id')
        .map(([k, v]) => [k, typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]),
    ),
  );

/** A company with stock dated `stockDay` and a cake made in the oven, then in each of `more`. */
async function shop(stockDay: string, more: string[] = []) {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  await post(s, '/v1/manufacturing/settings/suggested');
  const item = async (sku: string) =>
    (await post(s, '/v1/inventory/items', { sku, nameAr: sku, nameEn: sku, baseUnit: 'pcs' })).id;
  const flour = await item('FLOUR');
  const sugar = await item('SUGAR');
  const cake = await item('CAKE');
  const crumbs = await item('CRUMBS');
  const stock = await post(s, '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: stockDay,
    offsetAccountId: c.acc['3101'],
    lines: [
      { itemId: flour, qty: '100', unitCost: '2' },
      { itemId: sugar, qty: '50', unitCost: '4' },
    ],
  });
  await post(s, `/v1/inventory/adjustments/${stock.id}/post`);
  const centre = async (name: string) =>
    (await post(s, '/v1/manufacturing/settings/work-centres', { name, hourlyCost: '60' })).id;
  const steps = [{ name: 'bake', workCentreId: await centre('Oven'), minutes: '30' }];
  for (const name of more) {
    steps.push({ name, workCentreId: await centre(name), minutes: '10' });
  }
  await post(s, '/v1/manufacturing/recipes', {
    itemId: cake,
    outputQty: '10',
    overheadCost: '10',
    lines: [
      { itemId: flour, qty: '5' },
      { itemId: sugar, qty: '2' },
    ],
    steps,
    byProducts: [{ itemId: crumbs, qty: '2', unitValue: '1.5' }],
  });
  const plan = async (plannedQty: string, plannedDate = DAY) =>
    (
      await post(s, '/v1/manufacturing/orders', {
        itemId: cake,
        plannedQty,
        warehouseId: c.wh,
        plannedDate,
      })
    ).id;
  const act = (id: string, step: string, body: object = {}) =>
    post(s, `/v1/manufacturing/orders/${id}/${step}`, body);
  const used = (f: string, g: string) => [
    { itemId: flour, qty: f },
    { itemId: sugar, qty: g },
  ];
  return { c, plan, act, used };
}

/**
 * One day of a bakery: an order finished with scrap, one finished and reversed, one still planned
 * since yesterday, one cancelled and one made in part.
 */
async function bakery() {
  const { c, plan, act, used } = await shop(DAY);

  const made = await plan('10');
  await act(made, 'start', { date: DAY, materials: used('5', '2') });
  await act(made, 'finish', {
    date: DAY,
    materials: used('6', '2'),
    outputs: [{ qty: '9' }],
    scrapQty: '1',
    steps: [{ no: 1, minutes: '45' }],
  });
  const undone = await plan('20');
  await act(undone, 'finish', { date: DAY, materials: used('10', '4'), outputs: [{ qty: '20' }] });
  await act(undone, 'reverse', { date: DAY, reason: 'خطأ', expectedNo: 1 });
  await plan('10', BEFORE);
  const cancelled = await plan('10');
  await act(cancelled, 'cancel', { reason: 'x' });
  const partly = await plan('10', BEFORE);
  await act(partly, 'start', { date: DAY, materials: used('5', '2') });
  await act(partly, 'finish', {
    date: DAY,
    materials: [],
    outputs: [{ qty: '4' }],
    partial: true,
    expectedNo: 0,
  });
  return { c };
}

describe('manufacturing reports', () => {
  it('adds up one day of production, for those allowed and no others', async () => {
    const { c } = await bakery();
    const { s } = c;

    expect(plain((await read(s, 'mfg-daily')).rows)).toEqual([
      {
        day: DAY,
        sku: 'CAKE',
        product: 'CAKE',
        unit: 'pcs',
        batches: 3,
        reversals: 1,
        qty: 13,
        scrap: 1,
      },
    ]);
    expect(plain((await read(s, 'mfg-yield')).rows)).toEqual([
      {
        sku: 'CAKE',
        product: 'CAKE',
        unit: 'pcs',
        orders: 1,
        planned: 10,
        qty: 9,
        scrap: 1,
        // Both finished orders count, the one reversed later included: (20 + 9) of (20 + 10).
        yield: 96.7,
        achieved: 96.7,
      },
    ]);
    const orders = (await read(s, 'mfg-orders')).rows;
    expect(
      orders.map((r) => [r.day, r.status, Number(r.planned), Number(r.qty), r.lateDays]),
    ).toEqual([
      [BEFORE, 'planned', 10, 0, 1],
      [BEFORE, 'in_progress', 10, 4, 1],
      [DAY, 'done', 10, 9, 0],
      [DAY, 'reversed', 20, 0, null],
      [DAY, 'cancelled', 10, 0, null],
    ]);
    const late = (await read(s, 'mfg-late', '')).rows;
    expect(late.map((r) => [r.status, Number(r.remaining), r.lateDays])).toEqual([
      ['planned', 10, 1],
      ['in_progress', 6, 1],
    ]);
    // 9 cakes of 10 should have taken nine tenths of what was planned. The rate is over both
    // finished orders, the one reversed later included.
    expect(plain((await read(s, 'mfg-materials')).rows)).toEqual([
      {
        sku: 'FLOUR',
        material: 'FLOUR',
        unit: 'pcs',
        orders: 1,
        planned: 5,
        expected: 4.5,
        actual: 6,
        variance: 1.5,
        variancePct: 10.3,
      },
      {
        sku: 'SUGAR',
        material: 'SUGAR',
        unit: 'pcs',
        orders: 1,
        planned: 2,
        expected: 1.8,
        actual: 2,
        variance: 0.2,
        variancePct: 3.4,
      },
    ]);
    expect(plain((await read(s, 'mfg-work-centres')).rows)).toEqual([
      // Nine of ten: 27 minutes. The rate adds the 60 of the order reversed later.
      { centre: 'Oven', steps: 1, planned: 27, actual: 45, difference: 18, efficiency: 82.9 },
    ]);
    // Thirty minutes of the planned order and six tenths of thirty of the one in part.
    const load = await read(s, 'mfg-load', '');
    expect(load.figures).toEqual({ orders: 2 });
    expect(load.rows).toEqual([
      { centre: 'Oven', orders: 2, steps: 2, planned: 48, overdue: 48, earliest: BEFORE },
    ]);
    const by = await read(s, 'mfg-by-products');
    expect(plain(by.rows)).toEqual([
      { sku: 'CRUMBS', product: 'CRUMBS', unit: 'pcs', qty: 2, value: 3 },
    ]);
    // Order one: 20 of materials, 45 of time, 10 overhead, less 3 of crumbs. The part: 7.2+12+4.
    const unit = await read(s, 'mfg-unit-cost');
    expect(plain(unit.rows)).toEqual([
      {
        sku: 'CAKE',
        product: 'CAKE',
        unit: 'pcs',
        qty: 13,
        material: 27.2,
        labour: 57,
        overhead: 14,
        byProducts: 3,
        cost: 95.2,
        // Over both finished runs and the one reversed later, not over what is left.
        unitCost: 6.2182,
      },
    ]);
    expect(Number(unit.totals.cost)).toBe(95.2);
    const costs = await read(s, 'mfg-order-costs');
    expect(
      costs.rows.map((r) => [Number(r.qty), Number(r.cost), r.unitCost && Number(r.unitCost)]),
    ).toEqual([
      [9, 72, 8],
      // Reversed the same day: nothing left, at what the run cost each.
      [0, 0, 5.5],
      [4, 23.2, 5.8],
    ]);
    expect(Number(costs.totals.material)).toBe(27.2);

    // Quantities alone for one who may not see costs, nothing for one who may see neither.
    const costly = ['mfg-subcontract', 'mfg-by-products', 'mfg-unit-cost', 'mfg-order-costs'];
    const planner = await member(c, 'planner@mfg-reports.test', ['manufacturing.orders.view']);
    const clerk = await member(c, 'clerk@mfg-reports.test', ['manufacturing.recipes.view']);
    for (const r of MANUFACTURING_REPORTS) {
      await get(planner, `/v1/reports/${r.id}?${RANGE}`).expect(costly.includes(r.id) ? 403 : 200);
      await get(clerk, `/v1/reports/${r.id}?${RANGE}`).expect(403);
    }

    // Someone of another branch sees none of this one, and neither does another company.
    const other = await post(s, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const role = await post(s, '/v1/roles', {
      key: 'r_branch',
      nameAr: 'دور',
      nameEn: 'Role',
      permissions: ['manufacturing.orders.view', 'manufacturing.costs.view'],
    });
    await post(s, '/v1/invitations', {
      email: 'jed@mfg-reports.test',
      roleId: role.id,
      scopeType: 'branch',
      scopeId: other.id,
    });
    const token = tokenFromLastMail('jed@mfg-reports.test');
    const there = await signUpAndIn('jed@mfg-reports.test');
    await post(there, '/v1/invitations/accept', { token });
    const stranger = (await company(`${DAY.slice(0, 4)}-01-01`)).s;
    for (const r of MANUFACTURING_REPORTS) {
      expect((await read(there, r.id)).rows, r.id).toEqual([]);
      expect((await read(stranger, r.id)).rows, r.id).toEqual([]);
      await get(there, `/v1/reports/${r.id}?${RANGE}&branchId=${c.branch}`).expect(403);
    }
  });

  it('keeps ratios to what was made, whatever is reversed afterwards', async () => {
    const { c, plan, act, used } = await shop(BEFORE, ['Pack']);
    const { s } = c;
    // Made in two runs yesterday, the second reversed today: the order is open again.
    const parts = await plan('10', BEFORE);
    await act(parts, 'start', { date: BEFORE, materials: used('5', '2') });
    const run = { date: BEFORE, materials: [] };
    await act(parts, 'finish', { ...run, outputs: [{ qty: '4' }], partial: true, expectedNo: 0 });
    await act(parts, 'finish', {
      date: BEFORE,
      materials: used('5', '2'),
      outputs: [{ qty: '6' }],
      scrapQty: '1',
      expectedNo: 1,
    });
    await act(parts, 'reverse', { date: DAY, reason: 'خطأ', expectedNo: 2 });
    // Finished yesterday and reversed as a whole today.
    const undone = await plan('10', BEFORE);
    await act(undone, 'finish', {
      date: BEFORE,
      materials: used('5', '2'),
      outputs: [{ qty: '10' }],
    });
    await act(undone, 'reverse', { date: DAY, reason: 'خطأ', expectedNo: 1 });
    // Half of what was planned, with the oven's time entered and the packing's not.
    const short = await plan('10');
    await act(short, 'finish', {
      date: DAY,
      materials: used('5', '2'),
      outputs: [{ qty: '5' }],
      steps: [{ no: 1, minutes: '15' }],
    });
    await plan('10');

    const daily = await read(s, 'mfg-daily');
    expect(daily.rows.map((r) => [r.day, r.batches, r.reversals, Number(r.qty)])).toEqual([
      [BEFORE, 3, 0, 20],
      [DAY, 1, 2, -11],
    ]);
    // The scrap of the reopened order is gone from yesterday, as `about` says.
    expect(daily.rows.map((r) => Number(r.scrap))).toEqual([0, 0]);

    const today = `from=${DAY}&to=${DAY}`;
    expect((await read(s, 'mfg-yield')).rows).toMatchObject([
      { orders: 1, yield: '100.0', achieved: '75.0' },
    ]);
    expect((await read(s, 'mfg-materials')).rows.map((r) => r.variancePct)).toEqual([
      '33.3',
      '33.3',
    ]);
    expect(plain((await read(s, 'mfg-work-centres')).rows)).toEqual([
      { centre: 'Oven', steps: 1, planned: 15, actual: 15, difference: 0, efficiency: 100 },
      { centre: 'Pack', steps: 1, planned: 5, actual: 10, difference: 5, efficiency: 75 },
    ]);
    // Today holds one run of five and two reversals of yesterday's: the unit cost is the run's.
    const [unit] = (await read(s, 'mfg-unit-cost', today)).rows;
    const made = (await read(s, 'mfg-order-costs', today)).rows.find((r) => Number(r.qty) > 0)!;
    expect(Number(unit!.qty)).toBe(-11);
    expect(unit!.unitCost).toBe(made.unitCost);
    expect(Number(unit!.unitCost)).toBeGreaterThan(0);

    const load = await read(s, 'mfg-load', '');
    expect(load.rows.map((r) => [r.centre, r.orders])).toEqual([
      ['Oven', 2],
      ['Pack', 2],
    ]);
    expect(load.figures).toEqual({ orders: 2 });
    expect(load.totals.orders).toBeUndefined();
  });
});
