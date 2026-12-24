import 'reflect-metadata';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;

const PASSWORD = 'correct horse battery';
type Sess = { cookie: string; csrf: string };

function tokenFromLastMail(to: string): string {
  const mail = [...mailer.sent].reverse().find((m) => m.to === to);
  const m = mail?.text.match(/token=([A-Za-z0-9_%-]+)/);
  if (!m?.[1]) throw new Error(`no mail with a token for ${to}`);
  return decodeURIComponent(m[1]);
}

function sessOf(res: request.Response): Sess {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const c: Record<string, string> = {};
  for (const line of raw ?? []) {
    const [pair] = line.split(';');
    const [k, ...v] = pair!.split('=');
    c[k!] = v.join('=');
  }
  return {
    cookie: `trova_session=${c.trova_session}; trova_csrf=${c.trova_csrf}`,
    csrf: c.trova_csrf!,
  };
}

const get = (s: Sess, path: string) =>
  request(app.getHttpServer()).get(path).set('Cookie', s.cookie);
function send(s: Sess, method: 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) {
  const agent = request(app.getHttpServer());
  const req = agent[method](path);
  return req.set('Cookie', s.cookie).set('x-csrf-token', s.csrf).send(body);
}

async function signUpAndIn(email: string): Promise<Sess> {
  const server = app.getHttpServer();
  await request(server).post('/v1/auth/register').send({ email, password: PASSWORD }).expect(202);
  await request(server)
    .post('/v1/auth/verify-email')
    .send({ token: tokenFromLastMail(email) })
    .expect(200);
  return sessOf(
    await request(server).post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200),
  );
}

async function enableMfa(s: Sess): Promise<void> {
  const setup = await send(s, 'post', '/v1/me/mfa/setup').expect(200);
  await send(s, 'post', '/v1/me/mfa/enable', {
    code: totpAt(setup.body.secret, currentStep()),
  }).expect(200);
}

async function ownerOf(
  email: string,
  company: string,
): Promise<{ s: Sess; companyId: string; roles: Record<string, string> }> {
  const s = await signUpAndIn(email);
  const created = await send(s, 'post', '/v1/companies', {
    legalName: company,
    countryCode: 'SA',
  }).expect(201);
  await enableMfa(s);
  const roles = await get(s, '/v1/roles').expect(200);
  return {
    s,
    companyId: created.body.id,
    roles: Object.fromEntries(
      (roles.body as { key: string; id: string }[]).map((r) => [r.key, r.id]),
    ),
  };
}

beforeAll(async () => {
  db = await createTestDb();
  app = await createApp(
    loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: db.appUrl,
      FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    }),
  );
  await app.init();
  mailer = app.get(MemoryMailer);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

beforeEach(() => {
  mailer.sent.length = 0;
  app.get(RateLimiter).clear();
});

/** Runs SQL as the app role inside one company. */
async function sql(tenantId: string, q: string, params: unknown[] = []) {
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const res = await c.query(q, params);
    await c.query('COMMIT');
    return res.rows;
  } finally {
    await c.end();
  }
}

