import 'reflect-metadata';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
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

type Co = Awaited<ReturnType<typeof factory>>;

// Steps may not be dated in the future, so the tests work in the company's real today.
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const TODAY = day();
const YEAR = TODAY.slice(0, 4);

type Line = { code: string; debit: string; credit: string };

let seq = 0;
/** A bakery: flour and sugar in stock, a cake to produce and a crêpe made when it is sold. */
async function factory(opts: { fifo?: boolean; settings?: boolean } = {}) {
  seq += 1;
  const o = await ownerOf(`baker${seq}@mfg.example.com`, `Bakery ${seq}`);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: `${YEAR}-01-01` }).expect(201);
  if (opts.fifo) {
    await send(s, 'patch', '/v1/inventory/settings', { costingMethod: 'fifo' }).expect(200);
  }
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const codeOf = Object.fromEntries(accounts.map((a) => [a.id, a.code]));
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: acc['4101'],
    returnsAccountId: acc['4102'],
    cogsAccountId: acc['5101'],
  }).expect(200);
  if (opts.settings !== false) {
    await send(s, 'post', '/v1/manufacturing/settings/suggested').expect(200);
  }
  const branch = ((await get(s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const warehouse = async (code: string, branchId = branch) =>
    (
      await send(s, 'post', '/v1/inventory/warehouses', {
        branchId,
        code,
        nameAr: code,
        nameEn: code,
      }).expect(201)
    ).body.id as string;
  const wh = await warehouse('MAIN');
  const item = async (sku: string, more: object = {}) =>
    (
      await send(s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        ...more,
      }).expect(201)
    ).body.id as string;
  const flour = await item('FLOUR');
  const sugar = await item('SUGAR');
  const cake = await item('CAKE', { salePrice: '8' });
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const crepe = await item('CREPE', { isStocked: false, salePrice: '10', saleTaxCodeId: tax });

  /** Puts stock in through an opening balance or an adjustment. */
  const stockIn = async (
    lines: { itemId: string; qty: string; unitCost: string; lotCode?: string }[],
    warehouseId = wh,
  ) => {
    const id = (
      await send(s, 'post', '/v1/inventory/adjustments', {
        kind: 'adjustment',
        warehouseId,
        date: TODAY,
        offsetAccountId: acc['3101'],
        lines,
      }).expect(201)
    ).body.id as string;
    await send(s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
  };

  const recipe = async (itemId: string, body: object) =>
    (await send(s, 'post', '/v1/manufacturing/recipes', { itemId, ...body }).expect(201)).body
      .id as string;
  /** 10 cakes: 5 flour, 2 sugar, 20 labour, 10 overhead. */
  const cakeRecipe = () =>
    recipe(cake, {
      outputQty: '10',
      labourCost: '20',
      overheadCost: '10',
      lines: [
        { itemId: flour, qty: '5' },
        { itemId: sugar, qty: '2' },
      ],
    });
  const plan = async (plannedQty: string, more: object = {}) =>
    (
      await send(s, 'post', '/v1/manufacturing/orders', {
        itemId: cake,
        plannedQty,
        warehouseId: wh,
        plannedDate: TODAY,
        ...more,
      }).expect(201)
    ).body as { id: string; number: string };
  const act = (id: string, step: string, body: object = {}) =>
    send(s, 'post', `/v1/manufacturing/orders/${id}/${step}`, body);
  const order = async (id: string) =>
    (await get(s, `/v1/manufacturing/orders/${id}`).expect(200)).body;
  const m = (itemId: string, qty: string, lotCode?: string) => ({
    itemId,
    qty,
    ...(lotCode ? { lotCode } : {}),
  });
  const finish = (id: string, materials: object[], qty: string, more: object = {}) =>
    act(id, 'finish', { date: TODAY, materials, outputs: [{ qty }], ...more });

  const onHand = async (itemId: string) => {
    const rows = (await get(s, `/v1/inventory/stock?itemId=${itemId}`).expect(200)).body as {
      qty: string;
      value: string;
    }[];
    return [rows[0]?.qty ?? '0', Number(rows[0]?.value ?? 0)];
  };
  const balance = async (code: string) => {
    const res = await get(s, `/v1/accounting/reports/trial-balance?to=${YEAR}-12-31`).expect(200);
    const row = (res.body.rows as { code: string; closing: string }[]).find((r) => r.code === code);
    return Number(row?.closing ?? 0);
  };
  /** The inventory account is the stock value, and work in progress the open orders. */
  const books = async () => {
    const v = (await get(s, '/v1/inventory/valuation').expect(200)).body as { total: string };
    expect((await balance('1104')).toFixed(2)).toBe(Number(v.total).toFixed(2));
    const [row] = await sql(
      o.companyId,
      'SELECT COALESCE(sum(wip_amount), 0)::text AS wip FROM mfg_orders',
    );
    expect((await balance('1108')).toFixed(2)).toBe(Number(row.wip).toFixed(2));
  };
  /** The journal lines of each entry of an order, oldest first. */
  const entries = async (id: string): Promise<Line[][]> => {
    const rows = (await sql(
      o.companyId,
      `SELECT e.number, l.account_id, l.debit_base::text AS debit, l.credit_base::text AS credit
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
        WHERE e.source_type = 'manufacturing.order' AND e.source_id = $1
        ORDER BY e.number, l.line_no`,
      [id],
    )) as { number: string; account_id: string; debit: string; credit: string }[];
    return [...new Set(rows.map((r) => r.number))].map((n) =>
      rows
        .filter((r) => r.number === n)
        .map((r) => ({
          code: codeOf[r.account_id]!,
          debit: Number(r.debit).toFixed(2),
          credit: Number(r.credit).toFixed(2),
        })),
    );
  };

  /** The standard stock: 100 flour at 2 and 50 sugar at 4. */
  const basics = () =>
    stockIn([
      { itemId: flour, qty: '100', unitCost: '2' },
      { itemId: sugar, qty: '50', unitCost: '4' },
    ]);

  return {
    o,
    s,
    acc,
    branch,
    wh,
    warehouse,
    tax,
    item,
    flour,
    sugar,
    cake,
    crepe,
    stockIn,
    basics,
    recipe,
    cakeRecipe,
    plan,
    act,
    order,
    m,
    finish,
    onHand,
    balance,
    books,
    entries,
  };
}

const dr = (code: string, n: number): Line => ({ code, debit: n.toFixed(2), credit: '0.00' });
const cr = (code: string, n: number): Line => ({ code, debit: '0.00', credit: n.toFixed(2) });

describe('manufacturing: recipes', () => {
  it('saves a recipe, converts units and waste, and estimates cost and margin', async () => {
    const c = await factory();
    await send(c.s, 'put', `/v1/inventory/items/${c.flour}/units`, {
      units: [{ unit: 'bag', factor: '10' }],
    }).expect(200);
    const base = { outputQty: '10', lines: [{ itemId: c.flour, qty: '1' }] };
    const refused = async (body: object, code: string) => {
      const res = await send(c.s, 'post', '/v1/manufacturing/recipes', body);
      expect(res.body.code).toBe(code);
    };
    await refused(
      { ...base, itemId: c.cake, lines: [{ itemId: c.cake, qty: '1' }] },
      'RECIPE_USES_ITSELF',
    );
    await refused(
      { ...base, itemId: c.cake, lines: [...base.lines, ...base.lines] },
      'DUPLICATE_ITEM',
    );
    await refused(
      { ...base, itemId: c.cake, lines: [{ itemId: c.crepe, qty: '1' }] },
      'ITEM_NOT_STOCKABLE',
    );
    await refused(
      { ...base, itemId: c.cake, lines: [{ itemId: c.flour, qty: '1', unit: 'box' }] },
      'UNIT_NOT_FOUND',
    );
    await refused({ ...base, itemId: c.crepe, labourCost: '1' }, 'RECIPE_COSTS_NOT_ALLOWED');
    const milk = await c.item('MILK', { tracking: 'batch' });
    await refused(
      { ...base, itemId: c.crepe, lines: [{ itemId: milk, qty: '1' }] },
      'RECIPE_ITEM_TRACKED',
    );

    // Never received: there is no cost to estimate.
    const id = await c.recipe(c.cake, {
      outputQty: '10',
      labourCost: '2',
      lines: [{ itemId: c.flour, qty: '1', unit: 'bag', wastePct: '20' }],
    });
    await refused({ ...base, itemId: c.cake }, 'RECIPE_EXISTS');
    let got = (await get(c.s, `/v1/manufacturing/recipes/${id}`).expect(200)).body;
    expect(got).toMatchObject({ cost: null, unitCost: null, margin: null, missingCost: true });
    await c.basics();
    got = (await get(c.s, `/v1/manufacturing/recipes/${id}`).expect(200)).body;
    // 1 bag of 10 with a fifth wasted takes 12.5 at 2, plus 2 of labour.
    expect(got).toMatchObject({
      kind: 'produce',
      cost: '27.00',
      unitCost: '2.700000',
      margin: '66.25',
      missingCost: false,
      lines: [{ unit: 'bag', factor: '10', qty: '1', baseQty: '12.500000', cost: '25.000000' }],
    });
    const list = (await get(c.s, '/v1/manufacturing/recipes?q=cak').expect(200)).body;
    expect(list).toMatchObject([{ id, lineCount: 1, item: { sku: 'CAKE', salePrice: '8' } }]);
    expect(list[0].lines).toBeUndefined();

    const cand = (await get(c.s, '/v1/manufacturing/recipes/candidates').expect(200)).body;
    expect(cand.products.map((p: { sku: string }) => p.sku)).toEqual([
      'CREPE',
      'FLOUR',
      'MILK',
      'SUGAR',
    ]);
    expect(cand.materials.find((p: { sku: string }) => p.sku === 'FLOUR').units).toEqual([
      { unit: 'bag', factor: '10' },
    ]);

    await send(c.s, 'put', `/v1/manufacturing/recipes/${id}`, {
      outputQty: '5',
      isActive: false,
      lines: [{ itemId: c.sugar, qty: '1' }],
    }).expect(200);
    got = (await get(c.s, `/v1/manufacturing/recipes/${id}`).expect(200)).body;
    expect(got).toMatchObject({ isActive: false, outputQty: '5', labourCost: '2' });
    await send(c.s, 'delete', `/v1/manufacturing/recipes/${id}`).expect(204);
    await get(c.s, `/v1/manufacturing/recipes/${id}`).expect(404);
  });
});

describe('manufacturing: production orders', () => {
  it('plans, starts and finishes with an exact journal and stock value', async () => {
    const c = await factory();
    await c.basics();
    await c.cakeRecipe();
    const { id, number } = await c.plan('20');
    expect(number).toMatch(new RegExp(`^MO-.+-${YEAR}-000001$`));
    let o = await c.order(id);
    expect(o).toMatchObject({ status: 'planned', labourCost: '40', overheadCost: '20' });
    expect(o.materials).toMatchObject([
      { sku: 'FLOUR', plannedQty: '10', onHand: '100', short: '0', consumed: [] },
      { sku: 'SUGAR', plannedQty: '4' },
    ]);

    const materials = [c.m(c.flour, '10'), c.m(c.sugar, '4')];
    await c.act(id, 'start', { date: day(1), materials }).expect(400);
    await c.act(id, 'start', { date: TODAY, materials }).expect(200);
    await c.books();
    expect(await c.balance('1108')).toBe(36);
    expect((await c.act(id, 'start', { date: TODAY, materials })).body.code).toBe('ORDER_NOT_OPEN');
    expect((await c.finish(id, materials, '20', { date: day(-1) })).body.code).toBe(
      'DATE_BEFORE_START',
    );
    await c.finish(id, materials, '20', { scrapQty: '1' }).expect(200);
    await c.books();
    expect(await c.entries(id)).toEqual([
      [dr('1108', 36), cr('1104', 36)],
      [dr('1104', 96), cr('1108', 36), cr('5110', 60)],
    ]);
    expect(await c.onHand(c.cake)).toEqual(['20', 96]);
    o = await c.order(id);
    expect(o).toMatchObject({
      status: 'done',
      producedQty: '20',
      scrapQty: '1',
      materialCost: '36',
      productCost: '96',
      unitCost: '4.800000',
      outputs: [{ qty: '20', cost: '96' }],
    });
    expect(o.entries).toHaveLength(2);
    expect(o.materials[0].consumed).toEqual([{ lotCode: null, qty: '10', cost: '20' }]);
    const list = (await get(c.s, '/v1/manufacturing/orders?status=done&q=CAK').expect(200)).body;
    expect(list).toMatchObject([{ id, productCost: '96', finishedOn: TODAY, short: false }]);
  });

  it('takes more or returns material at the finish', async () => {
    const c = await factory();
    await c.basics();
    await c.cakeRecipe();
    const { id } = await c.plan('20');
    await c
      .act(id, 'start', { date: TODAY, materials: [c.m(c.flour, '10'), c.m(c.sugar, '4')] })
      .expect(200);
    // Two more flour, one sugar back: 36 in progress + 4 - 4, plus 30 of absorbed costs.
    await c
      .finish(id, [c.m(c.flour, '12'), c.m(c.sugar, '3')], '18', {
        labourCost: '25',
        overheadCost: '5',
      })
      .expect(200);
    await c.books();
    expect((await c.entries(id))[1]).toEqual([
      dr('1104', 70),
      cr('1104', 4),
      cr('1108', 36),
      cr('5110', 30),
    ]);
    expect(await c.onHand(c.flour)).toEqual(['88', 176]);
    expect(await c.onHand(c.sugar)).toEqual(['47', 188]);
    expect(await c.onHand(c.cake)).toEqual(['18', 66]);
  });

  it('finishes straight from planned without WIP and asks only for the accounts it needs', async () => {
    const c = await factory({ settings: false });
    await c.basics();
    await c.cakeRecipe();
    const { id } = await c.plan('10');
    const materials = [c.m(c.flour, '5'), c.m(c.sugar, '2')];
    expect((await c.act(id, 'start', { date: TODAY, materials })).body).toMatchObject({
      code: 'MFG_ACCOUNT_MISSING',
      account: 'wip',
    });
    expect((await c.finish(id, materials, '10')).body).toMatchObject({
      code: 'MFG_ACCOUNT_MISSING',
      account: 'absorbed',
    });
    // Nothing was left behind by the refusals.
    expect(await c.onHand(c.flour)).toEqual(['100', 200]);
    const free = { labourCost: '0', overheadCost: '0' };
    expect((await c.finish(id, [], '10', free)).body.code).toBe('ORDER_HAS_NO_COST');
    expect((await c.finish(id, materials, '10', { ...free, date: day(1) })).body.code).toBe(
      'FUTURE_DATE',
    );
    await c.finish(id, materials, '10', free).expect(200);
    await c.books();
    expect(await c.entries(id)).toEqual([[dr('1104', 18), cr('1104', 18)]]);
  });

  it('cancelling returns what was issued, whatever the settings say by then', async () => {
    const c = await factory();
    // Costs that do not divide evenly.
    await c.stockIn([
      { itemId: c.flour, qty: '3', unitCost: '3.333333' },
      { itemId: c.sugar, qty: '7', unitCost: '0.142857' },
    ]);
    await c.cakeRecipe();
    const { id } = await c.plan('2');
    await c
      .act(id, 'start', { date: TODAY, materials: [c.m(c.flour, '1'), c.m(c.sugar, '2')] })
      .expect(200);
    await c.books();
    const settings = (await get(c.s, '/v1/manufacturing/settings').expect(200)).body;
    await send(c.s, 'put', '/v1/manufacturing/settings', {
      wipAccountId: null,
      absorbedAccountId: settings.absorbedAccountId,
      varianceAccountId: null,
    }).expect(200);
    await c.act(id, 'cancel', { reason: 'mistake' }).expect(200);
    await c.books();
    expect((await c.onHand(c.flour))[0]).toBe('3');
    const o = await c.order(id);
    expect(o).toMatchObject({ status: 'cancelled', closeReason: 'mistake' });
    expect(o.materials[0].consumed).toEqual([]);
    expect((await c.act(id, 'cancel')).body.code).toBe('ORDER_NOT_OPEN');

    const planned = await c.plan('1');
    await c.act(planned.id, 'cancel').expect(200);
    expect((await c.order(planned.id)).entries).toEqual([]);
  });

  it('reverses with the difference as a variance, and never a product already used', async () => {
    const c = await factory();
    await send(c.s, 'patch', '/v1/inventory/settings', {
      negativeStockPolicy: 'allow_with_warning',
    }).expect(200);
    await c.basics();
    // 10 cakes already in stock at 10, so the average leaves the order's own cost behind.
    await c.stockIn([{ itemId: c.cake, qty: '10', unitCost: '10' }]);
    await c.cakeRecipe();
    const materials = [c.m(c.flour, '5'), c.m(c.sugar, '2')];
    const { id } = await c.plan('10');
    const back = { date: TODAY, reason: 'wrong batch', expectedNo: 1 };
    expect((await c.act(id, 'reverse', { ...back, expectedNo: 0 })).body.code).toBe(
      'ORDER_NOT_DONE',
    );
    await c.finish(id, materials, '10').expect(200);
    await c.books();
    expect((await c.act(id, 'reverse', { ...back, date: day(-1) })).body.code).toBe(
      'DATE_BEFORE_START',
    );
    await c.act(id, 'reverse', back).expect(200);
    await c.books();
    // (100 + 48) / 20 = 7.4 each leaves: 74 out for 48 back.
    expect((await c.entries(id))[1]).toEqual([
      dr('1104', 18),
      dr('5110', 30),
      cr('1104', 74),
      dr('5111', 26),
    ]);
    expect(await c.onHand(c.flour)).toEqual(['100', 200]);
    expect(await c.order(id)).toMatchObject({ status: 'reversed', reversedOn: TODAY });

    const second = await c.plan('10');
    await c.finish(second.id, materials, '10').expect(200);
    const out = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'adjustment',
        warehouseId: c.wh,
        date: TODAY,
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.cake, qty: '-15' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/inventory/adjustments/${out}/post`).expect(200);
    expect((await c.act(second.id, 'reverse', back)).body.code).toBe('PRODUCT_ALREADY_USED');
    await c.books();
  });

  it('keeps the books when production covers or causes negative stock', async () => {
    const c = await factory();
    await send(c.s, 'patch', '/v1/inventory/settings', {
      negativeStockPolicy: 'allow_with_warning',
    }).expect(200);
    await c.basics();
    await c.cakeRecipe();
    // More flour than there is: the shortage is costed at the last cost.
    const { id } = await c.plan('10');
    await c.act(id, 'start', { date: TODAY, materials: [c.m(c.flour, '110')] }).expect(200);
    await c.books();
    await c.stockIn([{ itemId: c.flour, qty: '20', unitCost: '3' }]);
    await c.books();
    await c.finish(id, [c.m(c.flour, '5')], '10').expect(200);
    await c.books();

    // Cakes sold before they were produced: the receipt corrects their cost.
    const out = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'adjustment',
        warehouseId: c.wh,
        date: TODAY,
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.cake, qty: '-14' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/inventory/adjustments/${out}/post`).expect(200);
    const next = await c.plan('10');
    await c.finish(next.id, [c.m(c.sugar, '10')], '10').expect(200);
    await c.books();
  });

  it('moves batches in and out and makes a serial product', async () => {
    const c = await factory();
    const milk = await c.item('MILK', { tracking: 'batch' });
    const oven = await c.item('OVEN', { tracking: 'serial' });
    await c.stockIn([
      { itemId: milk, qty: '5', unitCost: '2', lotCode: 'M1' },
      { itemId: milk, qty: '5', unitCost: '3', lotCode: 'M2' },
    ]);
    const { id } = await c.plan('2', { itemId: oven, materials: [{ itemId: milk, qty: '6' }] });
    let o = await c.order(id);
    expect(o.materials[0].lots).toMatchObject([
      { code: 'M1', qty: '5.0000' },
      { code: 'M2', qty: '5.0000' },
    ]);
    const lots = [c.m(milk, '4', 'M1'), c.m(milk, '2', 'M2')];
    expect((await c.act(id, 'start', { date: TODAY, materials: [c.m(milk, '1')] })).body.code).toBe(
      'LOT_REQUIRED',
    );
    expect(
      (await c.act(id, 'start', { date: TODAY, materials: [...lots, lots[0]] })).body.code,
    ).toBe('DUPLICATE_ITEM');
    await c.act(id, 'start', { date: TODAY, materials: lots }).expect(200);
    await c.books();
    const outputs = [
      { qty: '1', lotCode: 'SN1' },
      { qty: '1', lotCode: 'SN2' },
    ];
    // M1 takes one more, M2 goes back whole. Batches share the item's average, 2.5.
    await c
      .act(id, 'finish', { date: TODAY, materials: [c.m(milk, '5', 'M1')], outputs })
      .expect(200);
    await c.books();
    o = await c.order(id);
    expect(o.materials[0].consumed).toEqual([{ lotCode: 'M1', qty: '5', cost: '12.5' }]);
    expect(o.outputs).toMatchObject([
      { lotCode: 'SN1', cost: '6.25' },
      { lotCode: 'SN2', cost: '6.25' },
    ]);
    await c.act(id, 'reverse', { date: TODAY, reason: 'redo', expectedNo: 1 }).expect(200);
    await c.books();
    expect((await c.onHand(milk))[0]).toBe('10');
    expect((await c.onHand(oven))[0]).toBe('0');
  });

  it('follows the layers of a FIFO company', async () => {
    const c = await factory({ fifo: true });
    await c.stockIn([{ itemId: c.flour, qty: '4', unitCost: '1' }]);
    await c.stockIn([{ itemId: c.flour, qty: '10', unitCost: '3' }]);
    const { id } = await c.plan('1', { materials: [{ itemId: c.flour, qty: '6' }] });
    await c.act(id, 'start', { date: TODAY, materials: [c.m(c.flour, '6')] }).expect(200);
    expect(await c.balance('1108')).toBe(10);
    await c.finish(id, [c.m(c.flour, '3')], '3').expect(200);
    await c.books();
    expect(await c.onHand(c.flour)).toEqual(['11', 29]);
    await c.act(id, 'reverse', { date: TODAY, reason: 'redo', expectedNo: 1 }).expect(200);
    await c.books();
    expect(await c.onHand(c.flour)).toEqual(['14', 34]);
  });

  it('lets one of two finishes at once win', async () => {
    const c = await factory();
    await c.basics();
    const { id } = await c.plan('1', { materials: [{ itemId: c.flour, qty: '2' }] });
    const go = () => c.finish(id, [c.m(c.flour, '2')], '1').then((r) => r.status);
    expect((await Promise.all([go(), go()])).sort()).toEqual([200, 409]);
    await c.books();
    expect((await c.onHand(c.flour))[0]).toBe('98');
  });

  it('edits a plan, totals what is required and offers the choices', async () => {
    const c = await factory();
    await c.basics();
    const bare = await send(c.s, 'post', '/v1/manufacturing/orders', {
      itemId: c.cake,
      plannedQty: '1',
      warehouseId: c.wh,
      plannedDate: TODAY,
    });
    expect(bare.body.code).toBe('RECIPE_REQUIRED');
    await c.cakeRecipe();
    const other = (
      await send(c.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const far = await c.warehouse('FAR', other);
    const refused = await send(c.s, 'post', '/v1/manufacturing/orders', {
      itemId: c.cake,
      plannedQty: '1',
      warehouseId: c.wh,
      outputWarehouseId: far,
      plannedDate: TODAY,
    });
    expect(refused.body.code).toBe('WAREHOUSES_DIFFERENT_BRANCH');

    // A third of a batch rounds the materials up.
    const a = await c.plan('3.3333');
    expect((await c.order(a.id)).materials[0].plannedQty).toBe('1.6667');
    await send(c.s, 'patch', `/v1/manufacturing/orders/${a.id}`, { plannedQty: '300' }).expect(200);
    expect(await c.order(a.id)).toMatchObject({
      labourCost: '600',
      materials: [
        { plannedQty: '150', short: '50' },
        { plannedQty: '60', short: '10' },
      ],
    });
    await c.plan('20');
    const req = (await get(c.s, `/v1/manufacturing/requirements?warehouseId=${c.wh}`).expect(200))
      .body;
    expect(req).toMatchObject([
      { sku: 'FLOUR', required: '160', onHand: '100', short: '60', orders: 2 },
      { sku: 'SUGAR', required: '64', short: '14' },
    ]);
    // What is on a confirmed purchase order is no longer short; a draft one still is.
    const supplierId = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Vendor',
      }).expect(201)
    ).body.id as string;
    const order = (
      await send(c.s, 'post', '/v1/purchases/orders', {
        supplierId,
        warehouseId: c.wh,
        date: TODAY,
        lines: [{ itemId: req[0].itemId, qty: '45', unitPrice: '2', taxCodeId: c.tax }],
      }).expect(201)
    ).body.id as string;
    const short = async () =>
      (
        (await get(c.s, `/v1/manufacturing/requirements?warehouseId=${c.wh}`).expect(200)).body as {
          short: string;
          onOrder: string;
        }[]
      )[0]!;
    expect(await short()).toMatchObject({ short: '60', onOrder: '0' });
    await send(c.s, 'post', `/v1/purchases/orders/${order}/confirm`).expect(200);
    expect(await short()).toMatchObject({ short: '15', onOrder: '45' });
    const list = (await get(c.s, '/v1/manufacturing/orders').expect(200)).body;
    expect(list.map((o: { short: boolean }) => o.short).sort()).toEqual([false, true]);
    const options = (await get(c.s, '/v1/manufacturing/options').expect(200)).body;
    expect(options.products).toMatchObject([{ id: c.cake, outputQty: '10' }]);
    expect(options.warehouses).toHaveLength(2);
  });

  it('creates the suggested accounts beside ones that are unsuitable', async () => {
    const c = await factory({ settings: false });
    const before = (await get(c.s, '/v1/manufacturing/settings').expect(200)).body;
    expect(before).toMatchObject({ saved: false, wipAccountId: c.acc['1108'] });
    await send(c.s, 'patch', `/v1/accounting/accounts/${c.acc['1108']}`, {
      isActive: false,
      version: 1,
    }).expect(200);
    const after = (await send(c.s, 'post', '/v1/manufacturing/settings/suggested').expect(200))
      .body;
    expect(after).toMatchObject({ saved: true, absorbedAccountId: c.acc['5110'] });
    const [made] = await sql(c.o.companyId, 'SELECT code FROM accounts WHERE id = $1', [
      after.wipAccountId,
    ]);
    // 1109 is the chart's own (gift card clearing), so the next free code is taken.
    expect(made.code).toBe('1110');
    // Code 5110 given to something else is not taken for the absorbed costs.
    const d = await factory({ settings: false });
    await send(d.s, 'patch', `/v1/accounting/accounts/${d.acc['5110']}`, {
      nameAr: 'إعلانات',
      nameEn: 'Advertising',
      version: 1,
    }).expect(200);
    const theirs = (await get(d.s, '/v1/manufacturing/settings').expect(200)).body;
    expect(theirs.absorbedAccountId).toBeNull();
    const made2 = (await send(d.s, 'post', '/v1/manufacturing/settings/suggested').expect(200))
      .body;
    expect(made2.absorbedAccountId).not.toBe(d.acc['5110']);
    expect(made2.varianceAccountId).not.toBeNull();

    const bad = await send(c.s, 'put', '/v1/manufacturing/settings', {
      wipAccountId: c.acc['1104'],
      absorbedAccountId: null,
      varianceAccountId: null,
    });
    expect(bad.body.code).toBe('ACCOUNT_INVALID');
  });
});

