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
import { ADMIN_URL, createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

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

const TODAY = '2027-03-15';
let seq = 0;

interface Event {
  key: string;
  date: string;
  kind: string;
  party: string | null;
  number: string | null;
  memo: string | null;
  count: number;
  amount: string;
  sourceId: string | null;
  estimated: boolean;
  overdue: boolean;
}

async function company() {
  seq += 1;
  const o = await ownerOf(`owner${seq}@cash.example.com`, `Cash Co ${seq}`);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const pick = (type: string) =>
    accounts.find((a) => a.type === type && a.isPostable && !a.controlKind)!.id;
  const branch = (await get(s, '/v1/branches').expect(200)).body[0].id as string;
  const made = async (path: string, body: object) =>
    (await send(s, 'post', path, body).expect(201)).body.id as string;
  const post = (path: string, id: string) => send(s, 'post', `${path}/${id}/post`).expect(200);

  const entry = async (date: string, amount: string, dr: string, cr: string) => {
    const id = await made('/v1/accounting/journal', {
      date,
      memo: `${dr}-${cr}`,
      lines: [
        { accountId: acc[dr]!, debit: amount },
        { accountId: acc[cr]!, credit: amount },
      ],
    });
    await post('/v1/accounting/journal', id);
    return id;
  };

  const timeline = async (date = TODAY, who: Sess = s) => {
    const t = (await get(who, `/v1/accounting/reports/cash-timeline?date=${date}`).expect(200))
      .body;
    // The two promises of the contract, checked on every answer.
    const cents = (v: string) => BigInt(v.replace('.', ''));
    const sum = (t.past as Event[]).reduce((n, e) => n + cents(e.amount), cents(t.opening));
    expect(sum).toBe(cents(t.balance));
    const home = await get(who, `/v1/accounting/reports/summary?date=${date}`).expect(200);
    expect(t.balance).toBe(home.body.cash);
    const keys = [...t.past, ...t.upcoming].map((e: Event) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    return t as {
      currency: string;
      from: string;
      to: string;
      opening: string;
      balance: string;
      safeLimit: string | null;
      past: Event[];
      upcoming: Event[];
      overdue: { count: number; total: string; items: Record<string, string>[] };
    };
  };
  return { o, s, acc, pick, branch, made, post, entry, timeline };
}
type Co = Awaited<ReturnType<typeof company>>;

/** Adds what selling and buying need: a warehouse with stock, a customer and a supplier. */
async function trading(c: Co) {
  const { s, made, post, acc, pick, branch } = c;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: pick('revenue'),
    returnsAccountId: pick('revenue'),
    cogsAccountId: pick('expense'),
  }).expect(200);
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: pick('expense') }).expect(200);
  const warehouseId = await made('/v1/inventory/warehouses', {
    branchId: branch,
    code: 'MAIN',
    nameAr: 'الرئيسي',
    nameEn: 'Main',
  });
  const itemId = await made('/v1/inventory/items', {
    sku: 'A',
    nameAr: 'صنف',
    nameEn: 'Item',
    baseUnit: 'pcs',
  });
  const opening = await made('/v1/inventory/adjustments', {
    kind: 'opening',
    warehouseId,
    date: '2027-01-05',
    offsetAccountId: acc['3101'],
    lines: [{ itemId, qty: '1000', unitCost: '1' }],
  });
  await post('/v1/inventory/adjustments', opening);
  const party = (code: string, name: string) => ({
    code,
    nameAr: name,
    nameEn: name,
    paymentTermsDays: 30,
  });
  const taxCodeId = await made('/v1/sales/tax-codes', {
    code: 'Z0',
    nameAr: 'صفرية',
    nameEn: 'Zero',
    rate: '0',
    category: 'Z',
  });
  const customerId = await made('/v1/sales/customers', party('C1', 'عميل'));
  const supplierId = await made('/v1/purchases/suppliers', party('S1', 'مورد'));

  /** Posted, and due thirty days after `date`. */
  const sale = async (date: string, qty: string, memo?: string) => {
    const id = await made('/v1/sales/invoices', {
      customerId,
      warehouseId,
      date,
      memo,
      lines: [{ itemId, qty, unitPrice: '10', taxCodeId }],
    });
    await post('/v1/sales/invoices', id);
    return id;
  };
  const bill = async (date: string, qty: string) => {
    const id = await made('/v1/purchases/invoices', {
      supplierId,
      supplierRef: randomBytes(6).toString('hex'),
      warehouseId,
      date,
      lines: [{ itemId, qty, unitPrice: '10', taxCodeId }],
    });
    await post('/v1/purchases/invoices', id);
    return id;
  };
  const money =
    (side: 'sales' | 'purchases') =>
    async (date: string, amount: string, invoiceId?: string, reference?: string) => {
      const path = side === 'sales' ? '/v1/sales/receipts' : '/v1/purchases/payments';
      return made(path, {
        requestId: randomUUID(),
        ...(side === 'sales' ? { customerId } : { supplierId }),
        branchId: branch,
        accountId: acc['1101'],
        date,
        amount,
        reference,
        allocations: invoiceId ? [{ invoiceId, amount }] : [],
      });
    };
  return { customerId, supplierId, sale, bill, receipt: money('sales'), pay: money('purchases') };
}

