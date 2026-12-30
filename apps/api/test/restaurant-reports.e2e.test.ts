import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { RESTAURANT_REPORTS } from '../src/reports/restaurant.js';
import {
  company,
  db,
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

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = `from=${DAY}&to=${DAY}`): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** Runs SQL as the app role inside one company: only to set clocks a test cannot wait for. */
async function sql(tenantId: string, q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await c.query(q, params);
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
}

/** One working day of a small restaurant, every step through the screens' own calls. */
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
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const item = async (sku: string, price: string | null, isStocked = false) =>
    (
      await post(s, '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        isStocked,
        salePrice: price,
        saleTaxCodeId: price === null ? null : tax.id,
      })
    ).id;
  const burger = await item('BURGER', '20');
  const fries = await item('FRIES', '10');
  const water = await item('WATER', '4', true);
  // No recipe, so nothing says what it costs.
  const cheese = await item('CHEESE', '5');
  const bun = await item('BUN', null, true);
  const meat = await item('MEAT', null, true);
  const potato = await item('POTATO', null, true);
  const stock = await post(s, '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: DAY,
    offsetAccountId: c.acc['3101'],
    lines: [
      { itemId: water, qty: '100', unitCost: '1' },
      { itemId: bun, qty: '100', unitCost: '2' },
      { itemId: meat, qty: '100', unitCost: '6' },
      { itemId: potato, qty: '100', unitCost: '2' },
    ],
  });
  await post(s, `/v1/inventory/adjustments/${stock.id}/post`);
  const recipe = (itemId: string, lines: [string, string][]) =>
    post(s, '/v1/manufacturing/recipes', {
      itemId,
      outputQty: '1',
      lines: lines.map(([i, qty]) => ({ itemId: i, qty })),
    });
  await recipe(burger, [
    [bun, '1'],
    [meat, '1'],
    [potato, '0.5'],
  ]);
  await recipe(fries, [[potato, '1']]);

  const rest = async (path: string, body: object) =>
    (await post(s, `/v1/restaurant/${path}`, body)).id;
  const station = await rest('stations', { name: 'المطبخ' });
  const mains = await rest('sections', { name: 'الرئيسية' });
  const drinks = await rest('sections', { name: 'المشروبات' });
  const extras = await rest('option-groups', {
    name: 'إضافات',
    minChoices: 0,
    maxChoices: 1,
    options: [{ name: 'جبنة', itemId: cheese }],
  });
  await rest('menu-items', {
    itemId: burger,
    sectionId: mains,
    stationId: station,
    groupIds: [extras],
  });
  const friesOnMenu = await rest('menu-items', {
    itemId: fries,
    sectionId: mains,
    stationId: station,
  });
  await rest('menu-items', { itemId: water, sectionId: drinks });
  const area = await rest('areas', { branchId: c.branch, name: 'الصالة' });
  const t1 = await rest('tables', { areaId: area, name: '1', seats: 4 });
  const t2 = await rest('tables', { areaId: area, name: '2', seats: 2 });
  const groups = (await get(s, '/v1/restaurant/option-groups').expect(200)).body as {
    options: { id: string }[];
  }[];
  const withCheese = groups[0]!.options[0]!.id;

  const walkIn = await post(s, '/v1/sales/customers', {
    code: 'CASH',
    nameAr: 'عميل نقدي',
    nameEn: 'Walk-in',
  });
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const device = (
    await post(s, '/v1/pos/devices', {
      code: 'T1',
      name: 'Till',
      warehouseId: c.wh,
      cashAccountId: c.acc['1101'],
      customerId: walkIn.id,
      publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    })
  ).id;
  await post(s, `/v1/pos/devices/${device}/blocks`, { size: 20 });
  const shiftId = (await post(s, `/v1/pos/devices/${device}/shifts`, { cash: '0' })).id;
  let prevHash = '';
  let seq = 0;
  const price: Record<string, string> = {
    [burger]: '20',
    [fries]: '10',
    [water]: '4',
    [cheese]: '5',
  };
  /** Rings up `goods` as paying for `paid` lines of an order. */
  const pay = async (
    total: string,
    goods: [string, number][],
    id: string,
    paid: { id: string; qty: number }[],
  ) => {
    seq += 1;
    const payload = JSON.stringify({
      deviceId: device,
      shiftId,
      clientTxnId: randomUUID(),
      seq,
      prevHash,
      soldAt: new Date().toISOString(),
      total,
      lines: goods.map(([itemId, qty]) => ({
        itemId,
        qty: String(qty),
        unitPrice: price[itemId],
        taxCodeId: tax.id,
      })),
      order: { id, lines: paid.map(({ id, qty }) => ({ id, qty })) },
    });
    prevHash = createHash('sha256').update(payload).digest('hex');
    const signature = sign('sha256', Buffer.from(payload), {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    const res = await send(s, 'post', `/v1/pos/devices/${device}/sync`, {
      sales: [{ payload, signature }],
    }).expect(200);
    expect(res.body.results[0].status).toBe('posted');
  };

  const waiter = await member(c, `waiter-${c.o.companyId}@rest-reports.test`, [
    'restaurant.orders.view',
    'restaurant.orders.manage',
  ]);
  const open = async (who: Sess, more: object) => {
    const id = randomUUID();
    await post(who, '/v1/restaurant/orders', { id, branchId: c.branch, ...more });
    return id;
  };
  const line = (itemId: string, qty: number, optionIds: string[] = []) => ({
    id: randomUUID(),
    itemId,
    qty,
    optionIds,
  });
  const order = async (
    who: Sess,
    more: object,
    lines: { id: string; itemId: string; qty: number }[],
  ) => {
    const id = await open(who, more);
    await post(who, `/v1/restaurant/orders/${id}/lines`, { lines });
    await post(who, `/v1/restaurant/orders/${id}/send`);
    return id;
  };

  // A table of two, paid.
  const a = [line(burger, 2, [withCheese]), line(fries, 1), line(water, 2)];
  const o1 = await order(s, { kind: 'dine_in', tableId: t1, guests: 2 }, a);
  await pay(
    '78.20',
    [
      [burger, 2],
      [cheese, 2],
      [fries, 1],
      [water, 2],
    ],
    o1,
    a,
  );
  // A takeaway the waiter took.
  const b = [line(fries, 3)];
  const o2 = await order(waiter, { kind: 'takeaway' }, b);
  await pay('34.50', [[fries, 3]], o2, b);
  // A delivery, paid and then returned in full.
  const d = [line(burger, 1)];
  const o3 = await order(
    s,
    { kind: 'delivery', customerName: 'Sami', phone: '0500000000', address: 'x' },
    d,
  );
  await pay('23.00', [[burger, 1]], o3, d);
  const invoices = (await get(s, '/v1/sales/invoices').expect(200)).body as {
    id: string;
    total: string;
  }[];
  const note = await post(s, '/v1/sales/credit-notes', {
    invoiceId: invoices.find((i) => Number(i.total) === 23)!.id,
    date: DAY,
    reason: 'بارد',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(s, `/v1/sales/credit-notes/${note.id}/post`);
  // Water is taken back, then the whole table leaves.
  const e = [line(burger, 1), line(water, 1)];
  const o4 = await order(s, { kind: 'dine_in', tableId: t2, guests: 4 }, e);
  await post(s, `/v1/restaurant/orders/${o4}/lines/${e[1]!.id}/void`, {
    qty: 1,
    reason: 'خطأ',
  });
  await post(s, `/v1/restaurant/orders/${o4}/cancel`, { reason: 'غادر' });
  // One of three burgers is taken back, the rest paid.
  const f = [line(burger, 3)];
  const o5 = await order(s, { kind: 'dine_in', tableId: t2, guests: 1 }, f);
  await post(s, `/v1/restaurant/orders/${o5}/lines/${f[0]!.id}/void`, {
    qty: 1,
    reason: 'تأخر',
  });
  await pay('46.00', [[burger, 2]], o5, [{ id: f[0]!.id, qty: 2 }]);
  // The till rang water for an order of fries: its money belongs to no order.
  const g = [line(fries, 1)];
  const o6 = await order(s, { kind: 'takeaway' }, g);
  await pay('4.60', [[water, 1]], o6, g);

  // The kitchen's clock and one sitting, which a test cannot wait for.
  const cooked = (orderId: string, itemId: string, minutes: number) =>
    sql(
      c.o.companyId,
      `UPDATE restaurant_order_lines SET status = 'ready',
              ready_at = sent_at + make_interval(mins => $3)
        WHERE order_id = $1 AND item_id = $2`,
      [orderId, itemId, minutes],
    );
  await cooked(o1, burger, 10);
  await cooked(o1, fries, 4);
  await cooked(o2, fries, 6);
  await sql(
    c.o.companyId,
    `UPDATE restaurant_orders SET closed_at = opened_at + interval '45 minutes' WHERE id = $1`,
    [o1],
  );

  const reserve = async (status?: string) => {
    const { id } = await post(s, '/v1/restaurant/reservations', {
      branchId: c.branch,
      at: `${DAY}T12:00:00+03:00`,
      guests: 2,
      name: 'Huda',
    });
    if (status) await send(s, 'patch', `/v1/restaurant/reservations/${id}`, { status }).expect(200);
  };
  await reserve('seated');
  await reserve('cancelled');
  await reserve('no_show');
  await reserve();
  /** Two tables become one, and pay as one. */
  const together = async () => {
    const x = [line(burger, 1)];
    const y = [line(burger, 1)];
    const from = await order(s, { kind: 'dine_in', tableId: t1, guests: 4 }, x);
    const into = await order(s, { kind: 'dine_in', tableId: t2, guests: 4 }, y);
    await post(s, `/v1/restaurant/orders/${into}/merge`, { fromId: from });
    await pay('46.00', [[burger, 2]], into, [...x, ...y]);
  };
  return { c, together, friesOnMenu };
}

describe('restaurant reports', () => {
  it('adds up one day the way the floor lived it, for those allowed and no others', async () => {
    const { c } = await restaurant();
    const { s } = c;
    const rows = async (id: string) => (await read(s, id)).rows;

    const daily = await read(s, 'rest-daily');
    expect(daily.rows).toEqual([
      {
        day: DAY,
        orders: 4,
        guests: 3,
        sales: '158.00',
        returns: '20.00',
        net: '138.00',
        avgOrder: '39.50',
        perGuest: '36.00',
      },
    ]);
    expect(daily.figures).toEqual({ avgOrder: '39.50', perGuest: '36.00', mismatched: '4.00' });

    expect(await rows('rest-kinds')).toMatchObject([
      { kind: 'dine_in', orders: 2, guests: 3, net: '108.00', share: '78.3' },
      { kind: 'takeaway', orders: 1, net: '30.00', share: '21.7' },
      { kind: 'delivery', orders: 1, sales: '20.00', returns: '20.00', net: '0.00' },
    ]);
    expect(await rows('rest-tables')).toMatchObject([
      { area: 'الصالة', table: '1', seats: 4, orders: 1, net: '68.00', minutes: 45 },
      { table: '2', orders: 1, guests: 1, net: '40.00' },
    ]);
    const waiters = await rows('rest-waiters');
    expect(waiters).toMatchObject([
      { orders: 3, sales: '128.00', returns: '20.00', net: '108.00' },
      { waiter: expect.stringMatching(/^waiter-/), orders: 1, net: '30.00' },
    ]);

    const menu = await read(s, 'rest-menu');
    expect(menu.rows).toMatchObject([
      {
        name: 'BURGER',
        section: 'الرئيسية',
        qty: '4.0000',
        net: '80.00',
        cost: '45.00',
        margin: '35.00',
        costShare: '56.3',
        unitMargin: '8.75',
        class: 'star',
      },
      { name: 'FRIES', qty: '4.0000', net: '40.00', cost: '8.00', class: 'star' },
      { name: 'WATER', qty: '3.0000', net: '12.00', cost: '3.00', class: 'plowhorse' },
      { name: 'CHEESE', section: 'الإضافات', net: '10.00', cost: null, class: null },
    ]);
    expect(menu.totals).toEqual({ net: '142', cost: '56', margin: '76' });
    expect(await rows('rest-sections')).toMatchObject([
      { section: 'الرئيسية', qty: '8.0000', net: '120.00', cost: '53.00', margin: '67.00' },
      { section: 'المشروبات', net: '12.00', margin: '9.00', uncosted: '0.00' },
      { section: 'الإضافات', net: '10.00', cost: null, margin: null, uncosted: '10.00' },
    ]);
    const used = await read(s, 'rest-ingredients');
    expect(used.rows).toMatchObject([
      { name: 'MEAT', qty: '5.0000', cost: '30.00' },
      { name: 'POTATO', qty: '6.5000', cost: '13.00' },
      { name: 'BUN', qty: '5.0000', cost: '10.00' },
    ]);
    expect(used.totals.cost).toBe('53');

    const hours = await read(s, 'rest-hours');
    expect(hours.totals).toEqual({ orders: '6', guests: '7' });

    expect(await rows('rest-cancellations')).toMatchObject([
      { scope: 'line', item: 'WATER', qty: 1, reason: 'خطأ', sent: 'yes', table: '2' },
      { scope: 'order', item: null, qty: null, reason: 'غادر', sent: 'yes' },
      { scope: 'line', item: 'BURGER', qty: 1, reason: 'تأخر' },
    ]);
    expect((await rows('rest-cancellations'))[0]!.by).toMatch(/@example\.com$/);

    expect(await rows('rest-kitchen-stations')).toEqual([
      { station: 'المطبخ', qty: 6, average: 7, longest: 10 },
    ]);
    expect(await rows('rest-kitchen-items')).toEqual([
      { name: 'BURGER', station: 'المطبخ', qty: 2, average: 10, longest: 10 },
      { name: 'FRIES', station: 'المطبخ', qty: 4, average: 5, longest: 6 },
    ]);
    expect(await rows('rest-reservations')).toEqual([
      {
        day: DAY,
        reservations: 4,
        seated: 1,
        cancelled: 1,
        noShow: 1,
        waiting: 1,
        guests: 2,
        noShowShare: '25.0',
      },
    ]);
    expect((await read(s, 'rest-daily', 'from=2020-01-01&to=2020-01-31')).rows).toEqual([]);

    // Without the key there is nothing, whatever else the member may do.
    const clerk = await member(c, 'clerk@rest-reports.test', ['restaurant.orders.view']);
    for (const r of RESTAURANT_REPORTS) {
      await get(clerk, `/v1/reports/${r.id}?from=${DAY}&to=${DAY}`).expect(403);
    }

    // Someone of another branch sees none of this one.
    const other = await post(s, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const role = await post(s, '/v1/roles', {
      key: 'r_branch',
      nameAr: 'دور',
      nameEn: 'Role',
      permissions: ['restaurant.reports.view'],
    });
    const scoped = async (email: string, branch: string) => {
      await post(s, '/v1/invitations', {
        email,
        roleId: role.id,
        scopeType: 'branch',
        scopeId: branch,
      });
      const token = tokenFromLastMail(email);
      const who = await signUpAndIn(email);
      await post(who, '/v1/invitations/accept', { token });
      return who;
    };
    const here = await scoped('here@rest-reports.test', c.branch);
    const there = await scoped('there@rest-reports.test', other.id);
    const stranger = (await company(`${DAY.slice(0, 4)}-01-01`)).s;
    expect((await read(here, 'rest-daily')).rows).toEqual(daily.rows);
    // A gift card is spent in any branch, so its report is the company's alone.
    await get(there, `/v1/reports/rest-gift-cards?from=${DAY}&to=${DAY}`).expect(403);
    for (const r of RESTAURANT_REPORTS.filter((x) => x.id !== 'rest-gift-cards')) {
      expect((await read(there, r.id)).rows, r.id).toEqual([]);
      expect((await read(stranger, r.id)).rows, r.id).toEqual([]);
      await get(there, `/v1/reports/${r.id}?from=${DAY}&to=${DAY}&branchId=${c.branch}`).expect(
        403,
      );
    }
  });

  it('keeps the past when a dish leaves the menu, and the guests of merged tables', async () => {
    const { c, together, friesOnMenu } = await restaurant();
    const { s } = c;
    const before = (await read(s, 'rest-menu')).rows;
    await send(s, 'delete', `/v1/restaurant/menu-items/${friesOnMenu}`).expect((r) =>
      expect(r.status).toBeLessThan(300),
    );
    const after = (await read(s, 'rest-menu')).rows;
    const money = (rows: typeof before) =>
      Object.fromEntries(rows.map((r) => [r.name, [r.qty, r.net, r.cost]]));
    expect(money(after)).toEqual(money(before));
    expect(after.find((r) => r.name === 'FRIES')).toMatchObject({
      section: 'خارج القائمة الحالية',
    });

    await together();
    const daily = await read(s, 'rest-daily');
    // Three guests before, and eight at the two tables that became one.
    expect(daily.rows[0]).toMatchObject({ orders: 5, guests: 11 });
    expect((await read(s, 'rest-hours')).totals).toEqual({ orders: '7', guests: '15' });
    await get(s, `/v1/reports/rest-menu?from=2024-01-01&to=${DAY}`).expect(400);
  });
});
