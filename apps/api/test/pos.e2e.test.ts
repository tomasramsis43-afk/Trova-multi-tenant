import 'reflect-metadata';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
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
    line: { unitPrice?: string; discount?: string; itemId?: string } = {},
  ) =>
    document({
      total,
      lines: [{ itemId: c.itemA, qty, unitPrice: '20', taxCodeId: c.tax, ...line }],
    });
  const giveBack = (of: { payload: string }, qty: string, total: string) =>
    document({
      kind: 'return',
      originalTxnId: JSON.parse(of.payload).clientTxnId,
      reason: 'Damaged',
      total,
      lines: [{ lineNo: 1, qty }],
    });
  const sync = (sales: object[]) =>
    send(c.s, 'post', `/v1/pos/devices/${device}/sync`, { sales }).expect(200);
  return { ...c, device, shiftId, walkIn, sale, giveBack, sync };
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
    expect(state.body).toMatchObject({ vatNumber: '300000000000003', acceptsReturns: true });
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