const find = (list: Event[], kind: string, date: string, extra: Partial<Event> = {}) =>
  list.filter(
    (e) =>
      e.kind === kind &&
      e.date === date &&
      Object.entries(extra).every(([k, v]) => e[k as keyof Event] === v),
  );

describe('cash timeline', () => {
  it('adds up, groups a day, drops transfers and keeps the kind of a reversal', async () => {
    const c = await company();
    const t = await trading(c);
    await c.entry('2027-02-01', '10000', '1101', '3101'); // before the window
    await t.receipt('2027-03-02', '100.25');
    const big = await t.receipt('2027-03-02', '200.50');
    await c.entry('2027-03-03', '500', '1102', '1101'); // cash to bank
    await t.pay('2027-03-04', '40');
    await send(c.s, 'post', '/v1/accounting/expense-vouchers', {
      requestId: randomUUID(),
      date: '2027-03-05',
      branchId: c.branch,
      payee: 'المؤجر',
      cashAccountId: c.acc['1101'],
      expenseAccountId: c.pick('expense'),
      total: '75.10',
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/receipts/${big}/reverse`, {
      date: '2027-03-06',
      reason: 'bounced',
    }).expect(200);
    // A till's receipt carries the same mark as the invoice it pays.
    const till = await t.sale('2027-03-07', '3', 'POS T1-1');
    await t.receipt('2027-03-07', '30', till, 'POS T1-1');
    await c.entry('2027-03-20', '60', '1101', '3101'); // after today

    const a = await c.timeline();
    expect(a).toMatchObject({
      currency: 'SAR',
      from: '2027-03-01',
      to: '2027-04-14',
      opening: '10000.00',
      balance: '10015.15',
      safeLimit: null,
    });
    expect(a.past.map((e) => [e.date, e.kind, e.amount, e.count])).toEqual([
      ['2027-03-02', 'receipt', '300.75', 2],
      ['2027-03-04', 'payment', '-40.00', 1],
      ['2027-03-05', 'expense', '-75.10', 1],
      ['2027-03-06', 'receipt', '-200.50', 1],
      ['2027-03-07', 'pos', '30.00', 1],
    ]);
    expect(a.past[0]).toMatchObject({ party: 'عميل', number: null, memo: null, sourceId: null });
    expect(a.past[1]).toMatchObject({ party: 'مورد' });
    expect(a.past[1]!.number).toMatch(/^PAY-/);
    expect(a.past[1]!.sourceId).toBeTruthy();
    expect(a.past[2]).toMatchObject({ party: 'المؤجر' });
    expect(find(a.upcoming, 'other', '2027-03-20')).toMatchObject([{ amount: '60.00' }]);
  });

  it('expects what is still open on invoices, and keeps late customers apart', async () => {
    const c = await company();
    const t = await trading(c);
    // Due 30 days later: 2027-03-03 is late, 2027-03-22 is ahead.
    const late = await t.sale('2027-02-01', '50');
    await t.sale('2027-02-20', '10');
    const part = await t.sale('2027-02-20', '30');
    await t.receipt('2027-03-10', '100', part);
    const note = await c.made('/v1/sales/credit-notes', {
      invoiceId: part,
      date: '2027-03-11',
      reason: 'damaged',
      lines: [{ invoiceLineNo: 1, qty: '5' }],
    });
    await c.post('/v1/sales/credit-notes', note);
    const bounced = await t.receipt('2027-03-12', '500', late);
    await send(c.s, 'post', `/v1/sales/receipts/${bounced}/reverse`, {
      date: '2027-03-13',
      reason: 'bounced',
    }).expect(200);

    await t.bill('2027-02-01', '20'); // late
    const today = await t.bill('2027-02-13', '7'); // due today
    const ahead = await t.bill('2027-02-20', '9');
    await t.pay('2027-03-10', '15', ahead);
    await t.bill('2027-03-14', '1'); // due 2027-04-13, inside the window

    const a = await c.timeline();
    // 100 + (300 - 100 received - 50 credited); the late one is not among what is expected.
    expect(find(a.upcoming, 'sales_due', '2027-03-22')).toMatchObject([
      { amount: '250.00', count: 2, party: 'عميل', number: null, sourceId: null },
    ]);
    expect(find(a.upcoming, 'sales_due', '2027-03-03')).toEqual([]);
    expect(a.upcoming.filter((e) => e.kind === 'sales_due')).toHaveLength(1);
    expect(a.overdue).toMatchObject({
      count: 1,
      total: '500.00',
      items: [{ id: late, party: 'عميل', amount: '500.00', dueDate: '2027-03-03' }],
    });
    expect(find(a.upcoming, 'purchase_due', TODAY, { overdue: true })).toMatchObject([
      { amount: '-200.00', count: 1, party: 'مورد' },
    ]);
    expect(find(a.upcoming, 'purchase_due', TODAY, { overdue: false })).toMatchObject([
      { amount: '-70.00', sourceId: today },
    ]);
    expect(find(a.upcoming, 'purchase_due', '2027-03-22')).toMatchObject([{ amount: '-75.00' }]);
    expect(find(a.upcoming, 'purchase_due', '2027-04-13')).toMatchObject([{ amount: '-10.00' }]);
  });

  it('expects unpaid salaries, and estimates a month not made yet', async () => {
    const c = await company();
    const { s, branch } = c;
    const usual = (await get(s, '/v1/payroll/settings').expect(200)).body;
    delete usual.saved;
    delete usual.country;
    await send(s, 'put', '/v1/payroll/settings', usual).expect(200);
    const employee = await c.made('/v1/hr/employees', {
      branchId: branch,
      code: 'E1',
      nameAr: 'موظف',
      hireDate: '2020-01-01',
    });
    await send(s, 'post', `/v1/payroll/employees/${employee}/salaries`, {
      effectiveFrom: '2020-01-01',
      basic: '4000',
    }).expect(200);
    const run = await c.made('/v1/payroll/runs', { branchId: branch, month: '2027-02' });
    await c.post('/v1/payroll/runs', run);

    // Posted and unpaid: late, so today. March has no run: expected at its end.
    let a = await c.timeline();
    expect(find(a.upcoming, 'payroll_due', TODAY)).toMatchObject([
      { amount: '-4000.00', overdue: true, estimated: false, sourceId: run },
    ]);
    expect(find(a.upcoming, 'payroll_due', '2027-03-31')).toMatchObject([
      { amount: '-4000.00', estimated: true, sourceId: null, number: null },
    ]);
    // On its own date the run is not late yet.
    expect(
      find((await c.timeline('2027-02-20')).upcoming, 'payroll_due', '2027-02-28'),
    ).toMatchObject([{ overdue: false, estimated: false }]);

    await send(s, 'post', `/v1/payroll/runs/${run}/payments`, {
      date: '2027-03-01',
      accountId: c.acc['1101'],
    }).expect(201);
    // A draft stands for its month without being shown.
    await c.made('/v1/payroll/runs', { branchId: branch, month: '2027-03' });
    a = await c.timeline();
    expect(a.upcoming.filter((e) => e.kind === 'payroll_due')).toEqual([]);
    expect(find(a.past, 'payroll', '2027-03-01')).toMatchObject([{ amount: '-4000.00' }]);
  });

  it('keeps the safe limit for who may set it, one company at a time', async () => {
    const mine = await company();
    const theirs = await company();
    const t = await trading(mine);
    await mine.entry('2027-03-02', '900', '1101', '3101');
    await t.sale('2027-02-01', '5');
    await t.bill('2027-02-20', '5');

    const set = (amount: unknown, who: Sess = mine.s) =>
      send(who, 'put', '/v1/accounting/cash-limit', { amount });
    expect((await set('40000').expect(200)).body).toEqual({ safeLimit: '40000.00' });
    expect((await mine.timeline()).safeLimit).toBe('40000.00');
    await set('-1').expect(400);
    await set('1.001').expect(400);
    await set('100000000000000').expect(400);
    await set(5).expect(400);

    // The other company has its own limit and sees none of this money or these documents.
    const other = await theirs.timeline();
    expect(other).toMatchObject({
      opening: '0.00',
      balance: '0.00',
      safeLimit: null,
      past: [],
      upcoming: [],
      overdue: { count: 0, total: '0.00', items: [] },
    });
    await set('7', theirs.s).expect(200);
    expect((await mine.timeline()).safeLimit).toBe('40000.00');
    expect((await set(null).expect(200)).body).toEqual({ safeLimit: null });
    expect((await mine.timeline()).safeLimit).toBeNull();
    expect((await theirs.timeline()).safeLimit).toBe('7.00');

    const join = async (key: string, permissions: string[]) => {
      const roleId = await mine.made('/v1/roles', { key, nameAr: key, nameEn: key, permissions });
      const email = `${key}@cash.example.com`;
      await send(mine.s, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(
        201,
      );
      const token = tokenFromLastMail(email);
      const who = await signUpAndIn(email);
      await send(who, 'post', '/v1/invitations/accept', { token }).expect(200);
      return who;
    };
    const viewer = await join('cash_viewer', ['accounting.reports.view']);
    await mine.timeline(TODAY, viewer);
    await set('1', viewer).expect(403);
    const outsider = await join('no_reports', ['accounting.journal.view']);
    await get(outsider, `/v1/accounting/reports/cash-timeline?date=${TODAY}`).expect(403);

    // A lapsed company still reads, and changes nothing.
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.name}`;
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    await admin.query(
      "UPDATE subscriptions SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1",
      [mine.o.companyId],
    );
    await admin.end();
    await mine.timeline();
    expect((await set('1').expect(403)).body.code).toBe('SUBSCRIPTION_INACTIVE');
  });
});
