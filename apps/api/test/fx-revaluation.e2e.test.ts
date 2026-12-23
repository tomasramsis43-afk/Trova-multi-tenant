import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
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
  const o = await ownerOf(`rev${seq}@example.com`, `Fx Revaluation ${seq}`);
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

/** A statement the app user runs inside the company, as RLS wants. */
async function sql(companyId: string, text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: db.appUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
    const res = await client.query(text, values);
    await client.query('COMMIT');
    return res;
  } finally {
    await client.end();
  }
}

/** A company selling and buying in dollars, with nothing open yet. */
async function fxSetup() {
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
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: c.expense }).expect(200);
  await send(s, 'post', '/v1/accounting/fx-settings/suggested').expect(200);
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
    }).expect(201)
  ).body.id as string;
  const supplier = (
    await send(s, 'post', '/v1/purchases/suppliers', {
      code: 'S1',
      nameAr: 'مورد',
      nameEn: 'Vendor',
      paymentTermsDays: 30,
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
  return { ...c, s, tax, customer, supplier };
}
type Fx = Awaited<ReturnType<typeof fxSetup>>;

/** 10 at 5 dollars with tax: 57.50 dollars, 215.63 riyals at 3.75. */
const lines = (c: Fx) => [{ itemId: c.itemA, qty: '10', unitPrice: '5', taxCodeId: c.tax }];
const usd = (c: Fx, date: string) => ({
  warehouseId: c.wh,
  date,
  currency: 'USD',
  fxRate: '3.75',
  lines: lines(c),
});

async function sale(c: Fx, date = '2027-01-10'): Promise<string> {
  const body = { ...usd(c, date), customerId: c.customer };
  const id = (await send(c.s, 'post', '/v1/sales/invoices', body).expect(201)).body.id as string;
  await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
  return id;
}

async function purchase(c: Fx, ref = 'P-1'): Promise<string> {
  const body = { ...usd(c, '2027-01-10'), supplierId: c.supplier, supplierRef: ref };
  const id = (await send(c.s, 'post', '/v1/purchases/invoices', body).expect(201)).body
    .id as string;
  await send(c.s, 'post', `/v1/purchases/invoices/${id}/post`).expect(200);
  return id;
}

/** A dollar receipt (customer) or payment (supplier) of one invoice. */
async function settle(
  c: Fx,
  side: 'sales/receipts' | 'purchases/payments',
  invoiceId: string,
  fxAmount: string,
  amount: string,
  date: string,
): Promise<string> {
  const party = side === 'sales/receipts' ? { customerId: c.customer } : { supplierId: c.supplier };
  const res = await send(c.s, 'post', `/v1/${side}`, {
    requestId: randomUUID(),
    ...party,
    branchId: c.branch,
    accountId: c.acc['1101'],
    date,
    amount,
    currency: 'USD',
    fxAmount,
    allocations: [{ invoiceId, fxAmount }],
  }).expect(201);
  return res.body.id as string;
}

async function balance(c: Fx, code: string, to: string): Promise<number> {
  const res = await get(c.s, `/v1/accounting/reports/trial-balance?to=${to}`).expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return Number(row?.closing ?? 0);
}

const run = (c: Fx, date: string, rate?: string, s: Sess = c.s) =>
  send(s, 'post', '/v1/accounting/fx-revaluations', {
    date,
    rates: [{ currency: 'USD', ...(rate ? { rate } : {}) }],
  });
const reverse = (c: Fx, id: string, s: Sess = c.s) =>
  send(s, 'post', `/v1/accounting/fx-revaluations/${id}/reverse`);
const list = async (s: Sess) => (await get(s, '/v1/accounting/fx-revaluations').expect(200)).body;
const preview = async (s: Sess, query: string) =>
  (await get(s, `/v1/accounting/fx-revaluations/preview?${query}`).expect(200)).body;

const newYear = (c: Fx) =>
  send(c.s, 'post', '/v1/accounting/fiscal-years', { startDate: '2028-01-01' }).expect(201);

/** Closes periods 1 to 11 and returns the call that closes the year. */
async function readyToClose(c: Fx) {
  const years = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body as {
    id: string;
    startDate: string;
    periods: { id: string }[];
  }[];
  const year = years.find((y) => y.startDate.startsWith('2027'))!;
  for (const p of year.periods.slice(0, 11)) {
    await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
  }
  return () =>
    send(c.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, {
      retainedEarningsAccountId: c.acc['3102'],
    });
}

describe('revaluing open foreign balances', () => {
  it('books a gain and a loss on the date and takes them back the next day', async () => {
    const c = await fxSetup();
    const invoice = await sale(c);
    await purchase(c);
    const before = await preview(c.s, 'date=2027-01-31&rates=USD:3.8');
    expect(before.currencies).toMatchObject([
      {
        currency: 'USD',
        rate: '3.8',
        blocked: null,
        gain: '2.87',
        loss: '2.87',
      },
    ]);
    expect(before.currencies[0].rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ side: 'ar', name: 'عميل', kind: 'unrealized' }),
        expect.objectContaining({ side: 'ap', name: 'مورد', kind: 'unrealized' }),
      ]),
    );
    expect(await list(c.s)).toEqual([]);

    await run(c, '2027-01-31', '3.8').expect(201);
    expect(await list(c.s)).toMatchObject([
      { date: '2027-01-31', currency: 'USD', rate: '3.8', gain: '2.87', loss: '2.87' },
    ]);
    // On the date: both debts at 3.80, the differences in the unrealised accounts.
    expect(await balance(c, '1103', '2027-01-31')).toBe(218.5);
    expect(Math.abs(await balance(c, '2101', '2027-01-31'))).toBe(218.5);
    expect(Math.abs(await balance(c, '4110', '2027-01-31'))).toBe(2.87);
    expect(Math.abs(await balance(c, '5113', '2027-01-31'))).toBe(2.87);
    // From the next day the books are as before.
    expect(await balance(c, '1103', '2027-02-01')).toBe(215.63);
    expect(await balance(c, '4110', '2027-02-01')).toBe(0);
    expect(await balance(c, '5113', '2027-02-01')).toBe(0);
    const aging = (
      await get(c.s, '/v1/accounting/reports/aging?party=customer&asOf=2027-03-31').expect(200)
    ).body;
    expect(aging.total).toBe('215.63');

    // Settled later, the realised difference is measured from the invoice: nothing twice.
    await settle(c, 'sales/receipts', invoice, '57.5', '220', '2027-02-05');
    expect(await balance(c, '1103', '2027-02-28')).toBe(0);
    expect(Math.abs(await balance(c, '4104', '2027-02-28'))).toBe(4.37);
    expect(await balance(c, '4110', '2027-02-28')).toBe(0);
  });

  it('takes the latest saved rate, and refuses what cannot be run', async () => {
    const c = await fxSetup();
    await sale(c);
    expect((await run(c, '2027-01-31').expect(400)).body.code).toBe('FX_RATE_REQUIRED');
    expect((await preview(c.s, 'date=2027-01-31')).currencies).toMatchObject([{ rate: null }]);
    await send(c.s, 'put', '/v1/accounting/fx-rates', {
      currency: 'USD',
      date: '2027-01-20',
      rate: '3.76',
    }).expect(200);
    await run(c, '2027-01-31').expect(201);
    expect(await list(c.s)).toMatchObject([{ rate: '3.76', gain: '0.57', loss: '0' }]);
    expect((await run(c, '2027-01-31', '3.9').expect(409)).body.code).toBe(
      'FX_REVALUATION_DUPLICATE',
    );
    expect((await run(c, '2027-01-25', '3.9').expect(409)).body.code).toBe(
      'FX_REVALUATION_LATER_EXISTS',
    );
    // Its reversal would fall in a year that does not exist yet.
    expect((await run(c, '2027-12-31', '3.8').expect(409)).body.code).toBe('NO_FISCAL_PERIOD');
    const year = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0];
    await send(c.s, 'patch', `/v1/accounting/periods/${year.periods[1].id}`, {
      status: 'closed',
    }).expect(200);
    expect((await run(c, '2027-02-15', '3.8').expect(409)).body.code).toBe('PERIOD_CLOSED');
    const eur = await send(c.s, 'post', '/v1/accounting/fx-revaluations', {
      date: '2027-03-31',
      rates: [{ currency: 'EUR', rate: '4' }],
    }).expect(409);
    expect(eur.body.code).toBe('FX_NOTHING_TO_REVALUE');
    expect(await list(c.s)).toHaveLength(1);
  });

  it('is undone as a whole, and can then be run again', async () => {
    const c = await fxSetup();
    await sale(c);
    const first = (await run(c, '2027-01-31', '3.6').expect(201)).body.runs[0].id as string;
    expect(await balance(c, '1103', '2027-01-31')).toBe(207);
    await run(c, '2027-02-28', '3.7').expect(201);
    expect((await reverse(c, first).expect(409)).body.code).toBe('FX_REVALUATION_LATER_EXISTS');
    const second = (await list(c.s))[0].id as string;
    await reverse(c, second).expect(200);
    await reverse(c, first).expect(200);
    expect(await balance(c, '1103', '2027-01-31')).toBe(215.63);
    expect(await balance(c, '1103', '2027-02-01')).toBe(215.63);
    expect(await balance(c, '5113', '2027-01-31')).toBe(0);
    expect((await reverse(c, first).expect(409)).body.code).toBe('FX_REVALUATION_REVERSED');
    expect(await list(c.s)).toMatchObject([{ reversed: true }, { reversed: true }]);
    await run(c, '2027-01-31', '3.8').expect(201);
  });

  it('lets the year close once the balances are revalued at its end', async () => {
    const c = await fxSetup();
    await sale(c);
    await purchase(c);
    await newYear(c);
    const close = await readyToClose(c);
    expect((await close().expect(409)).body).toMatchObject({
      code: 'FX_REVALUATION_REQUIRED',
      currencies: ['USD'],
    });
    const first = (await run(c, '2027-12-31', '3.8').expect(201)).body.runs[0].id as string;
    // Booked after the run: the balance is no longer at the closing rate.
    await sale(c, '2027-12-31');
    expect((await close().expect(409)).body.code).toBe('FX_REVALUATION_REQUIRED');
    await reverse(c, first).expect(200);
    await run(c, '2027-12-31', '3.8').expect(201);
    await close().expect(200);
    expect(await balance(c, '1103', '2028-01-01')).toBe(431.26);
    // The closed year is out of reach.
    const live = (await list(c.s)).find((r: { reversed: boolean }) => !r.reversed);
    expect((await reverse(c, live.id).expect(409)).body.code).toBe('PERIOD_CLOSED');
  });

  it('clears for good what is left in riyals with nothing left in dollars', async () => {
    const c = await fxSetup();
    const invoice = await purchase(c);
    const payment = await settle(c, 'purchases/payments', invoice, '28.75', '107.82', '2027-01-11');
    for (let i = 0; i < 2; i += 1) {
      const id = (
        await send(c.s, 'post', '/v1/purchases/returns', {
          invoiceId: invoice,
          date: '2027-01-12',
          reason: 'back',
          lines: [{ invoiceLineNo: 1, qty: '5' }],
        }).expect(201)
      ).body.id as string;
      await send(c.s, 'post', `/v1/purchases/returns/${id}/post`).expect(200);
    }
    await send(c.s, 'post', `/v1/purchases/payments/${payment}/reverse`, {
      date: '2027-01-13',
      reason: 'bounced',
    }).expect(200);
    expect(Math.abs(await balance(c, '2101', '2027-01-31'))).toBe(0.01);
    const realised = await balance(c, '4104', '2027-01-31');
    await newYear(c);
    const close = await readyToClose(c);
    await close().expect(409);
    expect((await preview(c.s, 'date=2027-12-31&rates=USD:3.8')).currencies[0].rows).toMatchObject([
      { kind: 'cleared', revalued: '0' },
    ]);
    await run(c, '2027-12-31', '3.8').expect(201);
    // Not taken back the next day, and not an unrealised difference.
    expect(await balance(c, '2101', '2028-01-31')).toBe(0);
    expect(Math.abs((await balance(c, '4104', '2027-12-31')) - realised)).toBeCloseTo(0.01, 6);
    expect(await balance(c, '4110', '2027-12-31')).toBe(0);
    await close().expect(200);
  });

  it('revalues a credit left by a credit note on a paid invoice', async () => {
    const c = await fxSetup();
    const invoice = await sale(c);
    await settle(c, 'sales/receipts', invoice, '57.5', '215.63', '2027-01-11');
    const note = (
      await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId: invoice,
        date: '2027-01-12',
        reason: 'back',
        lines: [{ invoiceLineNo: 1, qty: '10' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    await newYear(c);
    const close = await readyToClose(c);
    await close().expect(409);
    await run(c, '2027-12-31', '3.8').expect(201);
    // The customer is owed more riyals at the closing rate: a loss.
    expect(await list(c.s)).toMatchObject([{ gain: '0', loss: '2.87' }]);
    expect(await balance(c, '1103', '2027-12-31')).toBe(-218.5);
    await close().expect(200);
  });

  it('stays inside its company', async () => {
    const a = await fxSetup();
    const b = await fxSetup();
    await sale(a);
    const id = (await run(a, '2027-01-31', '3.8').expect(201)).body.runs[0].id as string;
    expect(await list(b.s)).toEqual([]);
    expect((await preview(b.s, 'date=2027-01-31')).currencies).toEqual([]);
    expect((await reverse(b, id).expect(404)).body.code).toBe('FX_REVALUATION_NOT_FOUND');
    for (const table of ['fx_revaluations', 'fx_revaluation_lines']) {
      expect((await sql(b.o.companyId, `SELECT 1 FROM ${table}`)).rows).toEqual([]);
      expect((await sql(a.o.companyId, `SELECT 1 FROM ${table}`)).rows.length).toBeGreaterThan(0);
    }
    // Another company's account cannot be chosen.
    const res = await send(b.s, 'put', '/v1/accounting/fx-settings/unrealized', {
      gainAccountId: a.acc['4110'],
      lossAccountId: b.acc['5113'],
    }).expect(400);
    expect(res.body.code).toBe('FX_UNREALIZED_ACCOUNT_INVALID');
  });

  it('needs the journal posting rights', async () => {
    const c = await fxSetup();
    await sale(c);
    const id = (await run(c, '2027-01-31', '3.8').expect(201)).body.runs[0].id as string;
    const role = await send(c.s, 'post', '/v1/roles', {
      key: 'viewer',
      nameAr: 'مطلع',
      nameEn: 'Viewer',
      permissions: ['accounting.journal.view'],
    }).expect(201);
    const email = 'viewer@rev.test';
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.body.id,
      scopeType: 'tenant',
    }).expect(201);
    const token = tokenFromLastMail(email);
    const viewer = await signUpAndIn(email);
    await send(viewer, 'post', '/v1/invitations/accept', { token }).expect(200);
    await send(viewer, 'post', '/v1/session/company', { companyId: c.o.companyId }).expect(200);
    expect(await list(viewer)).toHaveLength(1);
    expect((await run(c, '2027-02-28', '3.8', viewer).expect(403)).body.code).toBe(
      'PERMISSION_DENIED',
    );
    expect((await reverse(c, id, viewer).expect(403)).body.code).toBe('PERMISSION_DENIED');
    await send(viewer, 'post', '/v1/accounting/fx-settings/unrealized/suggested').expect(403);
  });
});
