import 'reflect-metadata';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { COMPANY_SCOPE } from '../src/authz/branch-scope.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { SalesInvoiceService } from '../src/sales/sales-invoice.service.js';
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

interface Co {
  o: Awaited<ReturnType<typeof ownerOf>>;
  acc: Record<string, string>;
  expense: string;
  branch: string;
  wh: string;
  itemA: string;
  itemB: string;
}

let seq = 0;
async function company(): Promise<Co> {
  seq += 1;
  const o = await ownerOf(`sale${seq}@pos.example.com`, `Pos Co ${seq}`);
  await send(o.s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(o.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const expense = accounts.find((a) => a.type === 'expense' && a.isPostable && !a.controlKind)!.id;
  const branch = ((await get(o.s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const wh = (
    await send(o.s, 'post', '/v1/inventory/warehouses', {
      branchId: branch,
      code: 'MAIN',
      nameAr: 'الرئيسي',
      nameEn: 'Main',
    }).expect(201)
  ).body.id as string;
  const mk = async (sku: string) =>
    (
      await send(o.s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
      }).expect(201)
    ).body.id as string;
  return { o, acc, expense, branch, wh, itemA: await mk('A'), itemB: await mk('B') };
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

async function setup() {
  const c = await company();
  const s = c.o.s;
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const revenue = accounts.find((a) => a.type === 'revenue' && a.isPostable && !a.controlKind)!.id;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: revenue,
    returnsAccountId: revenue,
    cogsAccountId: c.expense,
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
  const customer = (
    await send(s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
      paymentTermsDays: 30,
      creditLimit: '200',
    }).expect(201)
  ).body.id as string;
  const opening = (
    await send(s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: c.wh,
      date: '2027-01-05',
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
    }).expect(201)
  ).body.id;
  await send(s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
  const invoice = (qty: string, unitPrice = '20', itemId = c.itemA) => ({
    customerId: customer,
    warehouseId: c.wh,
    date: '2027-01-10',
    lines: [{ itemId, qty, unitPrice, taxCodeId: tax }],
  });
  const draft = async (body: object) =>
    (await send(s, 'post', '/v1/sales/invoices', body).expect(201)).body.id as string;
  return { ...c, s, customer, revenue, tax, invoice, draft };
}

async function stockQty(s: Sess, itemId: string) {
  const rows = (await get(s, `/v1/inventory/stock?itemId=${itemId}`).expect(200)).body;
  return rows[0]?.qty ?? '0';
}

async function closing(c: { o: Co['o'] }, code: string): Promise<string> {
  const res = await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return row?.closing ?? '0.00';
}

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

/** Inventory account balance and stock value: the two must always agree. */
async function books(c: { o: Co['o']; s: Sess }) {
  const [gl] = await sql(
    c.o.companyId,
    `SELECT COALESCE(sum(l.debit_base - l.credit_base), 0)::float AS v
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
       JOIN journal_entries e ON e.id = l.entry_id
      WHERE a.control_kind = 'inventory' AND e.status <> 'draft'`,
  );
  const [stock] = await sql(
    c.o.companyId,
    'SELECT COALESCE(sum(value), 0)::float AS v FROM stock_balances',
  );
  return { gl: gl.v as number, stock: stock.v as number };
}

async function till() {
  const c = await setup();
  const walkIn = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'CASH',
      nameAr: 'عميل نقدي',
      nameEn: 'Walk-in',
    }).expect(201)
  ).body.id as string;
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const device = (
    await send(c.s, 'post', '/v1/pos/devices', {
      code: 'T1',
      name: 'Till 1',
      warehouseId: c.wh,
      cashAccountId: c.acc['1101'],
      customerId: walkIn,
      publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'post', `/v1/pos/devices/${device}/blocks`, { size: 10 }).expect(201);
  const shiftId = (
    await send(c.s, 'post', `/v1/pos/devices/${device}/shifts`, { cash: '100' }).expect(201)
  ).body.id as string;
  let prevHash = '';
  let n = 0;
  /** Signs the next document in the chain, as the device would offline. */
  const document = (body: { total: string; lines: object[] } & Record<string, unknown>) => {
    n += 1;
    const payload = JSON.stringify({
      deviceId: device,
      shiftId,
      clientTxnId: randomUUID(),
      seq: n,
      prevHash,
      soldAt: '2027-01-10T09:00:00.000Z',
      ...body,
    });
    prevHash = createHash('sha256').update(payload).digest('hex');
    const signature = sign('sha256', Buffer.from(payload), {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    return { payload, signature };
  };
  /** 20 + 15% tax per unit. */
  const sale = (
    qty: string,
    total: string,
    line: { unitPrice?: string; discount?: string; itemId?: string; lotCode?: string } = {},
    more: object = {},
  ) =>
    document({
      ...more,
      total,
      lines: [{ itemId: c.itemA, qty, unitPrice: '20', taxCodeId: c.tax, ...line }],
    });
  const giveBack = (of: { payload: string }, qty: string, total: string, more: object = {}) =>
    document({
      ...more,
      kind: 'return',
      originalTxnId: JSON.parse(of.payload).clientTxnId,
      reason: 'Damaged',
      total,
      lines: [{ lineNo: 1, qty }],
    });
  const sync = (sales: object[]) =>
    send(c.s, 'post', `/v1/pos/devices/${device}/sync`, { sales }).expect(200);
  return { ...c, device, shiftId, walkIn, document, sale, giveBack, sync };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('point of sale', () => {
  it('posts signed sales once, keeps the ones that fail, and closes the drawer', async () => {
    const t = await till();
    const first = t.sale('2', '46');
    // More than the 10 in stock: it was already sold, so it is recorded.
    const second = t.sale('12', '276');
    const wrong = t.sale('1', '20');
    const res = await t.sync([first, second, wrong]);
    expect(res.body.results).toMatchObject([
      { status: 'posted', seq: 1 },
      { status: 'posted', seq: 2 },
      { status: 'failed', seq: 3, errorCode: 'TOTAL_MISMATCH' },
    ]);
    expect(Number(await stockQty(t.s, t.itemA))).toBe(-4);
    expect(await closing(t, '1101')).toBe('322.00');

    const again = await t.sync([first]);
    expect(again.body.results).toMatchObject([{ status: 'posted', seq: 1 }]);
    expect(await closing(t, '1101')).toBe('322.00');

    const closed = await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, {
      cash: '440',
    }).expect(200);
    expect(closed.body).toEqual({ expected: '442', counted: '440', difference: '-2' });
  });

  it('sells at the price list of the till cash customer', async () => {
    const t = await till();
    await sql(
      t.o.companyId,
      `UPDATE items SET sale_price = 20, sale_tax_code_id = '${t.tax}' WHERE id = '${t.itemA}'`,
    );
    const price = async () =>
      (
        (await get(t.s, `/v1/pos/catalog?deviceId=${t.device}`).expect(200)).body as {
          id: string;
          unitPrice: string;
        }[]
      ).find((i) => i.id === t.itemA)!.unitPrice;
    expect(await price()).toBe('20');
    const list = (await send(t.s, 'post', '/v1/sales/price-lists', { name: 'كاشير' }).expect(201))
      .body.id as string;
    await send(t.s, 'put', `/v1/sales/price-lists/${list}/items/${t.itemA}`, {
      unitPrice: '3.25',
    }).expect(200);
    await sql(
      t.o.companyId,
      `UPDATE customers SET price_list_id = '${list}'
        WHERE id = (SELECT customer_id FROM pos_devices WHERE id = '${t.device}')`,
    );
    expect(await price()).toBe('3.25');
  });

  it('counts cash moved in and out of the drawer, once each', async () => {
    const t = await till();
    // A cash move is dated today by the company's clock: stretch the first period back to it.
    await sql(
      t.o.companyId,
      `UPDATE fiscal_periods SET start_date = LEAST(start_date, current_date - 1)
        WHERE start_date = '2027-01-01'`,
    );
    const list = async () => (await get(t.s, '/v1/pos/shifts/open').expect(200)).body;
    const open = await list();
    const other = (open.accounts as { id: string; type: string }[]).find(
      (a) => a.type === 'expense',
    )!.id;
    const move = (kind: string, amount: string, extra: object = {}) =>
      send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/cash-moves`, {
        requestId: crypto.randomUUID(),
        kind,
        amount,
        accountId: other,
        note: 'فكة',
        ...extra,
      });
    const requestId = crypto.randomUUID();
    await move('in', '50', { requestId }).expect(201);
    await move('in', '50', { requestId }).expect(201);
    expect((await move('in', '50', { requestId, note: 'آخر' })).body.code).toBe(
      'REQUEST_ID_REUSED',
    );
    await move('out', '20').expect(201);
    expect((await move('out', '0')).status).toBe(400);
    expect((await move('out', '5', { accountId: open.shifts[0].cashAccountId })).body.code).toBe(
      'ACCOUNT_INVALID',
    );
    expect((await list()).shifts[0].moves).toMatchObject([
      { kind: 'in', amount: '50' },
      { kind: 'out', amount: '20' },
    ]);
    const closed = await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, {
      cash: '130',
    }).expect(200);
    expect(closed.body).toEqual({ expected: '130', counted: '130', difference: '0' });
    expect((await move('in', '1')).body.code).toBe('SHIFT_CLOSED');
  });

  it('offers to book a shift float the books did not hold, once', async () => {
    const t = await till();
    // A cash entry is dated today by the company's clock: stretch the first period back to it.
    await sql(
      t.o.companyId,
      `UPDATE fiscal_periods SET start_date = LEAST(start_date, current_date - 1)
        WHERE start_date = '2027-01-01'`,
    );
    const gap = async () =>
      (await get(t.s, '/v1/accounting/reports/summary?date=2027-01-31').expect(200)).body.floatGap;
    const expected = { shiftId: t.shiftId, accountId: t.acc['1101'], amount: '100.00' };
    expect(await gap()).toMatchObject(expected);
    // Sales and what is paid from the drawer after opening do not change it.
    await t.sync([t.sale('1', '23')]);
    expect(await gap()).toMatchObject(expected);
    // Money put on the drawer by hand since it opened may be this very float.
    const byHand = async (debit: string, credit: string) => {
      const id = (
        await send(t.s, 'post', '/v1/accounting/journal', {
          date: '2027-01-10',
          lines: [
            { accountId: t.acc[debit], debit: '1' },
            { accountId: t.acc[credit], credit: '1' },
          ],
        }).expect(201)
      ).body.id as string;
      await send(t.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
      return id;
    };
    // Paid out of the drawer by hand: still the same float.
    await byHand('3101', '1101');
    expect(await gap()).toMatchObject(expected);
    const book = (cash: string) => send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/float`, { cash });
    expect((await book('90').expect(409)).body.code).toBe('FLOAT_CHANGED');
    await book('100').expect(201);
    expect(await gap()).toBeNull();
    expect((await book('100').expect(409)).body.code).toBe('FLOAT_CHANGED');
    // Only the first shift of a drawer is asked about.
    await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash: '123' }).expect(200);
    await send(t.s, 'post', `/v1/pos/devices/${t.device}/shifts`, { cash: '900' }).expect(201);
    expect(await gap()).toBeNull();

    // Money put on the drawer by hand since it opened may be this very float.
    const u = await till();
    const gapOf = async () =>
      (await get(u.s, '/v1/accounting/reports/summary?date=2027-01-31').expect(200)).body.floatGap;
    expect(await gapOf()).not.toBeNull();
    const put = (
      await send(u.s, 'post', '/v1/accounting/journal', {
        date: '2027-01-10',
        lines: [
          { accountId: u.acc['1101'], debit: '1' },
          { accountId: u.acc['3101'], credit: '1' },
        ],
      }).expect(201)
    ).body.id as string;
    await send(u.s, 'post', `/v1/accounting/journal/${put}/post`).expect(200);
    expect(await gapOf()).toBeNull();
  });

  it('keeps till sales and returns out of Egyptian e-invoicing, which has e-receipts for them', async () => {
    const t = await till();
    await sql(
      t.o.companyId,
      `INSERT INTO integrations (tenant_id, provider, enabled, changed_by)
       VALUES ($1, 'eta', true, gen_random_uuid())`,
      [t.o.companyId],
    );
    const sale = t.sale('1', '23');
    const res = await t.sync([sale, t.giveBack(sale, '1', '23')]);
    expect(res.body.results).toMatchObject([{ status: 'posted' }, { status: 'posted' }]);
    expect(await sql(t.o.companyId, 'SELECT 1 FROM eta_documents')).toEqual([]);
  });

  it('lists the devices of the company to those who manage them or review their sales', async () => {
    const t = await till();
    const list = async (s: Sess) => (await get(s, '/v1/pos/devices').expect(200)).body;
    const [device] = await list(t.s);
    expect(device).toEqual({
      id: t.device,
      code: 'T1',
      name: 'Till 1',
      warehouse: 'الرئيسي',
      isActive: true,
      createdAt: expect.any(String),
      revokedAt: null,
    });

    await send(t.s, 'post', `/v1/pos/devices/${t.device}/revoke`).expect(200);
    expect(await list(t.s)).toMatchObject([
      { id: t.device, isActive: false, revokedAt: expect.any(String) },
    ]);

    const n = seq;
    const manager = await member(t.o, `manager${n}@pos.example.com`, ['pos.devices.manage']);
    const viewer = await member(t.o, `viewer${n}@pos.example.com`, ['pos.sales.view']);
    const cashier = await member(t.o, `cashier${n}@pos.example.com`, ['pos.sales.create']);
    expect(await list(manager)).toHaveLength(1);
    expect(await list(viewer)).toHaveLength(1);
    expect((await get(cashier, '/v1/pos/devices').expect(403)).body.code).toBe('PERMISSION_DENIED');

    const other = await ownerOf(`devices${n}@pos.example.com`, 'Other Co');
    expect(await list(other.s)).toEqual([]);
    await sql(other.companyId, "DELETE FROM tenant_modules WHERE module_key = 'pos'");
    expect((await get(other.s, '/v1/pos/devices').expect(403)).body.code).toBe('MODULE_DISABLED');
  });

  it('refuses tampering and a broken chain', async () => {
    const t = await till();
    const one = t.sale('1', '23');
    const two = t.sale('1', '23');
    const forged = { ...one, payload: one.payload.replace('"23"', '"1"') };
    expect((await t.sync([forged])).body.results).toEqual([
      { status: 'rejected', errorCode: 'BAD_SIGNATURE' },
    ]);
    expect((await t.sync([two, one])).body.results).toEqual([
      { status: 'rejected', errorCode: 'CHAIN_BROKEN' },
    ]);
  });

  it('gives the stored result when a closed shift is closed again', async () => {
    const t = await till();
    const close = (cash: string) =>
      send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash }).expect(200);
    const first = await close('90');
    expect(first.body).toEqual({ expected: '100', counted: '90', difference: '-10' });
    expect((await close('90')).body).toEqual(first.body);
    // A later, different count does not replace the one on record.
    expect((await close('100')).body).toEqual(first.body);
  });

  it('keeps refused sales for review, once each, inside the company', async () => {
    const t = await till();
    t.sale('1', '23');
    const orphan = t.sale('1', '23');
    await t.sync([orphan]);
    await t.sync([orphan]);
    const rows = (await get(t.s, '/v1/pos/refused-sales').expect(200)).body;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      deviceId: t.device,
      errorCode: 'CHAIN_BROKEN',
      payload: orphan.payload,
      signature: orphan.signature,
    });
    const other = await ownerOf(`refused${seq}@pos.example.com`, 'Other Co');
    expect((await get(other.s, '/v1/pos/refused-sales').expect(200)).body).toEqual([]);
    await expect(sql(t.o.companyId, 'DELETE FROM pos_refused_sales')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('takes what a stuck till could not send, without posting or repeating it', async () => {
    const t = await till();
    const [one, two] = [t.sale('1', '23'), t.sale('1', '23')];
    await t.sync([one]);
    const path = `/v1/pos/devices/${t.device}/unsent`;
    expect((await send(t.s, 'post', path, { sales: [one, two] }).expect(200)).body).toEqual({
      kept: 1,
    });
    await send(t.s, 'post', path, { sales: [two] }).expect(200);
    // Refused by sync first, then handed over with the rest: still one row.
    const bad = { ...t.sale('3', '23'), signature: two.signature };
    await t.sync([bad]);
    await send(t.s, 'post', path, { sales: [bad] }).expect(200);
    const all = (await get(t.s, '/v1/pos/refused-sales').expect(200)).body;
    expect(all.filter((r: { payload: string }) => r.payload === bad.payload)).toHaveLength(1);
    const rows = all.filter((r: { payload: string }) => r.payload === two.payload);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ errorCode: 'DEVICE_RETIRED' });
    expect((await get(t.s, '/v1/pos/sales').expect(200)).body).toHaveLength(1);
  });

  it('holds sales made before a device was revoked, and posts them on request', async () => {
    const t = await till();
    const [one, two, late] = [t.sale('1', '23'), t.sale('1', '23'), t.sale('1', '23')];
    await send(t.s, 'post', `/v1/pos/devices/${t.device}/revoke`).expect(200);
    const revokedAt = (at: string) =>
      sql(t.o.companyId, 'UPDATE pos_devices SET revoked_at = $1 WHERE id = $2', [at, t.device]);
    await revokedAt('2027-01-11T00:00:00Z');

    const held = { status: 'failed', errorCode: 'DEVICE_REVOKED' };
    expect((await t.sync([one, two])).body.results).toMatchObject([
      { ...held, seq: 1 },
      { ...held, seq: 2 },
    ]);
    // Sending them again does not post them either.
    expect((await t.sync([one])).body.results).toMatchObject([{ ...held, seq: 1 }]);
    expect(await closing(t, '1101')).toBe('0.00');
    const review = (await get(t.s, '/v1/pos/sales?status=review').expect(200)).body;
    expect(review).toHaveLength(2);

    const id = review.find((r: { seq: number }) => r.seq === 1).id;
    expect((await send(t.s, 'post', `/v1/pos/sales/${id}/retry`).expect(200)).body).toMatchObject({
      status: 'posted',
    });
    expect(await closing(t, '1101')).toBe('23.00');

    // Signed after the revocation: refused, but kept.
    await revokedAt('2027-01-09T00:00:00Z');
    expect((await t.sync([late])).body.results).toEqual([
      { status: 'rejected', errorCode: 'DEVICE_REVOKED' },
    ]);
    expect((await get(t.s, '/v1/pos/refused-sales').expect(200)).body).toHaveLength(1);
  });

  it('flags returns beyond the cashier limit, without refusing them, until a manager looks', async () => {
    const t = await till();
    await send(t.s, 'put', '/v1/pos/settings', { returnLimit: '30' }).expect(200);
    const sold = t.sale('3', '69');
    const res = await t.sync([sold, t.giveBack(sold, '1', '23'), t.giveBack(sold, '1', '23')]);
    expect(res.body.results).toMatchObject([
      { status: 'posted' },
      { status: 'posted' },
      { status: 'posted' },
    ]);
    const flagged = () => get(t.s, '/v1/pos/sales?flagged=1&kind=return').expect(200);
    const rows = (await flagged()).body;
    expect(rows).toMatchObject([{ seq: 3, flags: ['RETURN_OVER_LIMIT'] }]);
    await send(t.s, 'post', `/v1/pos/sales/${rows[0].id}/approve`).expect(200);
    expect((await flagged()).body).toEqual([]);
  });

  it('lets a manager close the drawer of a revoked device, and keeps the last count', async () => {
    const t = await till();
    const path = `/v1/pos/shifts/${t.shiftId}/close-revoked`;
    const early = await send(t.s, 'post', path, { cash: '90' });
    expect(early.body.code).toBe('DEVICE_ACTIVE');
    await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash: '90' }).expect(200);
    const next = (
      await send(t.s, 'post', `/v1/pos/devices/${t.device}/shifts`, { cash: '100' }).expect(201)
    ).body.id;
    await send(t.s, 'post', `/v1/pos/devices/${t.device}/revoke`).expect(200);
    const open = (await get(t.s, '/v1/pos/shifts/open').expect(200)).body.shifts;
    expect(open).toMatchObject([{ id: next, revoked: true, previousCounted: '90' }]);
    await send(t.s, 'post', `/v1/pos/shifts/${next}/close-revoked`, { cash: '100' }).expect(200);
    expect((await get(t.s, '/v1/pos/shifts/open').expect(200)).body.shifts).toEqual([]);
  });

  it('names the items and the cashier of a refused sale, and the category in the catalog', async () => {
    const t = await till();
    t.sale('1', '23');
    await t.sync([t.sale('2', '46')]);
    const [row] = (await get(t.s, '/v1/pos/refused-sales').expect(200)).body;
    expect(row.items).toEqual([{ name: 'A', qty: '2' }]);
    expect(row.cashier).toContain('@pos.example.com');
    const category = (
      await send(t.s, 'post', '/v1/inventory/item-categories', { nameAr: 'مشروبات' }).expect(201)
    ).body.id;
    await send(t.s, 'patch', `/v1/inventory/items/${t.itemA}`, {
      salePrice: '20',
      saleTaxCodeId: t.tax,
      categoryId: category,
    }).expect(200);
    const catalog = (await get(t.s, '/v1/pos/catalog').expect(200)).body;
    expect(catalog[0].category).toEqual({ id: category, nameAr: 'مشروبات', nameEn: null });
  });

  it('flags changed prices and discounts above 10%, but still posts the sale', async () => {
    const t = await till();
    await send(t.s, 'patch', `/v1/inventory/items/${t.itemA}`, {
      salePrice: '20',
      saleTaxCodeId: t.tax,
    }).expect(200);
    const res = await t.sync([
      t.sale('1', '20.7', { discount: '2' }),
      t.sale('1', '11.5', { unitPrice: '10' }),
      t.sale('1', '20.69', { discount: '2.01' }),
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual([
      'posted',
      'posted',
      'posted',
    ]);
    const rows = (await get(t.s, '/v1/pos/sales').expect(200)).body as {
      seq: number;
      flags: string[];
    }[];
    expect(rows.sort((a, b) => a.seq - b.seq).map((r) => r.flags)).toEqual([
      [],
      ['PRICE_DIFFERS'],
      ['DISCOUNT_HIGH'],
    ]);
  });

  it('keeps the prescription of a controlled medicine, and flags a sale without it', async () => {
    const t = await till();
    await send(t.s, 'patch', `/v1/inventory/items/${t.itemA}`, {
      salePrice: '20',
      saleTaxCodeId: t.tax,
    }).expect(200);
    await send(t.s, 'put', `/v1/pharmacy/drugs/${t.itemA}`, {
      ingredient: 'tramadol',
      controlled: true,
    }).expect(200);
    const state = (await get(t.s, `/v1/pos/devices/${t.device}/state`).expect(200)).body;
    expect(state.pharmacyRx).toBe(true);
    const rx = { rxNumber: 'R1', doctor: 'Dr', recipientName: 'N', recipientId: '1' };
    const file = (
      await send(t.s, 'post', '/v1/pharmacy/patients', { name: 'P', phone: '0500000007' }).expect(
        201,
      )
    ).body.id as string;
    await t.sync([t.sale('1', '23', {}, { rx, patientPhone: '0500000007' }), t.sale('1', '23')]);
    const history = (await get(t.s, `/v1/pharmacy/patients/${file}`).expect(200)).body.history;
    expect(history).toMatchObject([{ itemId: t.itemA }]);
    const sales = (await get(t.s, '/v1/pos/sales').expect(200)).body as { flags: string[] }[];
    expect(sales.map((x) => x.flags)).toEqual(expect.arrayContaining([[], ['RX_MISSING']]));
    const day = '2027-01-10';
    const reg = (
      await get(
        t.s,
        `/v1/pharmacy/controlled/register?itemId=${t.itemA}&from=${day}&to=${day}`,
      ).expect(200)
    ).body as { rows: { missing: boolean; recipientId: string | null }[] };
    expect(reg.rows.map((r) => [r.missing, r.recipientId])).toEqual(
      expect.arrayContaining([
        [false, '1'],
        [true, null],
      ]),
    );
  });

  it('gives loyalty points, spends them as a discount and takes them back on a return', async () => {
    const t = await till();
    await send(t.s, 'patch', `/v1/inventory/items/${t.itemA}`, {
      salePrice: '20',
      saleTaxCodeId: t.tax,
    }).expect(200);
    const state = async () =>
      (await get(t.s, `/v1/pos/devices/${t.device}/state`).expect(200)).body;
    const points = async () =>
      (await get(t.s, `/v1/pos/devices/${t.device}/loyalty?phone=0500000001`).expect(200)).body
        .points as number;
    const loyalty = { phone: '0500000001' };
    expect((await state()).loyalty).toBeUndefined();
    await send(t.s, 'put', '/v1/pos/settings', {
      loyaltyEarnRate: '1',
      loyaltyPointValue: '0.1',
    }).expect(200);
    expect((await state()).loyalty).toEqual({ earnRate: '1', pointValue: '0.1' });

    // 2 x 20 + tax = 46 points.
    const first = t.sale('2', '46', {}, { loyalty });
    await t.sync([first]);
    expect(await points()).toBe(46);
    // Sent again, it gives nothing more.
    await t.sync([first]);
    expect(await points()).toBe(46);

    // 30 points take 3 off the line, above the cashier's 10% and not held against them.
    const second = t.sale('1', '19.55', { discount: '3' }, { loyalty: { ...loyalty, points: 30 } });
    await t.sync([second]);
    expect(await points()).toBe(46 - 30 + 19);
    // More than the balance: recorded, and a manager sees it.
    await t.sync([
      t.sale('1', '19.55', { discount: '3' }, { loyalty: { phone: '0500000002', points: 30 } }),
    ]);
    const flags = (
      (await get(t.s, '/v1/pos/sales').expect(200)).body as { seq: number; flags: string[] }[]
    )
      .sort((a, b) => a.seq - b.seq)
      .map((r) => r.flags);
    expect(flags).toEqual([[], [], ['LOYALTY_OVERDRAWN']]);

    // Half of the first sale back takes half of its points, once.
    const back = t.giveBack(first, '1', '23');
    await t.sync([back]);
    await t.sync([back]);
    expect(await points()).toBe(35 - 23);
    await t.sync([t.giveBack(first, '1', '23')]);
    expect(await points()).toBe(35 - 46);

    // Returns too small to move a point on their own still add up.
    await send(t.s, 'put', '/v1/pos/settings', { loyaltyEarnRate: '0.02' }).expect(200);
    const third = { phone: '0500000003' };
    const big = t.sale('4', '92', {}, { loyalty: third });
    await t.sync([big]);
    for (let i = 0; i < 4; i += 1) await t.sync([t.giveBack(big, '1', '23')]);
    expect(
      (await get(t.s, `/v1/pos/devices/${t.device}/loyalty?phone=0500000003`).expect(200)).body
        .points,
    ).toBe(0);

    const members = (await get(t.s, '/v1/pos/loyalty-members').expect(200)).body;
    expect(members.map((m: { phone: string }) => m.phone).sort()).toEqual([
      '0500000001',
      '0500000002',
      '0500000003',
    ]);
    // Another company sees none of them.
    const other = await till();
    expect((await get(other.s, '/v1/pos/loyalty-members').expect(200)).body).toEqual([]);
  });

  it('marks a sale failed when posting breaks, and carries on with the next', async () => {
    const t = await till();
    vi.spyOn(app.get(SalesInvoiceService), 'createDraft').mockRejectedValueOnce(
      Object.assign(new Error('Transaction already closed: timeout'), { code: 'P2028' }),
    );
    const res = await t.sync([t.sale('1', '23'), t.sale('1', '23')]);
    expect(res.body.results).toMatchObject([
      { status: 'failed', seq: 1, errorCode: 'POST_FAILED' },
      { status: 'posted', seq: 2 },
    ]);
    const id = res.body.results[0].id;
    expect((await send(t.s, 'post', `/v1/pos/sales/${id}/retry`).expect(200)).body.status).toBe(
      'posted',
    );
    await send(t.s, 'post', `/v1/pos/sales/${randomUUID()}/retry`).expect(404);
  });

  it('retries a database conflict, and leaves the sale pending if it persists', async () => {
    const t = await till();
    const conflict = Object.assign(new Error('write conflict'), { code: 'P2034' });
    const invoices = app.get(SalesInvoiceService);
    vi.spyOn(invoices, 'createDraft').mockRejectedValueOnce(conflict);
    expect((await t.sync([t.sale('1', '23')])).body.results).toMatchObject([{ status: 'posted' }]);

    vi.spyOn(invoices, 'createDraft').mockRejectedValue(conflict);
    const next = t.sale('1', '23');
    await send(t.s, 'post', `/v1/pos/devices/${t.device}/sync`, { sales: [next] }).expect(500);
    expect((await get(t.s, '/v1/pos/sales?status=pending').expect(200)).body).toHaveLength(1);
    vi.restoreAllMocks();
    expect((await t.sync([next])).body.results).toMatchObject([{ status: 'posted', seq: 2 }]);
  });

  it('gives a slow posting more than the default five seconds', async () => {
    const t = await till();
    const invoices = app.get(SalesInvoiceService);
    const real = invoices.createDraft.bind(invoices);
    vi.spyOn(invoices, 'createDraft').mockImplementationOnce(async (...args) => {
      await new Promise((r) => setTimeout(r, 5_500));
      return real(...args);
    });
    expect((await t.sync([t.sale('1', '23')])).body.results).toMatchObject([{ status: 'posted' }]);
  });

  it('a receipt that covers negative stock moves the cost difference to cost of sales', async () => {
    const t = await till();
    // 10 on hand at 5; the 5 sold beyond that are booked at the last cost, 5.
    await t.sync([t.sale('15', '345')]);
    expect(await books(t)).toEqual({ gl: -25, stock: -25 });
    const cogs = async () => {
      const [r] = await sql(
        t.o.companyId,
        `SELECT sum(debit_base - credit_base)::float AS v FROM journal_lines WHERE account_id = $1`,
        [t.expense],
      );
      return r.v as number;
    };
    expect(await cogs()).toBe(75);
    const supplier = (
      await send(t.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Vendor',
      }).expect(201)
    ).body.id;
    const buy = (
      await send(t.s, 'post', '/v1/purchases/invoices', {
        supplierId: supplier,
        supplierRef: 'R1',
        warehouseId: t.wh,
        date: '2027-01-11',
        lines: [{ itemId: t.itemA, qty: '5', unitPrice: '12', taxCodeId: t.tax }],
      }).expect(201)
    ).body.id;
    await send(t.s, 'post', `/v1/purchases/invoices/${buy}/post`).expect(200);
    expect(await books(t)).toEqual({ gl: 0, stock: 0 });
    // What was sold cost 10 x 5 + 5 x 12.
    expect(await cogs()).toBe(110);
  });

  it('keeps the books in step when an adjustment, a return or a transfer covers negative stock', async () => {
    const t = await till();
    const adjust = async (wh: string, itemId: string, qty: string, unitCost: string) => {
      const id = (
        await send(t.s, 'post', '/v1/inventory/adjustments', {
          kind: 'adjustment',
          warehouseId: wh,
          date: '2027-01-11',
          offsetAccountId: t.expense,
          lines: [{ itemId, qty, unitCost }],
        }).expect(201)
      ).body.id;
      await send(t.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    };
    await t.sync([t.sale('15', '345')]);
    await adjust(t.wh, t.itemA, '2', '8');
    expect(await books(t)).toEqual({ gl: -15, stock: -15 });

    const wh2 = (
      await send(t.s, 'post', '/v1/inventory/warehouses', {
        branchId: t.branch,
        code: 'W2',
        nameAr: 'ثان',
        nameEn: 'Second',
      }).expect(201)
    ).body.id;
    await adjust(wh2, t.itemA, '4', '9');
    const transfer = {
      id: randomUUID(),
      fromWarehouseId: wh2,
      toWarehouseId: t.wh,
      date: '2027-01-12',
      lines: [{ itemId: t.itemA, qty: '2' }],
    };
    await send(t.s, 'post', '/v1/inventory/transfers', transfer).expect(200);
    expect(await books(t)).toEqual({ gl: 13, stock: 13 });
    await send(t.s, 'post', '/v1/inventory/transfers', transfer).expect(200);
    expect(await books(t)).toEqual({ gl: 13, stock: 13 });

    const [{ invoice_id: invoiceId }] = await sql(
      t.o.companyId,
      'SELECT invoice_id FROM pos_sales',
    );
    const note = (
      await send(t.s, 'post', '/v1/sales/credit-notes', {
        invoiceId,
        date: '2027-01-13',
        reason: 'Returned',
        lines: [{ invoiceLineNo: 1, qty: '3' }],
      }).expect(201)
    ).body.id;
    // Each unit left at 5; the last one short was booked at 5 as well.
    await send(t.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    expect(await books(t)).toEqual({ gl: 28, stock: 28 });
  });

  it('takes goods back: credit note, stock, and cash out of the drawer', async () => {
    const t = await till();
    const sold = t.sale('3', '69');
    const back = t.giveBack(sold, '1', '23');
    const rest = t.giveBack(sold, '2', '46');
    const res = await t.sync([sold, back]);
    expect(res.body.results).toMatchObject([{ status: 'posted' }, { status: 'posted', seq: 2 }]);
    expect(Number(await stockQty(t.s, t.itemA))).toBe(8);
    expect(await closing(t, '1101')).toBe('46.00');
    expect(await books(t)).toEqual({ gl: 40, stock: 40 });

    // Sent again, it is not paid out twice.
    await t.sync([back]);
    expect(await closing(t, '1101')).toBe('46.00');
    const lookUp = () => get(t.s, `/v1/pos/devices/${t.device}/returnable?number=T1-1`);
    expect((await lookUp().expect(200)).body).toMatchObject({
      txnId: JSON.parse(sold.payload).clientTxnId,
      lines: [{ lineNo: 1, name: 'A', qty: '3', net: '60', tax: '9', returned: '1' }],
    });

    expect((await t.sync([rest])).body.results).toMatchObject([{ status: 'posted' }]);
    expect(await closing(t, '1101')).toBe('0.00');
    const [owed] = await sql(
      t.o.companyId,
      `SELECT sum(debit_base - credit_base)::float AS v FROM journal_lines WHERE party_id = $1`,
      [t.walkIn],
    );
    expect(owed.v).toBe(0);

    const list = (await get(t.s, '/v1/pos/sales?kind=return').expect(200)).body;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      kind: 'return',
      status: 'posted',
      original: { deviceId: t.device, seq: 1 },
      creditNoteId: expect.any(String),
    });
    const closed = await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash: '100' });
    expect(closed.body).toEqual({ expected: '100', counted: '100', difference: '0' });
  });

  it('splits an amount that does not divide evenly the way the till does', async () => {
    const t = await till();
    // 3 for 10.00 + 1.50 tax: 3.33 + 0.50, then 3.34 + 0.50.
    const sold = t.sale('3', '11.5', { unitPrice: '3.3333' });
    const res = await t.sync([
      sold,
      t.giveBack(sold, '1', '3.83'),
      t.giveBack(sold, '1', '3.84'),
      t.giveBack(sold, '1', '3.83'),
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(
      Array(4).fill('posted'),
    );
    expect(await closing(t, '1101')).toBe('0.00');
  });

  it('keeps a return it cannot post, counts its cash, and blocks returning the goods again', async () => {
    const t = await till();
    const sold = t.sale('2', '46');
    const res = await t.sync([
      sold,
      t.giveBack(sold, '3', '69'),
      t.giveBack(sold, '1', '20'),
      t.giveBack({ payload: JSON.stringify({ clientTxnId: randomUUID() }) }, '1', '23'),
    ]);
    expect(res.body.results).toMatchObject([
      { status: 'posted' },
      { status: 'failed', errorCode: 'RETURN_EXCEEDS_SOLD' },
      { status: 'failed', errorCode: 'TOTAL_MISMATCH' },
      { status: 'failed', errorCode: 'ORIGINAL_NOT_FOUND' },
    ]);
    // Nothing of the failed ones stays in the books.
    expect(await closing(t, '1101')).toBe('46.00');
    expect((await get(t.s, '/v1/sales/credit-notes').expect(200)).body).toEqual([]);
    const [line] = (
      await get(t.s, `/v1/pos/devices/${t.device}/returnable?number=T1-1`).expect(200)
    ).body.lines;
    expect(line.returned).toBe('4');
    const closed = await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash: '34' });
    expect(closed.body.expected).toBe('34');
  });

  it('posts a return once its sale, which had failed, is posted', async () => {
    const t = await till();
    vi.spyOn(app.get(SalesInvoiceService), 'createDraft').mockRejectedValueOnce(new Error('boom'));
    const sold = t.sale('1', '23');
    const { results } = (await t.sync([sold, t.giveBack(sold, '1', '23')])).body;
    expect(results).toMatchObject([
      { status: 'failed' },
      { status: 'failed', errorCode: 'ORIGINAL_NOT_POSTED' },
    ]);
    const lookUp = () => get(t.s, `/v1/pos/devices/${t.device}/returnable?number=T1-1`);
    expect((await lookUp().expect(409)).body.code).toBe('ORIGINAL_NOT_POSTED');
    for (const r of results) {
      const again = await send(t.s, 'post', `/v1/pos/sales/${r.id}/retry`).expect(200);
      expect(again.body.status).toBe('posted');
    }
  });

  it('tells a cashier what the receipt needs and that returns are taken', async () => {
    const t = await till();
    await sql(t.o.companyId, "UPDATE tenants SET vat_number = '300000000000003' WHERE id = $1", [
      t.o.companyId,
    ]);
    const cashier = await member(t.o, `receipt${seq}@pos.example.com`, ['pos.sales.create']);
    const state = await get(cashier, `/v1/pos/devices/${t.device}/state`).expect(200);
    expect(state.body).toMatchObject({
      vatNumber: '300000000000003',
      acceptsReturns: true,
      taxQr: true,
      logo: null,
      legalName: expect.any(String),
    });
  });

  it('looks up a sale only for its own company and warehouse', async () => {
    const t = await till();
    await t.sync([t.sale('1', '23')]);
    const other = await till();
    const find = (s: Sess, device: string, number: string) =>
      get(s, `/v1/pos/devices/${device}/returnable?number=${number}`);
    expect((await find(other.s, other.device, 'T1-1').expect(404)).body.code).toBe(
      'SALE_NOT_FOUND',
    );
    await find(other.s, t.device, 'T1-1').expect(404);
    await find(t.s, t.device, 'T1-2').expect(404);
    await find(t.s, t.device, 'nonsense').expect(400);

    const wh2 = (
      await send(t.s, 'post', '/v1/inventory/warehouses', {
        branchId: t.branch,
        code: 'W2',
        nameAr: 'ثان',
        nameEn: 'Second',
      }).expect(201)
    ).body.id;
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey;
    const second = (
      await send(t.s, 'post', '/v1/pos/devices', {
        code: 'T-2',
        name: 'Till 2',
        warehouseId: wh2,
        cashAccountId: t.acc['1101'],
        customerId: t.walkIn,
        publicKey: key.export({ type: 'spki', format: 'der' }).toString('base64'),
      }).expect(201)
    ).body.id;
    expect((await find(t.s, second, 'T1-1').expect(409)).body.code).toBe('RETURN_OTHER_WAREHOUSE');
  });
});