describe('manufacturing: parts, steps and by-products', () => {
  it('finishes in parts, each taking its share, and reverses the newest first', async () => {
    const f = await factory();
    await f.basics();
    await f.cakeRecipe();
    const { id } = await f.plan('10');
    const part = (qty: string, expectedNo = 0) =>
      f.finish(id, [], qty, { partial: true, expectedNo });
    await part('4').expect(409);
    await f.act(id, 'start', { date: TODAY, materials: [f.m(f.flour, '5'), f.m(f.sugar, '2')] });
    await part('10').expect(409);
    await part('4').expect(200);
    // A second click, or a screen left open, records nothing.
    expect((await part('4')).body.code).toBe('ORDER_CHANGED');
    await f.finish(id, [], '1', { partial: true }).expect(400);
    // WIP 18 and costs 30: four tenths of each.
    let o = await f.order(id);
    expect(o).toMatchObject({ status: 'in_progress', producedQty: '4', productCost: '19.2' });
    await f.books();
    await f.act(id, 'cancel', {}).expect(409);
    await f.finish(id, [f.m(f.flour, '5'), f.m(f.sugar, '2')], '6').expect(200);
    o = await f.order(id);
    expect(o).toMatchObject({ status: 'done', producedQty: '10', productCost: '48' });
    await f.books();

    const reverse = (expectedNo: number) =>
      f.act(id, 'reverse', { date: TODAY, reason: 'wrong', expectedNo });
    await reverse(2).expect(200);
    expect((await reverse(2)).body.code).toBe('ORDER_CHANGED');
    o = await f.order(id);
    expect(o).toMatchObject({ status: 'in_progress', producedQty: '4' });
    await f.books();
    await reverse(1).expect(200);
    await f.books();
    await reverse(0).expect(409);
    await f.act(id, 'cancel', {}).expect(200);
    await f.books();
    expect(await f.onHand(f.flour)).toEqual(['100', 200]);
    expect(await f.onHand(f.cake)).toEqual(['0', 0]);
  });

  it('costs labour from the actual time of the steps and deducts by-products', async () => {
    const f = await factory();
    await f.basics();
    const centre = (
      await send(f.s, 'post', '/v1/manufacturing/settings/work-centres', {
        name: 'Oven',
        hourlyCost: '60',
      }).expect(201)
    ).body.id;
    const crumbs = await f.item('CRUMBS');
    await f.recipe(f.cake, {
      outputQty: '10',
      labourCost: '999',
      lines: [{ itemId: f.flour, qty: '5' }],
      steps: [{ name: 'bake', workCentreId: centre, minutes: '30' }],
      byProducts: [{ itemId: crumbs, qty: '2', unitValue: '1.5' }],
    });
    const { id } = await f.plan('10');
    let o = await f.order(id);
    expect(o.labourCost).toBe('30');
    await f.finish(id, [f.m(f.flour, '5')], '10', { labourCost: '1' }).expect(400);
    await f
      .finish(id, [f.m(f.flour, '5')], '10', { steps: [{ no: 1, minutes: '45' }] })
      .expect(200);
    o = await f.order(id);
    // 10 of flour, 45 of time, less 3 of crumbs.
    expect(o).toMatchObject({ labourCost: '45', productCost: '52' });
    expect(await f.onHand(crumbs)).toEqual(['2', 3]);
    await f.books();
    await f.act(id, 'reverse', { date: TODAY, reason: 'wrong', expectedNo: 1 }).expect(200);
    expect(await f.onHand(crumbs)).toEqual(['0', 0]);
    await f.books();
  });

  it('suggests what a sales order lacks and makes the order for it', async () => {
    const f = await factory();
    await f.basics();
    await f.cakeRecipe();
    const customer = (
      await send(f.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'C1',
        nameEn: 'C1',
      }).expect(201)
    ).body.id;
    const so = (
      await send(f.s, 'post', '/v1/sales/orders', {
        customerId: customer,
        warehouseId: f.wh,
        date: TODAY,
        lines: [{ itemId: f.cake, qty: '12', unitPrice: '8', taxCodeId: f.tax }],
      }).expect(201)
    ).body.id;
    const shortages = async () =>
      (await get(f.s, `/v1/manufacturing/sales-orders/${so}/shortages`).expect(200)).body.lines;
    expect(await shortages()).toMatchObject([{ required: '12', missing: '12' }]);
    await f.plan('5', { salesOrderId: so });
    expect(await shortages()).toMatchObject([{ inProduction: '5', missing: '7' }]);
  });
});