/** Someone in the company whose role holds only these permissions. */
async function member(o: Co['o'], email: string, permissions: string[]): Promise<Sess> {
  const role = await send(o.s, 'post', '/v1/roles', {
    key: email.split('@')[0]!.replace(/[^a-z0-9]/g, '_'),
    nameAr: 'دور',
    nameEn: 'Role',
    permissions,
  }).expect(201);
  await send(o.s, 'post', '/v1/invitations', {
    email,
    roleId: role.body.id,
    scopeType: 'tenant',
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

type Co = Awaited<ReturnType<typeof restaurant>>;

let seq = 0;
/** A company with a small menu: a burger with options, and water that needs no kitchen. */
async function restaurant() {
  seq += 1;
  const o = await ownerOf(`chef${seq}@rest.example.com`, `Rest Co ${seq}`);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const plain = (type: string) =>
    accounts.find((a) => a.type === type && a.isPostable && !a.controlKind)!.id;
  const cash = accounts.find((a) => a.code === '1101')!.id;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: plain('revenue'),
    returnsAccountId: plain('revenue'),
    cogsAccountId: plain('expense'),
  }).expect(200);
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const branch = ((await get(s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const wh = (
    await send(s, 'post', '/v1/inventory/warehouses', {
      branchId: branch,
      code: 'MAIN',
      nameAr: 'الرئيسي',
      nameEn: 'Main',
    }).expect(201)
  ).body.id as string;
  const item = async (sku: string, price: string | null, more: object = {}) =>
    (
      await send(s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        isStocked: false,
        salePrice: price,
        saleTaxCodeId: price === null ? null : tax,
        ...more,
      }).expect(201)
    ).body.id as string;
  const burger = await item('BURGER', '20');
  const water = await item('WATER', '4');
  const cheese = await item('CHEESE', '5');

  const post = async (path: string, body: object) =>
    (await send(s, 'post', `/v1/restaurant/${path}`, body).expect(201)).body.id as string;
  const station = await post('stations', { name: 'المطبخ' });
  const section = await post('sections', { name: 'الرئيسية' });
  const doneness = await post('option-groups', {
    name: 'التسوية',
    minChoices: 1,
    maxChoices: 1,
    options: [{ name: 'وسط' }, { name: 'مستوي' }],
  });
  const extras = await post('option-groups', {
    name: 'إضافات',
    minChoices: 0,
    maxChoices: 2,
    options: [{ name: 'جبنة', itemId: cheese }, { name: 'بدون بصل' }],
  });
  const burgerOnMenu = await post('menu-items', {
    itemId: burger,
    sectionId: section,
    stationId: station,
    groupIds: [doneness, extras],
  });
  await post('menu-items', { itemId: water, sectionId: section });
  const area = await post('areas', { branchId: branch, name: 'الصالة' });
  const t1 = await post('tables', { areaId: area, name: '1', seats: 4 });
  const t2 = await post('tables', { areaId: area, name: '2', seats: 2 });

  const groups = (await get(s, '/v1/restaurant/option-groups').expect(200)).body as {
    id: string;
    options: { id: string; name: string }[];
  }[];
  const option = Object.fromEntries(groups.flatMap((g) => g.options).map((x) => [x.name, x.id]));
  const medium = option['وسط']!;
  const wellDone = option['مستوي']!;
  const withCheese = option['جبنة']!;
  const noOnion = option['بدون بصل']!;

  const open = async (tableId?: string, more: object = {}) => {
    const id = randomUUID();
    await send(s, 'post', '/v1/restaurant/orders', {
      id,
      branchId: branch,
      kind: tableId ? 'dine_in' : 'takeaway',
      ...(tableId ? { tableId } : {}),
      ...more,
    }).expect(201);
    return id;
  };
  const burgerLine = (qty = 1, optionIds = [medium]) => ({
    id: randomUUID(),
    itemId: burger,
    qty,
    optionIds,
  });
  const waterLine = (qty = 1) => ({ id: randomUUID(), itemId: water, qty });
  const add = (orderId: string, lines: object[]) =>
    send(s, 'post', `/v1/restaurant/orders/${orderId}/lines`, { lines });
  const sendIt = (orderId: string) => send(s, 'post', `/v1/restaurant/orders/${orderId}/send`);
  const order = async (id: string) =>
    (await get(s, `/v1/restaurant/orders/${id}`).expect(200)).body as {
      status: string;
      total: string;
      unpaid: string;
      tableId: string | null;
      lines: {
        id: string;
        qty: number;
        paidQty: number;
        status: string;
        round: number | null;
        unitPrice: string | null;
        cancelReason: string | null;
      }[];
    };
  const kitchen = async (query = '') =>
    (await get(s, `/v1/restaurant/kitchen?branchId=${branch}${query}`).expect(200)).body as {
      orderId: string;
      tableName: string | null;
      round: number;
      lines: { id: string; status: string; options: string[] }[];
    }[];

  return {
    o,
    s,
    cash,
    tax,
    branch,
    wh,
    item,
    burger,
    water,
    cheese,
    station,
    section,
    doneness,
    extras,
    burgerOnMenu,
    area,
    t1,
    t2,
    medium,
    wellDone,
    withCheese,
    noOnion,
    open,
    burgerLine,
    waterLine,
    add,
    send: sendIt,
    order,
    kitchen,
  };
}

/** The same company with a registered till that signs sales as the device would. */
async function withTill() {
  const c = await restaurant();
  const walkIn = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'CASH',
      nameAr: 'عميل نقدي',
      nameEn: 'Walk-in',
    }).expect(201)
  ).body.id as string;
  let codes = 0;
  const till = async () => {
    codes += 1;
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const device = (
      await send(c.s, 'post', '/v1/pos/devices', {
        code: `T${codes}`,
        name: `Till ${codes}`,
        warehouseId: c.wh,
        cashAccountId: c.cash,
        customerId: walkIn,
        publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/pos/devices/${device}/blocks`, { size: 20 }).expect(201);
    const shiftId = (
      await send(c.s, 'post', `/v1/pos/devices/${device}/shifts`, { cash: '0' }).expect(201)
    ).body.id as string;
    let prevHash = '';
    let n = 0;
    /** `of` lists [itemId, qty, unitPrice]; `paid` the order lines the sale settles. */
    const sale = (
      total: string,
      of: [string, string, string, true?][],
      paid?: { id: string; lines: { id: string; qty: number }[] },
    ) => {
      n += 1;
      const payload = JSON.stringify({
        deviceId: device,
        shiftId,
        clientTxnId: randomUUID(),
        seq: n,
        prevHash,
        soldAt: '2027-01-10T09:00:00.000Z',
        total,
        lines: of.map(([itemId, qty, unitPrice, priceIncludesTax]) => ({
          itemId,
          qty,
          unitPrice,
          ...(priceIncludesTax ? { priceIncludesTax } : {}),
          taxCodeId: c.tax,
        })),
        ...(paid ? { order: paid } : {}),
      });
      prevHash = createHash('sha256').update(payload).digest('hex');
      const signature = sign('sha256', Buffer.from(payload), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64');
      return { payload, signature };
    };
    const sync = async (...sales: object[]) => {
      const res = await send(c.s, 'post', `/v1/pos/devices/${device}/sync`, { sales }).expect(200);
      expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(
        sales.map(() => 'posted'),
      );
    };
    return { device, sale, sync };
  };
  /** The flags of the company's sales, oldest first. */
  const flags = async () =>
    (await sql(c.o.companyId, 'SELECT flags FROM pos_sales ORDER BY created_at, seq')).map(
      (r) => r.flags as string[],
    );
  return { ...c, till, flags };
}

describe('restaurant: floor to kitchen', () => {
  it('takes an order from the table to the kitchen and to the guest', async () => {
    const c = await restaurant();
    const id = await c.open(c.t1, { guests: 3 });
    const line = c.burgerLine(2, [c.medium, c.withCheese]);
    const water = c.waterLine();
    await c.add(id, [line, water]).expect(201);

    let floor = (await get(c.s, `/v1/restaurant/floor?branchId=${c.branch}`).expect(200)).body;
    expect(floor.areas[0].tables[0]).toMatchObject({
      id: c.t1,
      order: { id, number: 1, guests: 3, total: '62.10', unsent: 2, ready: 0 },
    });
    expect(floor.areas[0].tables[1].order).toBeNull();

    const sent = await c.send(id).expect(200);
    expect(sent.body).toEqual({ round: 1, lines: [line.id, water.id] });
    expect((await c.send(id).expect(409)).body.code).toBe('NOTHING_TO_SEND');
    const after = await c.order(id);
    expect(after.lines.map((l) => l.status)).toEqual(['sent', 'ready']);
    expect(after).toMatchObject({ total: '62.10', unpaid: '62.10' });

    // Water has no station: it never shows in the kitchen.
    const [ticket] = await c.kitchen();
    expect(ticket).toMatchObject({ orderId: id, tableName: '1', round: 1 });
    expect(ticket!.lines).toEqual([
      expect.objectContaining({ id: line.id, status: 'sent', options: ['وسط', 'جبنة'] }),
    ]);
    expect(await c.kitchen(`&stationId=${c.station}`)).toHaveLength(1);

    const mark = async (status: string, lineIds = [line.id, water.id]) =>
      (await send(c.s, 'post', '/v1/restaurant/kitchen/lines', { lineIds, status }).expect(200))
        .body.updated as string[];
    expect(await mark('preparing', [line.id])).toEqual([line.id]);
    expect(await mark('ready', [line.id])).toEqual([line.id]);
    expect((await c.kitchen())[0]!.lines[0]!.status).toBe('ready');
    // A mis-tap is undone.
    await mark('sent', [line.id]);
    expect((await c.order(id)).lines[0]!.status).toBe('sent');
    await mark('ready', [line.id]);

    const served = await send(c.s, 'post', `/v1/restaurant/orders/${id}/lines/served`, {
      lineIds: [line.id, water.id],
    }).expect(200);
    expect(served.body.updated.sort()).toEqual([line.id, water.id].sort());
    expect(await mark('ready')).toEqual([]);
    expect(await c.kitchen()).toEqual([]);

    // The next round has its own number.
    await c.add(id, [c.burgerLine()]).expect(201);
    expect((await c.send(id).expect(200)).body.round).toBe(2);

    floor = (await get(c.s, `/v1/restaurant/floor?branchId=${c.branch}`).expect(200)).body;
    expect(floor.areas[0].tables[0].order).toMatchObject({ unsent: 0, ready: 0 });
    const list = await get(c.s, `/v1/restaurant/orders?branchId=${c.branch}&status=open`);
    expect(list.body).toEqual([expect.objectContaining({ id, tableName: '1', number: 1 })]);
  });

  it('adds nothing twice when a request is sent again', async () => {
    const c = await restaurant();
    const body = { id: randomUUID(), branchId: c.branch, kind: 'dine_in', tableId: c.t1 };
    const first = await send(c.s, 'post', '/v1/restaurant/orders', body).expect(201);
    const again = await send(c.s, 'post', '/v1/restaurant/orders', body).expect(201);
    expect(again.body).toEqual(first.body);

    const line = c.burgerLine();
    await c.add(body.id, [line]).expect(201);
    await c.add(body.id, [line]).expect(201);
    expect((await c.order(body.id)).lines).toHaveLength(1);

    const other = await c.open();
    expect((await c.add(other, [line]).expect(409)).body.code).toBe('LINE_ID_REUSED');
    // Numbers go up one by one in the branch.
    const rows = (await get(c.s, `/v1/restaurant/orders?branchId=${c.branch}`)).body;
    expect(rows.map((r: { number: number }) => r.number).sort()).toEqual([1, 2]);
  });

  it('refuses sold out items, wrong options and what is not on the menu', async () => {
    const c = await restaurant();
    const id = await c.open(c.t1);
    const refused = async (line: object, code: string, status = 400) =>
      expect((await c.add(id, [line]).expect(status)).body.code).toBe(code);

    await refused(c.burgerLine(1, []), 'OPTIONS_INVALID');
    await refused(c.burgerLine(1, [c.medium, c.wellDone]), 'OPTIONS_INVALID');
    await refused(c.burgerLine(1, [c.medium, c.medium]), 'OPTIONS_INVALID');
    await refused(c.burgerLine(1, [c.medium, randomUUID()]), 'OPTIONS_INVALID');
    await refused({ ...c.waterLine(), optionIds: [c.noOnion] }, 'OPTIONS_INVALID');
    await refused({ id: randomUUID(), itemId: c.cheese, qty: 1 }, 'ITEM_NOT_ON_MENU');

    const soldOut = (itemId: string, value: boolean) =>
      send(c.s, 'put', '/v1/restaurant/sold-out', {
        branchId: c.branch,
        itemId,
        soldOut: value,
      }).expect(200);
    await soldOut(c.cheese, true);
    await soldOut(c.cheese, true);
    await refused(c.burgerLine(1, [c.medium, c.withCheese]), 'ITEM_SOLD_OUT', 409);
    await soldOut(c.water, true);
    await refused(c.waterLine(), 'ITEM_SOLD_OUT', 409);
    const menu = (await get(c.s, `/v1/restaurant/menu?branchId=${c.branch}`).expect(200)).body;
    expect(menu.sections[0].items).toMatchObject([
      { itemId: c.burger, unitPrice: '20', taxRate: '15', soldOut: false, sellable: true },
      { itemId: c.water, soldOut: true },
    ]);
    const cheese = menu.groups
      .flatMap((g: { options: object[] }) => g.options)
      .find((x: { itemId: string | null }) => x.itemId === c.cheese);
    expect(cheese).toMatchObject({ soldOut: true, unitPrice: '5', taxRate: '15' });
    await soldOut(c.water, false);
    await c.add(id, [c.waterLine()]).expect(201);

    // An item that lost its price can no longer be ordered.
    await send(c.s, 'patch', `/v1/inventory/items/${c.water}`, { salePrice: null }).expect(200);
    await refused(c.waterLine(), 'ITEM_NOT_SELLABLE', 409);
    expect((await c.order(id)).lines[0]!.unitPrice).toBeNull();

    const onMenu = async (itemId: string) =>
      (
        await send(c.s, 'post', '/v1/restaurant/menu-items', {
          itemId,
          sectionId: c.section,
        }).expect(400)
      ).body.code;
    expect(await onMenu(await c.item('NOPRICE', null))).toBe('ITEM_NOT_SELLABLE');
    expect(await onMenu(await c.item('LOT', '3', { isStocked: true, tracking: 'batch' }))).toBe(
      'ITEM_TRACKED',
    );
    const found = await get(c.s, '/v1/restaurant/items/candidates').expect(200);
    expect(found.body.map((i: { sku: string }) => i.sku)).toEqual(['CHEESE']);
    const all = await get(c.s, '/v1/restaurant/items/candidates?forOption=true&q=bur').expect(200);
    expect(all.body.map((i: { sku: string }) => i.sku)).toEqual(['BURGER']);
  });

  it('keeps one open order per table, also when two open at once', async () => {
    const c = await restaurant();
    const openOn = (tableId: string) =>
      send(c.s, 'post', '/v1/restaurant/orders', {
        id: randomUUID(),
        branchId: c.branch,
        kind: 'dine_in',
        tableId,
      });
    const both = await Promise.all([openOn(c.t1), openOn(c.t1)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('TABLE_BUSY');

    const second = await c.open(c.t2);
    const move = await send(c.s, 'patch', `/v1/restaurant/orders/${second}`, { tableId: c.t1 });
    expect(move.body.code).toBe('TABLE_BUSY');
    const off = await send(c.s, 'patch', `/v1/restaurant/tables/${c.t2}`, { isActive: false });
    expect(off.body.code).toBe('TABLE_BUSY');

    // The database holds the rule by itself.
    await expect(
      sql(c.o.companyId, 'UPDATE restaurant_orders SET table_id = $1 WHERE id = $2', [
        c.t1,
        second,
      ]),
    ).rejects.toThrow(/restaurant_orders_open_table_key/);

    await send(c.s, 'post', '/v1/restaurant/orders', {
      id: randomUUID(),
      branchId: c.branch,
      kind: 'delivery',
    }).expect(400);
    await c.open(undefined, { kind: 'delivery', phone: '0500000000', address: 'حي' });
  });

  it('voids part of a line and keeps what was taken back', async () => {
    const c = await restaurant();
    const id = await c.open(c.t1);
    const line = c.burgerLine(3);
    await c.add(id, [line]).expect(201);
    const voidIt = (qty: number) =>
      send(c.s, 'post', `/v1/restaurant/orders/${id}/lines/${line.id}/void`, {
        qty,
        reason: 'خطأ',
      });
    expect((await voidIt(1).expect(409)).body.code).toBe('LINE_NOT_SENT');
    await c.send(id).expect(200);
    const edit = await send(c.s, 'patch', `/v1/restaurant/orders/${id}/lines/${line.id}`, {
      qty: 1,
    }).expect(409);
    expect(edit.body.code).toBe('LINE_SENT');
    await send(c.s, 'delete', `/v1/restaurant/orders/${id}/lines/${line.id}`).expect(409);
    expect((await voidIt(4).expect(409)).body.code).toBe('LINE_PAID');

    await voidIt(1).expect(200);
    expect((await c.order(id)).lines).toMatchObject([
      { id: line.id, qty: 2, status: 'sent', cancelReason: null },
      { qty: 1, status: 'cancelled', cancelReason: 'خطأ' },
    ]);
    expect((await c.order(id)).total).toBe('46.00');
    // The cook still sees the dish taken back, so it is not made, however long ago it was sent.
    await sql(
      c.o.companyId,
      "UPDATE restaurant_order_lines SET sent_at = now() - interval '2 hours' WHERE order_id = $1",
      [id],
    );
    const [ticket] = await c.kitchen();
    expect(ticket!.lines).toMatchObject([
      { qty: 2, status: 'sent' },
      { qty: 1, status: 'cancelled' },
    ]);
    await voidIt(2).expect(200);
    expect((await voidIt(1).expect(409)).body.code).toBe('LINE_CANCELLED');
    // Nothing was paid: it stays open until someone cancels it.
    expect((await c.order(id)).status).toBe('open');
    const log = await sql(
      c.o.companyId,
      "SELECT 1 FROM audit_logs WHERE action = 'restaurant.line.void'",
    );
    expect(log).toHaveLength(2);
  });

  it('cancels only unpaid orders, and needs the void permission once food was sent', async () => {
    const c = await restaurant();
    const waiter = await member(c.o, `waiter${seq}@rest.example.com`, [
      'restaurant.orders.view',
      'restaurant.orders.manage',
    ]);
    const cancel = (s: Sess, id: string) =>
      send(s, 'post', `/v1/restaurant/orders/${id}/cancel`, { reason: 'غادر' });

    const unsent = await c.open(c.t1);
    const line = c.burgerLine();
    await c.add(unsent, [line]).expect(201);
    await send(c.s, 'patch', `/v1/restaurant/orders/${unsent}/lines/${line.id}`, {
      qty: 2,
      note: 'بسرعة',
    }).expect(200);
    await cancel(waiter, unsent).expect(200);
    expect(await c.order(unsent)).toMatchObject({ status: 'cancelled', total: '0.00' });
    expect((await cancel(c.s, unsent).expect(409)).body.code).toBe('ORDER_CLOSED');
    expect((await c.add(unsent, [c.burgerLine()]).expect(409)).body.code).toBe('ORDER_CLOSED');
    // Sending the first request again is still answered.
    await c.add(unsent, [line]).expect(201);

    const sent = await c.open(c.t1);
    await c.add(sent, [c.burgerLine()]).expect(201);
    await c.send(sent).expect(200);
    expect((await cancel(waiter, sent).expect(403)).body.permission).toBe('restaurant.orders.void');
    await sql(c.o.companyId, 'UPDATE restaurant_order_lines SET paid_qty = 1 WHERE order_id = $1', [
      sent,
    ]);
    expect((await cancel(c.s, sent).expect(409)).body.code).toBe('ORDER_PAID');
  });

  it('protects what is in use in the settings', async () => {
    const c = await restaurant();
    const remove = async (path: string, status = 409) =>
      (await send(c.s, 'delete', `/v1/restaurant/${path}`).expect(status)).body.code;
    expect(await remove(`areas/${c.area}`)).toBe('AREA_IN_USE');
    expect(await remove(`sections/${c.section}`)).toBe('SECTION_IN_USE');

    const id = await c.open(c.t1);
    await c.add(id, [c.burgerLine()]).expect(201);
    await c.send(id).expect(200);
    expect(await remove(`stations/${c.station}`)).toBe('STATION_IN_USE');
    expect(await remove(`tables/${c.t1}`)).toBe('TABLE_IN_USE');
    await remove(`tables/${c.t2}`, 204);
    await c.add(id, [c.burgerLine()]).expect(201);
    await send(c.s, 'post', `/v1/restaurant/orders/${id}/cancel`, { reason: 'x' }).expect(200);
    await remove(`stations/${c.station}`, 204);
    const menu = (await get(c.s, `/v1/restaurant/menu?branchId=${c.branch}`)).body;
    expect(menu.sections[0].items[0].stationId).toBeNull();

    const taken = await send(c.s, 'post', '/v1/restaurant/sections', { name: 'الرئيسية' });
    expect(taken.body.code).toBe('NAME_TAKEN');
    const two = (await send(c.s, 'post', '/v1/restaurant/sections', { name: 'حلويات' })).body.id;
    const ids = [two, c.section];
    await send(c.s, 'put', '/v1/restaurant/sections/order', { ids }).expect(200);
    const sections = (await get(c.s, '/v1/restaurant/sections').expect(200)).body;
    expect(sections.map((x: { id: string }) => x.id)).toEqual(ids);
    const partial = await send(c.s, 'put', '/v1/restaurant/sections/order', { ids: [two] });
    expect(partial.body.code).toBe('LIST_CHANGED');

    // Replacing a group keeps the ids it is given.
    await send(c.s, 'put', `/v1/restaurant/option-groups/${c.doneness}`, {
      name: 'التسوية',
      minChoices: 0,
      maxChoices: 1,
      options: [{ id: c.wellDone, name: 'مستوي جدا' }],
    }).expect(200);
    const groups = (await get(c.s, '/v1/restaurant/option-groups')).body as {
      id: string;
      options: { id: string }[];
    }[];
    expect(groups.find((g) => g.id === c.doneness)!.options).toEqual([
      expect.objectContaining({ id: c.wellDone, name: 'مستوي جدا' }),
    ]);
  });
});

describe('restaurant: prices with the tax inside', () => {
  it('totals an order as the till charges it', async () => {
    const c = await withTill();
    const juice = await c.item('JUICE', null, { salePriceGross: '10', saleTaxCodeId: c.tax });
    await send(c.s, 'post', '/v1/restaurant/menu-items', {
      itemId: juice,
      sectionId: c.section,
    }).expect(201);
    const menu = (await get(c.s, `/v1/restaurant/menu?branchId=${c.branch}`).expect(200)).body;
    const items = menu.sections[0].items as { itemId: string; priceWithTax: string | null }[];
    expect(items.map((i) => i.priceWithTax)).toEqual([null, null, '10']);

    const id = await c.open(c.t1);
    const line = { id: randomUUID(), itemId: juice, qty: 3 };
    await c.add(id, [line]).expect(201);
    await c.send(id).expect(200);
    const order = await c.order(id);
    expect(order).toMatchObject({ total: '30.00', unpaid: '30.00' });
    expect(order.lines[0]).toMatchObject({ unitPrice: '8.695652', priceWithTax: '10' });

    const till = await c.till();
    await till.sync(
      till.sale('30', [[juice, '3', '10', true]], { id, lines: [{ id: line.id, qty: 3 }] }),
    );
    expect(await c.flags()).toEqual([[]]);
    expect(await c.order(id)).toMatchObject({ unpaid: '0.00' });
  });
});

describe('restaurant: access', () => {
  it('gives each role only its part, and nothing when the module is off', async () => {
    const c = await restaurant();
    const id = await c.open(c.t1);
    const line = c.burgerLine();
    await c.add(id, [line]).expect(201);
    await c.send(id).expect(200);

    const cook = await member(c.o, `cook${seq}@rest.example.com`, ['restaurant.kitchen.manage']);
    await get(cook, '/v1/restaurant/branches').expect(200);
    await get(cook, '/v1/restaurant/stations').expect(200);
    await get(cook, `/v1/restaurant/kitchen?branchId=${c.branch}`).expect(200);
    await send(cook, 'post', '/v1/restaurant/kitchen/lines', {
      lineIds: [line.id],
      status: 'preparing',
    }).expect(200);
    await send(cook, 'put', '/v1/restaurant/sold-out', {
      branchId: c.branch,
      itemId: c.water,
      soldOut: true,
    }).expect(200);
    await get(cook, `/v1/restaurant/floor?branchId=${c.branch}`).expect(403);
    await get(cook, `/v1/restaurant/orders/${id}`).expect(403);
    await send(cook, 'post', `/v1/restaurant/orders/${id}/send`).expect(403);

    const waiter = await member(c.o, `waiter2_${seq}@rest.example.com`, [
      'restaurant.orders.view',
      'restaurant.orders.manage',
    ]);
    const refused = await send(
      waiter,
      'post',
      `/v1/restaurant/orders/${id}/lines/${line.id}/void`,
      { qty: 1, reason: 'x' },
    ).expect(403);
    expect(refused.body.permission).toBe('restaurant.orders.void');
    await get(waiter, `/v1/restaurant/kitchen?branchId=${c.branch}`).expect(403);
    await send(waiter, 'post', '/v1/restaurant/areas', { branchId: c.branch, name: 'x' }).expect(
      403,
    );

    await sql(c.o.companyId, "DELETE FROM tenant_modules WHERE module_key = 'restaurant'");
    for (const path of ['branches', `orders/${id}`, `floor?branchId=${c.branch}`]) {
      const off = await get(c.s, `/v1/restaurant/${path}`).expect(403);
      expect(off.body.code).toBe('MODULE_DISABLED');
    }
  });

  it('shows and changes nothing of another company', async () => {
    const a = await restaurant();
    const b = await restaurant();
    const id = await a.open(a.t1);
    const line = a.burgerLine();
    await a.add(id, [line]).expect(201);
    await a.send(id).expect(200);

    const tries: ['get' | 'post' | 'put' | 'patch' | 'delete', string, object?][] = [
      ['get', `floor?branchId=${a.branch}`],
      ['get', `menu?branchId=${a.branch}`],
      ['get', `orders?branchId=${a.branch}`],
      ['get', `kitchen?branchId=${a.branch}`],
      ['get', `orders/${id}`],
      ['post', 'areas', { branchId: a.branch, name: 'x' }],
      ['put', 'areas/order', { ids: [a.area] }],
      ['patch', `areas/${a.area}`, { name: 'x' }],
      ['delete', `areas/${a.area}`],
      ['post', 'tables', { areaId: a.area, name: 'x', seats: 1 }],
      ['patch', `tables/${a.t1}`, { name: 'x' }],
      ['delete', `tables/${a.t1}`],
      ['patch', `stations/${a.station}`, { name: 'x' }],
      ['delete', `stations/${a.station}`],
      ['patch', `sections/${a.section}`, { name: 'x' }],
      ['delete', `sections/${a.section}`],
      [
        'put',
        `option-groups/${a.extras}`,
        { name: 'x', minChoices: 0, maxChoices: 1, options: [] },
      ],
      ['delete', `option-groups/${a.extras}`],
      ['post', 'menu-items', { itemId: a.cheese, sectionId: b.section }],
      ['patch', `menu-items/${a.burgerOnMenu}`, { stationId: null }],
      ['delete', `menu-items/${a.burgerOnMenu}`],
      ['put', 'sold-out', { branchId: b.branch, itemId: a.burger, soldOut: true }],
      ['post', 'orders', { id: randomUUID(), branchId: a.branch, kind: 'takeaway' }],
      ['post', 'orders', { id: randomUUID(), branchId: b.branch, kind: 'dine_in', tableId: a.t1 }],
      ['patch', `orders/${id}`, { notes: 'x' }],
      ['post', `orders/${id}/lines`, { lines: [b.waterLine()] }],
      ['patch', `orders/${id}/lines/${line.id}`, { qty: 2 }],
      ['delete', `orders/${id}/lines/${line.id}`],
      ['post', `orders/${id}/send`],
      ['post', `orders/${id}/lines/${line.id}/void`, { qty: 1, reason: 'x' }],
      ['post', `orders/${id}/lines/served`, { lineIds: [line.id] }],
      ['post', `orders/${id}/cancel`, { reason: 'x' }],
    ];
    for (const [method, path, body] of tries) {
      const url = `/v1/restaurant/${path}`;
      const res = await (method === 'get' ? get(b.s, url) : send(b.s, method, url, body));
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
    const marked = await send(b.s, 'post', '/v1/restaurant/kitchen/lines', {
      lineIds: [line.id],
      status: 'ready',
    }).expect(200);
    expect(marked.body.updated).toEqual([]);
    for (const list of ['stations', 'sections', 'option-groups']) {
      const rows = (await get(b.s, `/v1/restaurant/${list}`).expect(200)).body;
      expect(JSON.stringify(rows)).not.toContain(a.station);
      expect(JSON.stringify(rows)).not.toContain(a.section);
      expect(JSON.stringify(rows)).not.toContain(a.extras);
    }
    // Ids the client made up cannot be taken over either.
    const taken = await send(b.s, 'post', '/v1/restaurant/orders', {
      id,
      branchId: b.branch,
      kind: 'takeaway',
    }).expect(409);
    expect(taken.body.code).toBe('ORDER_ID_REUSED');
    const mine = await b.open();
    const reused = await b.add(mine, [{ ...b.waterLine(), id: line.id }]).expect(409);
    expect(reused.body.code).toBe('LINE_ID_REUSED');

    expect(await a.order(id)).toMatchObject({
      status: 'open',
      lines: [{ id: line.id, qty: 1, status: 'sent' }],
    });
  });
});

describe('restaurant: paying at the till', () => {
  it('offers what is left to pay and closes the order when it is paid', async () => {
    const c = await withTill();
    const t = await c.till();
    const state = await get(c.s, `/v1/pos/devices/${t.device}/state`).expect(200);
    expect(state.body.restaurantOrders).toBe(true);
    const pending = async () =>
      (await get(c.s, `/v1/pos/devices/${t.device}/orders`).expect(200)).body;

    const id = await c.open(c.t1);
    const line = c.burgerLine(2, [c.medium, c.withCheese]);
    await c.add(id, [line]).expect(201);
    expect(await pending()).toEqual([]);
    await c.send(id).expect(200);
    await c.add(id, [c.waterLine()]).expect(201);
    expect(await pending()).toEqual([
      {
        id,
        number: 1,
        kind: 'dine_in',
        tableName: '1',
        customerName: null,
        openedAt: expect.any(String),
        unsent: 1,
        lines: [
          {
            id: line.id,
            itemId: c.burger,
            name: 'BURGER',
            options: [
              { name: 'وسط', itemId: null },
              { name: 'جبنة', itemId: c.cheese },
            ],
            qty: 2,
          },
        ],
      },
    ]);
    await c.send(id).expect(200);
    const water = (await c.order(id)).lines[1]!.id;

    // Split in two: one burger now, the rest after.
    const first = t.sale(
      '28.75',
      [
        [c.burger, '1', '20'],
        [c.cheese, '1', '5'],
      ],
      { id, lines: [{ id: line.id, qty: 1 }] },
    );
    await t.sync(first);
    expect(await c.order(id)).toMatchObject({ status: 'open', unpaid: '33.35' });
    expect((await pending())[0].lines).toMatchObject([{ qty: 1 }, { id: water, qty: 1 }]);
    // Sent again: nothing is paid twice.
    await t.sync(first);
    expect((await c.order(id)).lines[0]!.paidQty).toBe(1);

    const second = t.sale(
      '33.35',
      [
        [c.burger, '1', '20'],
        [c.cheese, '1', '5'],
        [c.water, '1', '4'],
      ],
      {
        id,
        lines: [
          { id: line.id, qty: 1 },
          { id: water, qty: 1 },
        ],
      },
    );
    await t.sync(second);
    expect(await c.order(id)).toMatchObject({ status: 'paid', unpaid: '0.00' });
    expect(await pending()).toEqual([]);
    // Unchanged prices raise no flag.
    expect(await c.flags()).toEqual([[], []]);
    // The table is free again.
    await c.open(c.t1);
  });

  it('keeps the order open for lines added after the till loaded it', async () => {
    const c = await withTill();
    const t = await c.till();
    const id = await c.open();
    const water = c.waterLine();
    await c.add(id, [water]).expect(201);
    await c.send(id).expect(200);
    const late = c.waterLine();
    await c.add(id, [late]).expect(201);
    await t.sync(t.sale('4.6', [[c.water, '1', '4']], { id, lines: [{ id: water.id, qty: 1 }] }));
    expect((await c.order(id)).status).toBe('open');
    // Removing the line nobody sent leaves only paid ones.
    await send(c.s, 'delete', `/v1/restaurant/orders/${id}/lines/${late.id}`).expect(204);
    expect((await c.order(id)).status).toBe('paid');
  });

  it('flags a sale that rang up less than the order lines it says it paid', async () => {
    const c = await withTill();
    const t = await c.till();
    const id = await c.open();
    const water = { ...c.waterLine(), qty: 2 };
    await c.add(id, [water]).expect(201);
    await c.send(id).expect(200);
    await t.sync(t.sale('4.6', [[c.water, '1', '4']], { id, lines: [{ id: water.id, qty: 2 }] }));
    expect(await c.flags()).toEqual([['ORDER_MISMATCH']]);
  });

  it('flags a second payment and an unknown order, and still posts the sale', async () => {
    const c = await withTill();
    const [one, two] = [await c.till(), await c.till()];
    const id = await c.open();
    const water = c.waterLine();
    await c.add(id, [water]).expect(201);
    await c.send(id).expect(200);
    const paid = { id, lines: [{ id: water.id, qty: 1 }] };
    const of: [string, string, string][] = [[c.water, '1', '4']];
    await one.sync(one.sale('4.6', of, paid));
    await two.sync(two.sale('4.6', of, paid));
    await two.sync(two.sale('4.6', of, { id: randomUUID(), lines: paid.lines }));
    const open = await c.open();
    await two.sync(two.sale('4.6', of, { id: open, lines: paid.lines }));
    await two.sync(two.sale('4.6', of));
    expect(await c.flags()).toEqual([
      [],
      ['ORDER_PAID_TWICE'],
      ['ORDER_MISMATCH'],
      ['ORDER_MISMATCH'],
      [],
    ]);
    expect((await c.order(id)).lines[0]!.paidQty).toBe(1);
  });

  it('merges repeated lines, closes on voiding the rest, and settles with the module off', async () => {
    const c = await withTill();
    const t = await c.till();
    const id = await c.open(c.t1);
    const line = c.burgerLine(3);
    await c.add(id, [line]).expect(201);
    await c.send(id).expect(200);
    const paid = {
      id,
      lines: [
        { id: line.id, qty: 1 },
        { id: line.id, qty: 1 },
      ],
    };
    await t.sync(t.sale('46', [[c.burger, '2', '20']], paid));
    expect((await c.order(id)).lines[0]!.paidQty).toBe(2);
    await send(c.s, 'post', `/v1/restaurant/orders/${id}/lines/${line.id}/void`, {
      qty: 1,
      reason: 'لم يصل',
    }).expect(200);
    expect(await c.order(id)).toMatchObject({ status: 'paid', unpaid: '0.00' });

    const next = await c.open(c.t2);
    const water = c.waterLine();
    await c.add(next, [water]).expect(201);
    await c.send(next).expect(200);
    await sql(c.o.companyId, "DELETE FROM tenant_modules WHERE module_key = 'restaurant'");
    const state = await get(c.s, `/v1/pos/devices/${t.device}/state`).expect(200);
    expect(state.body.restaurantOrders).toBe(false);
    const off = await get(c.s, `/v1/pos/devices/${t.device}/orders`).expect(403);
    expect(off.body.code).toBe('MODULE_DISABLED');
    await t.sync(
      t.sale('4.6', [[c.water, '1', '4']], { id: next, lines: [{ id: water.id, qty: 1 }] }),
    );
    const [row] = await sql(c.o.companyId, 'SELECT status FROM restaurant_orders WHERE id = $1', [
      next,
    ]);
    expect(row.status).toBe('paid');
  });

  it("does not let one company's till read or pay another's orders", async () => {
    const a = await withTill();
    const b = await withTill();
    const [ta, tb] = [await a.till(), await b.till()];
    const id = await a.open();
    const water = a.waterLine();
    await a.add(id, [water]).expect(201);
    await a.send(id).expect(200);
    await get(b.s, `/v1/pos/devices/${ta.device}/orders`).expect(404);
    expect((await get(b.s, `/v1/pos/devices/${tb.device}/orders`)).body).toEqual([]);
    await tb.sync(tb.sale('4.6', [[b.water, '1', '4']], { id, lines: [{ id: water.id, qty: 1 }] }));
    expect(await b.flags()).toEqual([['ORDER_MISMATCH']]);
    expect((await a.order(id)).lines[0]!.paidQty).toBe(0);
  });
});

describe('restaurant: service charge, merging tables and reservations', () => {
  it('adds the charge once to a table, and a till pays merged lines by their old order', async () => {
    const c = await withTill();
    const service = await c.item('SERVICE', '10');
    const t = await c.till();
    const settings = () => get(c.s, '/v1/restaurant/settings').expect(200);
    expect((await settings()).body).toEqual({ serviceItemId: null });
    await send(c.s, 'put', '/v1/restaurant/settings', { serviceItemId: service }).expect(200);

    const first = await c.open(c.t1);
    const second = await c.open(c.t2);
    const water = c.waterLine(2);
    await c.add(first, [c.waterLine()]).expect(201);
    await c.send(first).expect(200);
    await c.add(second, [water]).expect(201);
    await c.send(second).expect(200);
    await c.add(second, [c.waterLine()]).expect(201);
    await c.send(second).expect(200);
    // Once, however many rounds: 3 waters and one charge, with their tax.
    expect(await c.order(second)).toMatchObject({ total: '25.30' });

    // Half of the two waters are paid before the tables are put together.
    await t.sync(
      t.sale('4.60', [[c.water, '1', '4']], { id: second, lines: [{ id: water.id, qty: 1 }] }),
    );
    await send(c.s, 'post', `/v1/restaurant/orders/${first}/merge`, { fromId: second }).expect(200);
    expect(await c.order(second)).toMatchObject({ status: 'paid', unpaid: '0.00' });
    // One charge, 1 water from the first table and 2 unpaid from the second.
    expect(await c.order(first)).toMatchObject({ status: 'open', unpaid: '25.30' });
    await send(c.s, 'post', `/v1/restaurant/orders/${first}/merge`, { fromId: second }).expect(409);

    // A till that loaded the second table before the merge still pays the line.
    await t.sync(
      t.sale('4.60', [[c.water, '1', '4']], { id: second, lines: [{ id: water.id, qty: 1 }] }),
    );
    expect(await c.flags()).toEqual([[], []]);
    expect((await c.order(first)).lines.find((l) => l.id === water.id)!.paidQty).toBe(1);
  });

  it('books a table without a deposit and refuses a second booking at the same time', async () => {
    const c = await restaurant();
    const body = {
      branchId: c.branch,
      tableId: c.t1,
      at: '2027-02-01T18:00:00+03:00',
      guests: 4,
      name: 'سالم',
    };
    const id = (await send(c.s, 'post', '/v1/restaurant/reservations', body).expect(201)).body.id;
    const clash = await send(c.s, 'post', '/v1/restaurant/reservations', {
      ...body,
      at: '2027-02-01T19:00:00+03:00',
    }).expect(409);
    expect(clash.body.code).toBe('RESERVATION_CLASH');
    await send(c.s, 'patch', `/v1/restaurant/reservations/${id}`, { status: 'cancelled' }).expect(
      200,
    );
    await send(c.s, 'post', '/v1/restaurant/reservations', body).expect(201);
    const day = await get(
      c.s,
      `/v1/restaurant/reservations?branchId=${c.branch}&day=2027-02-01`,
    ).expect(200);
    expect(day.body.map((r: { status: string }) => r.status).sort()).toEqual([
      'booked',
      'cancelled',
    ]);
  });
});