describe('payments other than cash', () => {
  async function withCard() {
    const t = await till();
    const card = (
      await send(t.s, 'post', '/v1/pos/payment-methods', {
        name: 'مدى',
        accountId: t.acc['1102'],
      }).expect(201)
    ).body.id as string;
    return { ...t, card };
  }
  const paidBy = (methodId: string, amount: string) => ({ payments: [{ methodId, amount }] });

  it('posts the card part to its account and expects only the cash in the drawer', async () => {
    const t = await withCard();
    const all = t.sale('1', '23', {}, paidBy(t.card, '23'));
    const split = t.sale('2', '46', {}, paidBy(t.card, '30'));
    const res = await t.sync([
      all,
      split,
      t.giveBack(all, '1', '23', { methodId: t.card }),
      t.giveBack(split, '1', '23'),
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(
      Array(4).fill('posted'),
    );
    expect(await closing(t, '1102')).toBe('30.00');
    // 16 in from the split sale, 23 out for its return.
    expect(await closing(t, '1101')).toBe('-7.00');
    const [owed] = await sql(
      t.o.companyId,
      `SELECT sum(debit_base - credit_base)::float AS v FROM journal_lines WHERE party_id = $1`,
      [t.walkIn],
    );
    expect(owed.v).toBe(0);
    // Sent again, nothing is received twice.
    await t.sync([split]);
    expect(await closing(t, '1102')).toBe('30.00');

    const find = async (n: number) =>
      (await get(t.s, `/v1/pos/devices/${t.device}/returnable?number=T1-${n}`).expect(200)).body;
    expect((await find(1)).methodId).toBe(t.card);
    expect((await find(2)).methodId).toBeNull();

    const closed = await send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash: '93' });
    expect(closed.body).toEqual({ expected: '93', counted: '93', difference: '0' });
    const [shift] = (await get(t.s, '/v1/pos/shifts').expect(200)).body;
    expect(shift).toMatchObject({ nonCash: '30', difference: '0', differencePosted: false });
  });

  it('refuses a sale that claims more than its total, and keeps one with an unknown method', async () => {
    const t = await withCard();
    const unknown = t.sale('1', '23', {}, paidBy(randomUUID(), '23'));
    const tooMuch = t.sale('1', '23', {}, paidBy(t.card, '24'));
    expect((await t.sync([unknown, tooMuch])).body.results).toMatchObject([
      { status: 'failed', errorCode: 'PAYMENT_METHOD_NOT_FOUND' },
      { status: 'rejected', errorCode: 'BAD_PAYLOAD' },
    ]);
    // The failed sale left nothing behind, its invoice included.
    expect((await get(t.s, '/v1/sales/invoices').expect(200)).body).toEqual([]);
  });

  it('offers active methods to the till, and lets only a manager change them', async () => {
    const t = await withCard();
    const offered = async () =>
      (await get(t.s, `/v1/pos/devices/${t.device}/state`).expect(200)).body.paymentMethods;
    expect(await offered()).toEqual([{ id: t.card, name: 'مدى' }]);

    const path = '/v1/pos/payment-methods';
    const add = (accountId: string | undefined, name = 'تحويل') =>
      send(t.s, 'post', path, { name, accountId });
    expect((await add(t.acc['1103']).expect(400)).body.code).toBe('ACCOUNT_INVALID');
    expect((await add(t.expense).expect(400)).body.code).toBe('ACCOUNT_INVALID');
    expect((await add(t.acc['1102'], 'مدى').expect(409)).body.code).toBe(
      'PAYMENT_METHOD_NAME_TAKEN',
    );

    const before = t.sale('1', '23', {}, paidBy(t.card, '23'));
    await send(t.s, 'patch', `${path}/${t.card}`, { isActive: false }).expect(200);
    expect(await offered()).toEqual([]);
    // Taken offline before the method was switched off.
    expect((await t.sync([before])).body.results).toMatchObject([{ status: 'posted' }]);

    const n = seq;
    const cashier = await member(t.o, `methods${n}@pos.example.com`, [
      'pos.sales.create',
      'pos.sales.view',
    ]);
    await get(cashier, path).expect(403);
    await send(cashier, 'post', path, { name: 'x', accountId: t.acc['1102'] }).expect(403);
    await send(cashier, 'patch', `${path}/${t.card}`, { isActive: true }).expect(403);
    await get(cashier, '/v1/pos/settings').expect(403);
    await send(cashier, 'put', '/v1/pos/settings', {
      cashDifferenceAccountId: t.expense,
    }).expect(403);
    await send(cashier, 'post', `/v1/pos/shifts/${t.shiftId}/post-difference`).expect(403);

    const other = await till();
    expect((await get(other.s, path).expect(200)).body).toEqual([]);
    await send(other.s, 'patch', `${path}/${t.card}`, { isActive: true }).expect(404);
    expect(
      (await other.sync([other.sale('1', '23', {}, paidBy(t.card, '23'))])).body.results,
    ).toMatchObject([{ status: 'failed', errorCode: 'PAYMENT_METHOD_NOT_FOUND' }]);
  });
});