describe('manufacturing: work in progress account and plan changes', () => {
  it('uses the settings account when the start cost nothing, and keeps to it', async () => {
    const f = await factory();
    await f.basics();
    const water = await f.item('WATER');
    // Free water, beside something with a value: an adjustment worth nothing is refused.
    await f.stockIn([
      { itemId: water, qty: '10', unitCost: '0' },
      { itemId: f.flour, qty: '1', unitCost: '2' },
    ]);
    await f.cakeRecipe();
    const { id } = await f.plan('10');
    await f.act(id, 'start', { date: TODAY, materials: [f.m(water, '1')] }).expect(200);
    await f.finish(id, [], '4', { partial: true, expectedNo: 0 }).expect(200);
    await f.finish(id, [f.m(water, '1'), f.m(f.flour, '5')], '6').expect(200);
    const back = (expectedNo: number) =>
      f.act(id, 'reverse', { date: TODAY, reason: 'wrong', expectedNo });
    await back(2).expect(200);
    await f.books();
    await back(1).expect(200);
    const settings = (await get(f.s, '/v1/manufacturing/settings').expect(200)).body;
    await send(f.s, 'put', '/v1/manufacturing/settings', {
      wipAccountId: null,
      absorbedAccountId: settings.absorbedAccountId,
      varianceAccountId: settings.varianceAccountId,
    }).expect(200);
    await f.act(id, 'cancel', {}).expect(200);
    // 1108 is emptied although the settings no longer name it.
    await f.books();
  });

  it('scales the routing of an order whose recipe was deleted', async () => {
    const f = await factory();
    const centre = (
      await send(f.s, 'post', '/v1/manufacturing/settings/work-centres', {
        name: 'Oven',
        hourlyCost: '60',
      }).expect(201)
    ).body.id;
    const crumbs = await f.item('CRUMBS');
    const recipe = await f.recipe(f.cake, {
      outputQty: '10',
      lines: [{ itemId: f.flour, qty: '5' }],
      steps: [{ name: 'bake', workCentreId: centre, minutes: '30' }],
      byProducts: [{ itemId: crumbs, qty: '2', unitValue: '1' }],
    });
    const { id } = await f.plan('10');
    await send(f.s, 'delete', `/v1/manufacturing/recipes/${recipe}`).expect(204);
    await send(f.s, 'patch', `/v1/manufacturing/orders/${id}`, { plannedQty: '30' }).expect(200);
    expect(await f.order(id)).toMatchObject({
      labourCost: '90',
      steps: [{ plannedMinutes: '90' }],
      byProducts: [{ id: crumbs, plannedQty: '6' }],
    });
  });
});

describe('manufacturing: consumption on sale', () => {
  async function shop() {
    const c = await factory();
    await c.basics();
    await c.recipe(c.crepe, {
      outputQty: '2',
      lines: [
        { itemId: c.flour, qty: '1' },
        { itemId: c.sugar, qty: '0.5', wastePct: '50' },
      ],
    });
    const customer = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Customer',
      }).expect(201)
    ).body.id as string;
    const sell = async (qty: string) => {
      const id = (
        await send(c.s, 'post', '/v1/sales/invoices', {
          customerId: customer,
          warehouseId: c.wh,
          date: TODAY,
          lines: [{ itemId: c.crepe, qty, unitPrice: '10', taxCodeId: c.tax }],
        }).expect(201)
      ).body.id as string;
      await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
      return id;
    };
    return { ...c, customer, sell };
  }

  it('takes the ingredients of a dish and keeps them when it is credited', async () => {
    const c = await shop();
    const id = await c.sell('4');
    // Two batches: 2 flour at 2 and 2 sugar (half of it wasted) at 4.
    expect(await c.onHand(c.flour)).toEqual(['98', 196]);
    expect(await c.onHand(c.sugar)).toEqual(['48', 192]);
    expect(await c.balance('5101')).toBe(12);
    await c.books();

    const note = (
      await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId: id,
        date: TODAY,
        reason: 'cold',
        lines: [{ invoiceLineNo: 1, qty: '4' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    expect(await c.onHand(c.flour)).toEqual(['98', 196]);
    expect(await c.balance('5101')).toBe(12);
    await c.books();

    await send(c.s, 'put', '/v1/subscription/modules', {
      modules: ['accounting', 'sales', 'inventory'],
    }).expect(200);
    await c.sell('2');
    expect(await c.onHand(c.flour)).toEqual(['98', 196]);
    await get(c.s, '/v1/manufacturing/recipes').expect(403);
  });

  it('never loses a till sale for a short ingredient', async () => {
    const c = await shop();
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const device = (
      await send(c.s, 'post', '/v1/pos/devices', {
        code: 'T1',
        name: 'Till',
        warehouseId: c.wh,
        cashAccountId: c.acc['1101'],
        customerId: c.customer,
        publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/pos/devices/${device}/blocks`, { size: 20 }).expect(201);
    const shiftId = (
      await send(c.s, 'post', `/v1/pos/devices/${device}/shifts`, { cash: '0' }).expect(201)
    ).body.id as string;
    // 300 crêpes need 150 flour and 150 sugar.
    const payload = JSON.stringify({
      deviceId: device,
      shiftId,
      clientTxnId: randomUUID(),
      seq: 1,
      prevHash: '',
      soldAt: new Date().toISOString(),
      total: '3450',
      lines: [{ itemId: c.crepe, qty: '300', unitPrice: '10', taxCodeId: c.tax }],
    });
    const signature = sign('sha256', Buffer.from(payload), {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    const res = await send(c.s, 'post', `/v1/pos/devices/${device}/sync`, {
      sales: [{ payload, signature }],
    }).expect(200);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['posted']);
    expect((await c.onHand(c.flour))[0]).toBe('-50');
    expect((await c.onHand(c.sugar))[0]).toBe('-100');
    await c.books();
  });
});

describe('manufacturing: guards and access', () => {
  it('keeps the items a recipe relies on usable', async () => {
    const c = await factory();
    await c.cakeRecipe();
    const butter = await c.item('BUTTER');
    const dish = await c.recipe(c.crepe, {
      outputQty: '1',
      lines: [{ itemId: butter, qty: '1' }],
    });
    const patch = (id: string, body: object) =>
      send(c.s, 'patch', `/v1/inventory/items/${id}`, body);
    expect((await patch(c.flour, { isActive: false })).body.code).toBe('ITEM_IN_RECIPE');
    expect((await patch(butter, { tracking: 'batch' })).body.code).toBe('ITEM_IN_RECIPE');
    // A production order names its lots, so its materials may become tracked.
    await patch(c.sugar, { tracking: 'batch' }).expect(200);
    await patch(butter, { tracking: 'none', nameAr: 'زبدة' }).expect(200);
    await send(c.s, 'put', `/v1/manufacturing/recipes/${dish}`, {
      outputQty: '1',
      isActive: false,
      lines: [{ itemId: butter, qty: '1' }],
    }).expect(200);
    await patch(butter, { isActive: false }).expect(200);
  });

  it('hides costs, checks each permission and keeps companies apart', async () => {
    const c = await factory();
    await c.basics();
    const recipeId = await c.cakeRecipe();
    const { id } = await c.plan('10');
    const materials = [c.m(c.flour, '5'), c.m(c.sugar, '2')];
    await c.act(id, 'start', { date: TODAY, materials }).expect(200);

    const worker = await member(c.o, `worker${seq}@mfg.example.com`, [
      'manufacturing.recipes.view',
      'manufacturing.recipes.manage',
      'manufacturing.orders.view',
      'manufacturing.orders.manage',
    ]);
    const recipe = (await get(worker, `/v1/manufacturing/recipes/${recipeId}`).expect(200)).body;
    expect(recipe).toMatchObject({
      cost: null,
      unitCost: null,
      margin: null,
      labourCost: null,
      overheadCost: null,
      lines: [{ unitCost: null, cost: null }, { unitCost: null }],
    });
    const lines = [{ itemId: c.flour, qty: '5' }];
    const denied = await send(worker, 'put', `/v1/manufacturing/recipes/${recipeId}`, {
      outputQty: '10',
      labourCost: '1',
      lines,
    });
    expect(denied.body).toMatchObject({
      code: 'PERMISSION_DENIED',
      permission: 'manufacturing.costs.view',
    });
    await send(worker, 'put', `/v1/manufacturing/recipes/${recipeId}`, {
      outputQty: '10',
      lines,
    }).expect(200);
    const finish = { date: TODAY, materials, outputs: [{ qty: '10' }] };
    await send(worker, 'post', `/v1/manufacturing/orders/${id}/finish`, {
      ...finish,
      overheadCost: '0',
    }).expect(403);
    await send(worker, 'post', `/v1/manufacturing/orders/${id}/finish`, finish).expect(200);
    const seen = (await get(worker, `/v1/manufacturing/orders/${id}`).expect(200)).body;
    expect(seen).toMatchObject({
      labourCost: null,
      materialCost: null,
      productCost: null,
      unitCost: null,
      materials: [{ consumed: [{ cost: null }] }, { consumed: [{ cost: null }] }],
      outputs: [{ cost: null }],
    });
    // The planned labour and overhead were kept.
    expect((await c.order(id)).productCost).toBe('48');
    await c.books();
    await send(worker, 'post', `/v1/manufacturing/orders/${id}/reverse`, {
      date: TODAY,
      reason: 'x',
      expectedNo: 1,
    }).expect(403);
    await send(worker, 'post', '/v1/manufacturing/settings/suggested').expect(403);

    const outsider = await member(c.o, `outsider${seq}@mfg.example.com`, ['branches.view']);
    await get(outsider, '/v1/manufacturing/recipes').expect(403);
    await get(outsider, '/v1/manufacturing/orders').expect(403);
    await get(outsider, '/v1/manufacturing/settings').expect(403);

    const b = await factory();
    await get(b.s, `/v1/manufacturing/orders/${id}`).expect(404);
    await get(b.s, `/v1/manufacturing/recipes/${recipeId}`).expect(404);
    await b.act(id, 'reverse', { date: TODAY, reason: 'x', expectedNo: 1 }).expect(404);
    await send(b.s, 'delete', `/v1/manufacturing/recipes/${recipeId}`).expect(404);
    expect((await get(b.s, '/v1/manufacturing/orders').expect(200)).body).toEqual([]);
    const theirs = await send(b.s, 'post', '/v1/manufacturing/recipes', {
      itemId: b.cake,
      outputQty: '1',
      lines: [{ itemId: c.flour, qty: '1' }],
    });
    expect(theirs.body.code).toBe('ITEM_NOT_STOCKABLE');
    const crossed = await send(b.s, 'post', '/v1/manufacturing/orders', {
      itemId: b.cake,
      plannedQty: '1',
      warehouseId: c.wh,
      plannedDate: TODAY,
      materials: [],
    });
    expect(crossed.body.code).toBe('WAREHOUSE_NOT_FOUND');
  });
});

describe('manufacturing: quality inspection', () => {
  const plan = (c: Co, itemId: string, stage: 'receipt' | 'production', checks?: object[]) =>
    send(c.s, 'put', `/v1/manufacturing/quality/plans/${itemId}/${stage}`, {
      checks: checks ?? [
        { name: 'الرطوبة', kind: 'measure', max: '14' },
        { name: 'المظهر', kind: 'pass' },
      ],
    });
  const inspect = (c: Co, body: object) =>
    send(c.s, 'post', '/v1/manufacturing/quality/inspections', body);
  const waiting = async (c: Co) =>
    (await get(c.s, '/v1/manufacturing/quality/waiting').expect(200)).body as Record<
      string,
      string
    >[];

  async function receipt(c: Co, qty: string) {
    await send(c.s, 'put', '/v1/purchases/settings', { expenseAccountId: c.acc['5101'] });
    const supplierId = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'QS1',
        nameAr: 'مورد',
        nameEn: 'Vendor',
      }).expect(201)
    ).body.id as string;
    const orderId = (
      await send(c.s, 'post', '/v1/purchases/orders', {
        supplierId,
        warehouseId: c.wh,
        date: TODAY,
        lines: [{ itemId: c.flour, qty, unitPrice: '2', taxCodeId: c.tax }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/purchases/orders/${orderId}/confirm`).expect(200);
    const lineId = (await get(c.s, `/v1/purchases/orders/${orderId}`).expect(200)).body.lines[0]
      .id as string;
    const id = (
      await send(c.s, 'post', '/v1/purchases/receipts', {
        orderId,
        date: TODAY,
        lines: [{ orderLineId: lineId, qty }],
      }).expect(201)
    ).body.id as string;
    return { id, lineId, supplierId };
  }

  it('holds a goods receipt until it is inspected and takes in what was accepted', async () => {
    const c = await factory();
    await plan(c, c.flour, 'receipt').expect(200);
    const r = await receipt(c, '100');
    const post = () => send(c.s, 'post', `/v1/purchases/receipts/${r.id}/post`);
    expect((await post().expect(409)).body.code).toBe('INSPECTION_REQUIRED');
    expect(await waiting(c)).toMatchObject([
      { stage: 'receipt', receiptId: r.id, qty: '100', orderLineId: r.lineId },
    ]);
    const body = {
      stage: 'receipt',
      receiptId: r.id,
      orderLineId: r.lineId,
      inspectedQty: '100',
      acceptedQty: '90',
      answers: [
        { name: 'الرطوبة', value: '15' },
        { name: 'المظهر', passed: true },
      ],
    };
    expect((await inspect(c, body).expect(400)).body.code).toBe('CONCESSION_NEEDS_NOTE');
    await inspect(c, { ...body, note: 'رطوبة أعلى، قُبلت الكمية السليمة' }).expect(201);
    expect((await inspect(c, body).expect(409)).body.code).toBe('INSPECTION_LINE_CHANGED');
    expect(await waiting(c)).toEqual([]);
    await post().expect(200);
    expect(await c.onHand(c.flour)).toEqual(['90', 180]);
    const [row] = (await get(c.s, '/v1/manufacturing/quality/inspections').expect(200)).body;
    expect(row).toMatchObject({ inspectedQty: '100', acceptedQty: '90', rejectedQty: '10' });
    expect(row.results).toMatchObject([{ passed: false }, { passed: true }]);
    expect((await inspect(c, body).expect(409)).body.code).toBe('INSPECTION_TOO_LATE');
  });

  it('refuses an empty receipt after full rejection and a direct invoice of inspected goods', async () => {
    const c = await factory();
    await plan(c, c.flour, 'receipt').expect(200);
    const r = await receipt(c, '10');
    await inspect(c, {
      stage: 'receipt',
      receiptId: r.id,
      orderLineId: r.lineId,
      inspectedQty: '10',
      acceptedQty: '0',
      answers: [
        { name: 'الرطوبة', value: '20' },
        { name: 'المظهر', passed: false },
      ],
    }).expect(201);
    const post = await send(c.s, 'post', `/v1/purchases/receipts/${r.id}/post`).expect(409);
    expect(post.body.code).toBe('RECEIPT_EMPTY');
    const invoice = (
      await send(c.s, 'post', '/v1/purchases/invoices', {
        supplierId: r.supplierId,
        warehouseId: c.wh,
        date: TODAY,
        supplierRef: 'Q-1',
        lines: [{ itemId: c.flour, qty: '1', unitPrice: '2', taxCodeId: c.tax }],
      }).expect(201)
    ).body.id as string;
    const res = await send(c.s, 'post', `/v1/purchases/invoices/${invoice}/post`).expect(409);
    expect(res.body.code).toBe('INSPECTION_NEEDS_RECEIPT');
  });

  it('holds each production run until it is inspected, and each inspection serves once', async () => {
    const c = await factory();
    await c.basics();
    await c.cakeRecipe();
    await plan(c, c.cake, 'production', [{ name: 'الوزن', kind: 'measure', min: '1' }]).expect(200);
    const { id } = await c.plan('10');
    await c.act(id, 'start', { date: TODAY, materials: [c.m(c.flour, '5')] }).expect(200);
    const part = (qty: string, expectedNo: number) =>
      c.act(id, 'finish', {
        date: TODAY,
        materials: [],
        outputs: [{ qty }],
        partial: true,
        expectedNo,
      });
    expect((await part('4', 0).expect(409)).body.code).toBe('INSPECTION_REQUIRED');
    const insp = (acceptedQty: string) =>
      inspect(c, {
        stage: 'production',
        orderId: id,
        inspectedQty: '4',
        acceptedQty,
        answers: [{ name: 'الوزن', value: '2' }],
      });
    await insp('4').expect(201);
    expect((await part('3', 0).expect(409)).body.code).toBe('INSPECTION_QTY_MISMATCH');
    await part('4', 0).expect(200);
    expect((await part('2', 1).expect(409)).body.code).toBe('INSPECTION_REQUIRED');
  });

  it('keeps plans and inspections to those allowed, and to their own company', async () => {
    const c = await factory();
    const clerk = await member(c.o, `quality${seq}@mfg.example.com`, [
      'manufacturing.quality.view',
    ]);
    await get(clerk, '/v1/manufacturing/quality/plans').expect(200);
    await send(clerk, 'put', `/v1/manufacturing/quality/plans/${c.flour}/receipt`, {
      checks: [{ name: 'x', kind: 'pass' }],
    }).expect(403);
    await plan(c, c.crepe, 'receipt').expect(400);
    await plan(c, c.flour, 'receipt', [{ name: 'x', kind: 'measure' }]).expect(400);
    const other = await factory();
    await plan(c, c.flour, 'receipt').expect(200);
    expect((await get(other.s, '/v1/manufacturing/quality/plans').expect(200)).body).toEqual([]);
    await plan(other, c.flour, 'receipt').expect(400);
  });
});

describe('manufacturing: subcontracting', () => {
  it('carries the fee into the product and clears it with the subcontractor invoice', async () => {
    const c = await factory();
    await c.basics();
    await c.cakeRecipe();
    await send(c.s, 'put', '/v1/purchases/settings', { expenseAccountId: c.acc['5101'] });
    const supplier = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'SUB',
        nameAr: 'مصنع خارجي',
        nameEn: 'Maker',
      }).expect(201)
    ).body.id as string;
    const service = await c.item('MAKING', { isStocked: false });
    const { id, number } = await c.plan('10', { subcontractorId: supplier, subcontractFee: '60' });
    const before = await c.order(id);
    expect(before).toMatchObject({ labourCost: '60', subcontractor: { id: supplier }, steps: [] });
    await c.finish(id, [c.m(c.flour, '5'), c.m(c.sugar, '2')], '10').expect(200);
    const done = await c.order(id);
    // 5 flour at 2, 2 sugar at 4, 60 fee, 10 overhead.
    expect(Number(done.productCost)).toBe(88);
    const absorbedBefore = await c.balance('5110');
    expect(absorbedBefore).toBe(-70);
    const bill = await send(c.s, 'post', `/v1/manufacturing/orders/${id}/subcontract-invoice`, {
      itemId: service,
      taxCodeId: c.tax,
      supplierRef: 'INV-7',
      date: TODAY,
      amount: '60',
    }).expect(201);
    await send(c.s, 'post', `/v1/purchases/invoices/${bill.body.id}/post`).expect(200);
    // The service clears the fee from the absorbed costs, not the purchases expense.
    expect(await c.balance('5110')).toBe(-10);
    expect(await c.balance('5101')).toBe(0);
    expect((await c.order(id)).invoices).toMatchObject([{ id: bill.body.id, status: 'posted' }]);
    expect(number).toBeTruthy();
    await c.books();
    // Returning the bill puts the fee back in the absorbed costs.
    const back = await send(c.s, 'post', '/v1/purchases/returns', {
      invoiceId: bill.body.id,
      date: TODAY,
      reason: 'خطأ',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    }).expect(201);
    await send(c.s, 'post', `/v1/purchases/returns/${back.body.id}/post`).expect(200);
    expect(await c.balance('5110')).toBe(-70);
    expect(await c.balance('5101')).toBe(0);
    await c.books();
  });

  it('keeps an order whose subcontractor was billed, and drops the link of a late bill', async () => {
    const c = await factory();
    await c.basics();
    await c.cakeRecipe();
    await send(c.s, 'put', '/v1/purchases/settings', { expenseAccountId: c.acc['5101'] });
    const supplier = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'SUB',
        nameAr: 'مصنع خارجي',
        nameEn: 'Maker',
      }).expect(201)
    ).body.id as string;
    const service = await c.item('MAKING', { isStocked: false });
    const bill = async (order: string, ref: string) =>
      (
        await send(c.s, 'post', `/v1/manufacturing/orders/${order}/subcontract-invoice`, {
          itemId: service,
          taxCodeId: c.tax,
          supplierRef: ref,
          date: TODAY,
          amount: '60',
        }).expect(201)
      ).body.id as string;
    const billed = await c.plan('10', { subcontractorId: supplier, subcontractFee: '60' });
    await send(c.s, 'post', `/v1/purchases/invoices/${await bill(billed.id, 'A')}/post`).expect(
      200,
    );
    const refused = await send(c.s, 'post', `/v1/manufacturing/orders/${billed.id}/cancel`, {});
    expect(refused.body.code).toBe('ORDER_HAS_SUBCONTRACT_INVOICE');

    const late = await c.plan('10', { subcontractorId: supplier, subcontractFee: '60' });
    const draft = await bill(late.id, 'B');
    await send(c.s, 'post', `/v1/manufacturing/orders/${late.id}/cancel`, {}).expect(200);
    await send(c.s, 'post', `/v1/purchases/invoices/${draft}/post`).expect(200);
    // Only the first bill cleared absorbed costs; the late one is an ordinary expense.
    expect(await c.balance('5110')).toBe(60);
    expect(await c.balance('5101')).toBe(60);
    await c.books();
  });

  it('refuses a fee without a subcontractor, a stocked service and an unsubcontracted bill', async () => {
    const c = await factory();
    await c.cakeRecipe();
    const res = await send(c.s, 'post', '/v1/manufacturing/orders', {
      itemId: c.cake,
      plannedQty: '1',
      warehouseId: c.wh,
      plannedDate: TODAY,
      subcontractFee: '5',
    }).expect(400);
    expect(res.body.code).toBe('SUBCONTRACTOR_REQUIRED');
    const { id } = await c.plan('1');
    const bill = await send(c.s, 'post', `/v1/manufacturing/orders/${id}/subcontract-invoice`, {
      itemId: c.flour,
      taxCodeId: c.tax,
      supplierRef: 'X',
      date: TODAY,
      amount: '5',
    }).expect(409);
    expect(bill.body.code).toBe('ORDER_NOT_SUBCONTRACTED');
  });
});