describe('cash difference at closing', () => {
  /** Closing is dated today, so the shift is moved into the year the test company has open. */
  const closedIn2027 = (t: { o: Co['o']; shiftId: string }) =>
    sql(t.o.companyId, `UPDATE pos_shifts SET closed_at = '2027-01-10T10:00:00Z' WHERE id = $1`, [
      t.shiftId,
    ]);
  const close = (t: { s: Sess; shiftId: string }, cash: string) =>
    send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/close`, { cash }).expect(200);
  const post = (t: { s: Sess; shiftId: string }) =>
    send(t.s, 'post', `/v1/pos/shifts/${t.shiftId}/post-difference`);
  const shiftOf = async (t: { s: Sess }) => (await get(t.s, '/v1/pos/shifts').expect(200)).body[0];
  const closedShiftSetup = (t: { s: Sess; acc: Record<string, string> }) =>
    send(t.s, 'put', '/v1/pos/settings', { cashDifferenceAccountId: t.acc['4103'] }).expect(200);

  it('closes without an account for it, and posts a shortage once the account is chosen', async () => {
    const t = await till();
    await t.sync([t.sale('1', '23')]);
    expect((await close(t, '120')).body.difference).toBe('-3');
    expect(await shiftOf(t)).toMatchObject({
      difference: '-3',
      differencePosted: false,
      differenceError: 'CASH_DIFFERENCE_ACCOUNT_MISSING',
    });
    const save = (id: string | undefined) =>
      send(t.s, 'put', '/v1/pos/settings', { cashDifferenceAccountId: id });
    await save(t.acc['1102']).expect(400);
    await save(t.acc['5108']).expect(200);
    expect((await get(t.s, '/v1/pos/settings').expect(200)).body).toEqual({
      cashDifferenceAccountId: t.acc['5108'],
    });

    await closedIn2027(t);
    expect((await post(t).expect(200)).body).toEqual({ status: 'posted' });
    expect((await post(t).expect(200)).body).toEqual({ status: 'posted' });
    expect(await closing(t, '5108')).toBe('3.00');
    expect(await closing(t, '1101')).toBe('20.00');
    expect(await shiftOf(t)).toMatchObject({ differencePosted: true, differenceError: null });
  });

  it('posts by itself on closing, an overage as a credit', async () => {
    const t = await till();
    const today = new Date().getUTCFullYear();
    await sql(
      t.o.companyId,
      `WITH y AS (
         INSERT INTO fiscal_years (id, tenant_id, name, start_date, end_date)
         VALUES (gen_random_uuid(), $1, 'now', make_date($2, 1, 1), make_date($2, 12, 31))
         RETURNING id)
       INSERT INTO fiscal_periods (id, tenant_id, year_id, number, start_date, end_date, updated_at)
       SELECT gen_random_uuid(), $1, y.id, m, make_date($2, m, 1),
              (make_date($2, m, 1) + interval '1 month - 1 day')::date, now()
         FROM y, generate_series(1, 12) m`,
      [t.o.companyId, today],
    );
    await send(t.s, 'put', '/v1/pos/settings', {
      cashDifferenceAccountId: t.acc['4103'],
    }).expect(200);
    expect((await close(t, '101.5')).body.difference).toBe('1.5');
    expect(await shiftOf(t)).toMatchObject({ differencePosted: true });
    const [entry] = await sql(
      t.o.companyId,
      `SELECT sum(l.debit_base) FILTER (WHERE l.account_id = $1)::float AS cash,
              sum(l.credit_base) FILTER (WHERE l.account_id = $2)::float AS other
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
        WHERE e.source_type = 'pos.cash_difference' AND e.status = 'posted'`,
      [t.acc['1101'], t.acc['4103']],
    );
    expect(entry).toEqual({ cash: 1.5, other: 1.5 });
  });

  it('corrects the difference when cash sales post into a shift already closed', async () => {
    const t = await till();
    await closedShiftSetup(t);
    // Counted with the money of sales the server has not received: over until they post.
    expect((await close(t, '146')).body.difference).toBe('46');
    await closedIn2027(t);
    expect((await post(t).expect(200)).body).toEqual({ status: 'posted' });
    const sold = t.sale('1', '23');
    const res = await t.sync([sold, t.sale('1', '23'), t.giveBack(sold, '1', '23')]);
    expect(res.body.results).toMatchObject([
      { status: 'posted' },
      { status: 'posted' },
      { status: 'posted' },
    ]);
    expect(await shiftOf(t)).toMatchObject({ expected: '123', difference: '23' });
    // The drawer holds what was counted less what it opened with, which the books never saw.
    expect(await closing(t, '1101')).toBe('46.00');
    expect(await closing(t, '4103')).toBe('-23.00');
  });

  it('keeps a late sale failed until the difference account is chosen, when it needs one', async () => {
    const t = await till();
    await close(t, '100');
    await closedIn2027(t);
    const [result] = (await t.sync([t.sale('1', '23')])).body.results;
    expect(result).toMatchObject({
      status: 'failed',
      errorCode: 'CASH_DIFFERENCE_ACCOUNT_MISSING',
    });
    expect(await closing(t, '1101')).toBe('0.00');
    await send(t.s, 'put', '/v1/pos/settings', {
      cashDifferenceAccountId: t.acc['5108'],
    }).expect(200);
    await send(t.s, 'post', `/v1/pos/sales/${result.id}/retry`).expect(200);
    expect(await shiftOf(t)).toMatchObject({
      expected: '123',
      difference: '-23',
      differencePosted: true,
    });
    expect(await closing(t, '5108')).toBe('23.00');
    expect(await closing(t, '1101')).toBe('0.00');
  });

  it('has nothing to post for an open shift or an exact count, or for another company', async () => {
    const t = await till();
    expect((await post(t).expect(409)).body.code).toBe('SHIFT_NOT_CLOSED');
    await close(t, '100');
    expect((await post(t).expect(409)).body.code).toBe('NO_CASH_DIFFERENCE');
    const other = await till();
    await send(other.s, 'post', `/v1/pos/shifts/${t.shiftId}/post-difference`).expect(404);
    expect((await get(other.s, '/v1/pos/shifts').expect(200)).body).toEqual([]);
  });
});

describe('tracked items', () => {
  async function tracked() {
    const t = await till();
    const mk = async (sku: string, tracking: string) => {
      const id = (
        await send(t.s, 'post', '/v1/inventory/items', {
          sku,
          nameAr: sku,
          nameEn: sku,
          baseUnit: 'pcs',
          tracking,
        }).expect(201)
      ).body.id as string;
      await send(t.s, 'patch', `/v1/inventory/items/${id}`, {
        salePrice: '20',
        saleTaxCodeId: t.tax,
      }).expect(200);
      return id;
    };
    const batch = await mk('MILK', 'batch');
    const serial = await mk('PHONE', 'serial');
    const opening = (
      await send(t.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: t.wh,
        date: '2027-01-05',
        offsetAccountId: t.acc['3101'],
        lines: [
          { itemId: batch, qty: '5', unitCost: '4', lotCode: 'B2', expiryDate: '2027-09-01' },
          { itemId: serial, qty: '1', unitCost: '9', lotCode: 'SN-1' },
        ],
      }).expect(201)
    ).body.id;
    await send(t.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
    const catalog = async (query = `?deviceId=${t.device}`) =>
      (await get(t.s, `/v1/pos/catalog${query}`).expect(200)).body as {
        id: string;
        tracking: string;
        lots?: { code: string; qty: string; expiryDate: string | null }[];
      }[];
    const lots = async (id: string) => (await catalog()).find((i) => i.id === id)?.lots;
    return { ...t, batch, serial, catalog, lots };
  }

  it('gives a till the batches and serials of its warehouse, and an older till neither', async () => {
    const t = await tracked();
    expect(await t.lots(t.batch)).toEqual([{ code: 'B2', qty: '5', expiryDate: '2027-09-01' }]);
    expect(await t.lots(t.serial)).toEqual([{ code: 'SN-1', qty: '1', expiryDate: null }]);
    expect(await t.catalog('')).toEqual([]);
    const other = await till();
    await get(other.s, `/v1/pos/catalog?deviceId=${t.device}`).expect(404);
  });

  it('sells and takes back a batch and a serial by their codes', async () => {
    const t = await tracked();
    const milk = t.sale('2', '46', { itemId: t.batch, lotCode: 'B2' });
    const phone = t.sale('1', '23', { itemId: t.serial, lotCode: 'SN-1' });
    expect((await t.sync([milk, phone])).body.results).toMatchObject([
      { status: 'posted' },
      { status: 'posted' },
    ]);
    expect(await t.lots(t.batch)).toMatchObject([{ code: 'B2', qty: '3' }]);
    expect(await t.lots(t.serial)).toEqual([]);
    const [line] = (
      await get(t.s, `/v1/pos/devices/${t.device}/returnable?number=T1-2`).expect(200)
    ).body.lines;
    expect(line.lotCode).toBe('SN-1');

    expect((await t.sync([t.giveBack(phone, '1', '23')])).body.results).toMatchObject([
      { status: 'posted' },
    ]);
    expect(await t.lots(t.serial)).toMatchObject([{ code: 'SN-1', qty: '1' }]);
    const b = await books(t);
    expect(b.gl).toBe(b.stock);
  });

  it('keeps a serial sold twice for review, and stops offering what already left', async () => {
    const t = await tracked();
    const res = await t.sync([
      t.sale('1', '23', { itemId: t.serial, lotCode: 'SN-1' }),
      t.sale('1', '23', { itemId: t.serial, lotCode: 'SN-1' }),
      t.sale('4', '92', { itemId: t.batch }),
      // The price is wrong, so it does not post, but the goods are gone.
      t.sale('4', '90', { itemId: t.batch, lotCode: 'B2' }),
    ]);
    expect(res.body.results).toMatchObject([
      { status: 'posted' },
      { status: 'failed', errorCode: 'LOT_INSUFFICIENT' },
      { status: 'failed', errorCode: 'LOT_REQUIRED' },
      { status: 'failed', errorCode: 'TOTAL_MISMATCH' },
    ]);
    expect(await t.lots(t.batch)).toMatchObject([{ code: 'B2', qty: '1' }]);
  });
});

describe('prices with the tax inside', () => {
  /** Item A typed as 10.00 on the shelf, at 15%. */
  async function shelf() {
    const t = await till();
    await send(t.s, 'patch', `/v1/inventory/items/${t.itemA}`, {
      salePriceGross: '10',
      saleTaxCodeId: t.tax,
    }).expect(200);
    const line = (qty: string, more: object = {}) => ({
      itemId: t.itemA,
      qty,
      unitPrice: '10',
      priceIncludesTax: true,
      taxCodeId: t.tax,
      ...more,
    });
    const sell = (total: string, ...lines: object[]) => t.document({ total, lines });
    const invoice = async (seq: number) =>
      (
        await sql(
          t.o.companyId,
          `SELECT net_total::float AS net, tax_total::float AS tax, total::float AS total, status,
                  (SELECT sum(l.debit_base - l.credit_base)::float FROM journal_lines l
                    WHERE l.entry_id = i.journal_entry_id) AS out_of_balance
             FROM sales_invoices i WHERE memo = $1`,
          [`POS T1-${seq}`],
        )
      )[0];
    const flags = async () =>
      (await sql(t.o.companyId, 'SELECT flags FROM pos_sales ORDER BY seq')).map((r) => r.flags);
    return { ...t, line, sell, invoice, flags };
  }

  it('charges exactly the shelf price and takes the tax out of it', async () => {
    const t = await shelf();
    const res = await t.sync([
      t.sell('10', t.line('1')),
      t.sell('30', t.line('3')),
      t.sell('9', t.line('1', { discount: '1' })),
      // 3.3% off 30.00.
      t.sell('29.01', t.line('3', { discount: '0.99' })),
    ]);
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(
      Array(4).fill('posted'),
    );
    const posted = { status: 'posted', out_of_balance: 0 };
    expect(await t.invoice(1)).toEqual({ ...posted, net: 8.7, tax: 1.3, total: 10 });
    expect(await t.invoice(2)).toEqual({ ...posted, net: 26.09, tax: 3.91, total: 30 });
    expect(await t.invoice(3)).toEqual({ ...posted, net: 7.83, tax: 1.17, total: 9 });
    expect(await t.invoice(4)).toEqual({ ...posted, net: 25.23, tax: 3.78, total: 29.01 });
    // Exactly 10% off is not flagged; neither is the right price.
    expect(await t.flags()).toEqual([[], [], [], []]);
    expect(await closing(t, '1101')).toBe('78.01');
    const [stored] = await sql(
      t.o.companyId,
      `SELECT unit_price::float AS price, discount::float AS discount,
              gross_unit_price::float AS gross, gross_discount::float AS off
         FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.invoice_id
        WHERE i.memo = 'POS T1-3'`,
    );
    expect(stored).toEqual({ price: 8.695652, discount: 0.87, gross: 10, off: 1 });
  });

  it('takes a mixed cart, and an older till as before', async () => {
    const t = await shelf();
    const zero = (
      await send(t.s, 'post', '/v1/sales/tax-codes', {
        code: 'Z',
        nameAr: 'صفرية',
        nameEn: 'Zero',
        rate: '0',
        category: 'Z',
        exemptionCode: 'VATEX-SA-35',
      }).expect(201)
    ).body.id as string;
    const service = async (sku: string, more: object) =>
      (
        await send(t.s, 'post', '/v1/inventory/items', {
          sku,
          nameAr: sku,
          nameEn: sku,
          baseUnit: 'pcs',
          isStocked: false,
          ...more,
        }).expect(201)
      ).body.id as string;
    const net = await service('NET', { salePrice: '20', saleTaxCodeId: t.tax });
    const free = await service('ZERO', { salePriceGross: '5', saleTaxCodeId: zero });
    const res = await t.sync([
      t.sell(
        '38',
        t.line('1'),
        { itemId: net, qty: '1', unitPrice: '20', taxCodeId: t.tax },
        t.line('1', { itemId: free, unitPrice: '5', taxCodeId: zero }),
      ),
      // An older till sends the catalogue's price before tax and no flag.
      t.sell('10.01', { itemId: t.itemA, qty: '1', unitPrice: '8.695652', taxCodeId: t.tax }),
    ]);
    expect(res.body.results).toMatchObject([{ status: 'posted' }, { status: 'posted' }]);
    expect(await t.invoice(1)).toMatchObject({ net: 33.7, tax: 4.3, total: 38 });
    expect(await t.invoice(2)).toMatchObject({ net: 8.7, tax: 1.31, total: 10.01 });
    expect(await t.flags()).toEqual([[], []]);
  });

  it('pays back what was paid, cent for cent', async () => {
    const t = await shelf();
    const sold = t.sell('20', t.line('2'));
    await t.sync([sold]);
    const found = await get(t.s, `/v1/pos/devices/${t.device}/returnable?number=T1-1`).expect(200);
    expect(found.body.lines).toMatchObject([{ net: '17.39', tax: '2.61', priceIncludesTax: true }]);
    const res = await t.sync([t.giveBack(sold, '1', '10'), t.giveBack(sold, '1', '10')]);
    expect(res.body.results).toMatchObject([{ status: 'posted' }, { status: 'posted' }]);
    const notes = await sql(
      t.o.companyId,
      `SELECT net_total::text AS net, tax_total::text AS tax, total::float AS total
         FROM sales_credit_notes ORDER BY number`,
    );
    expect(notes.map((n) => [Number(n.net), Number(n.tax), n.total])).toEqual([
      [8.7, 1.3, 10],
      [8.69, 1.31, 10],
    ]);
    expect(await closing(t, '1101')).toBe('0.00');
  });

  it('flags a wrong price, and any shelf price of an item on a price list', async () => {
    const t = await shelf();
    await t.sync([t.sell('9', t.line('1', { unitPrice: '9' }))]);
    const list = (await send(t.s, 'post', '/v1/sales/price-lists', { name: 'كاشير' }).expect(201))
      .body.id as string;
    await send(t.s, 'put', `/v1/sales/price-lists/${list}/items/${t.itemA}`, {
      unitPrice: '8',
    }).expect(200);
    await sql(
      t.o.companyId,
      `UPDATE customers SET price_list_id = '${list}' WHERE id = '${t.walkIn}'`,
    );
    await t.sync([t.sell('10', t.line('1'))]);
    expect(await t.flags()).toEqual([['PRICE_DIFFERS'], ['PRICE_DIFFERS']]);
  });

  it('refuses a discount above the line, and a foreign currency', async () => {
    const t = await shelf();
    const res = await t.sync([t.sell('0', t.line('1', { discount: '10.01' }))]);
    expect(res.body.results).toMatchObject([{ status: 'failed', errorCode: 'DISCOUNT_TOO_LARGE' }]);
    const build = (more: object, line: object) =>
      app.get(PrismaService).forContext({ tenantId: t.o.companyId, userId: randomUUID() }, (tx) =>
        app.get(SalesInvoiceService).build(tx, t.o.companyId, COMPANY_SCOPE, {
          customerId: t.walkIn,
          warehouseId: t.wh,
          date: new Date('2027-01-10'),
          lines: [{ itemId: t.itemA, taxCodeId: t.tax, priceIncludesTax: true, ...line } as never],
          ...more,
        }),
      );
    const typed = { qty: '1', unitPrice: '10' };
    // A pack may be priced that way since the documents beyond the till can be.
    await expect(build({ currency: 'USD', fxRate: '3.75' }, typed)).rejects.toMatchObject({
      response: { code: 'PRICE_INCLUDES_TAX_UNSUPPORTED' },
    });
  });
});

describe('pos: further barcodes and the scale', () => {
  it('tells the till the scale prefix and the barcodes, and takes a weighed quantity', async () => {
    const t = await till();
    const state = () => get(t.s, `/v1/pos/devices/${t.device}/state`).expect(200);
    expect((await state()).body.scalePrefix).toBeUndefined();
    await send(t.s, 'put', '/v1/pos/settings', { scalePrefix: '30' }).expect(400);
    await send(t.s, 'put', '/v1/pos/settings', { scalePrefix: '21' }).expect(200);
    expect((await state()).body.scalePrefix).toBe('21');
    expect((await get(t.s, '/v1/pos/settings').expect(200)).body.scalePrefix).toBe('21');

    await send(t.s, 'patch', `/v1/inventory/items/${t.itemA}`, {
      salePrice: '20',
      saleTaxCodeId: t.tax,
    }).expect(200);
    const catalog = async () =>
      (await get(t.s, `/v1/pos/catalog?deviceId=${t.device}`).expect(200)).body as {
        id: string;
        barcodes?: string[];
      }[];
    const first = (await catalog())[0]!;
    expect(first.barcodes).toBeUndefined();
    await send(t.s, 'put', `/v1/inventory/items/${first.id}/barcodes`, {
      barcodes: ['6001'],
    }).expect(200);
    expect((await catalog())[0]!.barcodes).toEqual(['6001']);

    await send(t.s, 'put', '/v1/pos/settings', { scalePrefix: null }).expect(200);
    expect((await state()).body.scalePrefix).toBeUndefined();

    // A pack of 0.35 at 20 the kilogram, sold and then handed back.
    const sale = t.sale('0.35', '8.05');
    const res = await t.sync([sale, t.giveBack(sale, '0.35', '8.05')]);
    expect(res.body.results).toMatchObject([{ status: 'posted' }, { status: 'posted' }]);
  });
});