describe('manufacturing: work centre scheduling', () => {
  it('lays open orders on the capacity and stops a centre whose machine is down', async () => {
    const f = await factory();
    await f.basics();
    const branch = (await get(f.s, '/v1/branches').expect(200)).body[0].id as string;
    const machine = (
      await send(f.s, 'post', '/v1/maintenance/equipment', {
        name: 'Mixer',
        branchId: branch,
      }).expect(201)
    ).body.id as string;
    const centre = (
      await send(f.s, 'post', '/v1/manufacturing/settings/work-centres', {
        name: 'Oven',
        hourlyCost: '60',
        dailyHours: '1',
        workDays: [0, 1, 2, 3, 4, 5, 6],
        equipmentId: machine,
      }).expect(201)
    ).body.id as string;
    await f.recipe(f.cake, {
      outputQty: '10',
      lines: [{ itemId: f.flour, qty: '5' }],
      steps: [{ name: 'bake', workCentreId: centre, minutes: '45' }],
    });
    const first = await f.plan('10');
    const second = await f.plan('10');
    const view = async () => (await get(f.s, '/v1/manufacturing/schedule').expect(200)).body;
    let v = await view();
    const [today, tomorrow] = v.dates as string[];
    expect(v.centres[0].days.slice(0, 2)).toMatchObject([
      { date: today, load: 60, capacity: 60 },
      { date: tomorrow, load: 30, capacity: 60 },
    ]);
    expect(v.orders).toMatchObject([
      { id: first.id, start: today, finish: today },
      { id: second.id, start: today, finish: tomorrow },
    ]);
    // Renaming the centre or switching it keeps its capacity.
    await send(f.s, 'put', `/v1/manufacturing/settings/work-centres/${centre}`, {
      name: 'Oven 1',
      hourlyCost: '60',
    }).expect(200);
    await send(f.s, 'post', '/v1/maintenance/orders', {
      equipmentId: machine,
      title: 'Broken',
      downFrom: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    }).expect(201);
    v = await view();
    expect(v.centres[0]).toMatchObject({ name: 'Oven 1', machine: { id: machine } });
    expect(v.centres[0].days[0]).toMatchObject({ load: 0, capacity: 0, stopped: true });
    expect(v.orders[0]).toMatchObject({ start: null, finish: null, late: true });
  });
});

describe('manufacturing: standard cost', () => {
  it('freezes the standard and splits the difference of a finished order', async () => {
    const c = await factory();
    await c.basics();
    await c.cakeRecipe();
    const set = await send(c.s, 'post', `/v1/manufacturing/standard-costs/${c.cake}`).expect(201);
    expect(set.body.id).toBeTruthy();
    const [row] = (await get(c.s, '/v1/manufacturing/standard-costs').expect(200)).body;
    // 5 flour at 2, 2 sugar at 4, 20 labour, 10 overhead, for 10 cakes.
    expect(row).toMatchObject({ itemId: c.cake, standard: { unitCost: '4.8' }, current: '4.8' });
    const { id } = await c.plan('10');
    // One more flour than the standard, and 5 more labour.
    await c
      .finish(id, [c.m(c.flour, '6'), c.m(c.sugar, '2')], '10', { labourCost: '25' })
      .expect(200);
    expect((await c.order(id)).variances).toEqual({
      standardCost: '48.00',
      price: '0.00',
      usage: '2.00',
      labour: '5.00',
      overhead: '0.00',
      total: '7.00',
    });
  });

  it('refuses a standard without a recipe or without a cost', async () => {
    const c = await factory();
    const none = await send(c.s, 'post', `/v1/manufacturing/standard-costs/${c.cake}`).expect(404);
    expect(none.body.code).toBe('RECIPE_NOT_FOUND');
    await c.cakeRecipe();
    const res = await send(c.s, 'post', `/v1/manufacturing/standard-costs/${c.cake}`).expect(409);
    expect(res.body.code).toBe('STANDARD_COST_MISSING');
  });
});

describe('manufacturing: shop floor', () => {
  it('times the steps and the finish takes the timed minutes', async () => {
    const f = await factory();
    await f.basics();
    const centre = (
      await send(f.s, 'post', '/v1/manufacturing/settings/work-centres', {
        name: 'Oven',
        hourlyCost: '60',
      }).expect(201)
    ).body.id as string;
    await f.recipe(f.cake, {
      outputQty: '10',
      lines: [{ itemId: f.flour, qty: '5' }],
      steps: [{ name: 'bake', workCentreId: centre, minutes: '30' }],
    });
    const { id } = await f.plan('10');
    const step = (action: string) =>
      send(f.s, 'post', `/v1/manufacturing/shop-floor/orders/${id}/steps/1/${action}`);
    const floor = async () => (await get(f.s, '/v1/manufacturing/shop-floor').expect(200)).body;
    // Not released yet: nothing on the floor and no timer.
    expect((await floor()).orders).toEqual([]);
    expect((await step('start').expect(409)).body.code).toBe('ORDER_NOT_STARTED');
    await f.act(id, 'start', { date: TODAY, materials: [f.m(f.flour, '5')] }).expect(200);
    await step('start').expect(200);
    await step('start').expect(200);
    // As if 45 minutes had passed.
    await sql(
      f.o.companyId,
      `UPDATE mfg_order_steps SET running_since = now() - interval '45 minutes' WHERE order_id = $1`,
      [id],
    );
    await step('done').expect(200);
    const shown = (await floor()).orders[0].steps[0];
    expect(shown).toMatchObject({ done: true, runningSince: null });
    expect(Math.round(Number(shown.spentMinutes))).toBe(45);
    expect(JSON.stringify(await floor())).not.toContain('hourlyCost');
    await f.finish(id, [f.m(f.flour, '5')], '10').expect(200);
    const done = await f.order(id);
    expect(Math.round(Number(done.steps[0].actualMinutes))).toBe(45);
    expect(Math.round(Number(done.labourCost))).toBe(45);
    await step('start').expect(409);
    // A worker holding only the floor screen sees it, and nothing of the orders or their costs.
    const worker = await member(f.o, 'floor@mfg.example.com', ['manufacturing.shopfloor.use']);
    await get(worker, '/v1/manufacturing/shop-floor').expect(200);
    await get(worker, '/v1/manufacturing/orders').expect(403);
  });
});
