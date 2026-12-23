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

async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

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
  const o = await ownerOf(`view${seq}@example.com`, `View Co ${seq}`);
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
      phone: '0500000000',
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

const TODAY = '2027-03-01';

type Setup = Awaited<ReturnType<typeof setup>>;

/** A posted invoice of `qty` at 10 before 15% tax; due 30 days after `date`. */
async function posted(c: Setup, date: string, qty = '1'): Promise<string> {
  const id = await c.draft({ ...c.invoice(qty, '10'), date });
  await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
  return id;
}

async function pay(c: Setup, invoiceId: string, amount: string, date = '2027-02-20') {
  return (
    await send(c.s, 'post', '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: c.customer,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date,
      amount,
      allocations: [{ invoiceId, amount }],
    }).expect(201)
  ).body.id as string;
}

async function credit(c: Setup, invoiceId: string, qty: string) {
  const id = (
    await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId,
      date: '2027-02-20',
      reason: 'Damaged',
      lines: [{ invoiceLineNo: 1, qty }],
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'post', `/v1/sales/credit-notes/${id}/post`).expect(200);
}

const list = async (s: Sess, query = '') =>
  (await get(s, `/v1/sales/invoices${query}`).expect(200)).body as {
    id: string;
    number: string;
    open: string | null;
    customerName: string;
  }[];
const idsOf = async (s: Sess, query: string) => (await list(s, query)).map((r) => r.id);
const view = (name: string, more = '') => `?view=${name}&date=${TODAY}${more}`;
const summary = async (s: Sess) =>
  (await get(s, `/v1/sales/invoices/summary?date=${TODAY}`).expect(200)).body;
const journey = async (s: Sess, id: string) =>
  (await get(s, `/v1/sales/invoices/${id}/journey`).expect(200)).body;

/** One of each: late and part paid, open but not late, paid, credited away, and a draft. */
async function book() {
  const c = await setup();
  // Made out of due order, so that the order of a view cannot come from the order of creation.
  const current = await posted(c, '2027-02-15'); // due 17 March
  const late = await posted(c, '2027-01-10', '2'); // due 9 February
  const paid = await posted(c, '2027-01-12');
  const credited = await posted(c, '2027-01-11');
  await pay(c, late, '3');
  await credit(c, late, '1');
  await pay(c, paid, '11.5');
  await credit(c, credited, '1');
  const draft = await c.draft(c.invoice('1'));
  return { ...c, current, late, paid, credited, draft };
}

describe('the sales invoices list', () => {
  it('splits posted invoices into views, each in its order', async () => {
    const c = await book();
    expect(await idsOf(c.s, view('unpaid'))).toEqual([c.late, c.current]);
    expect(await idsOf(c.s, view('overdue'))).toEqual([c.late]);
    expect(await idsOf(c.s, view('paid'))).toEqual([c.paid, c.credited]);
    const rows = await list(c.s);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.open]))).toEqual({
      [c.current]: '11.5',
      // 23, less 11.5 credited, less 3 received.
      [c.late]: '8.5',
      [c.paid]: '0',
      [c.credited]: '0',
      [c.draft]: null,
    });
    expect(rows.every((r) => r.customerName === 'عميل')).toBe(true);
    // Due today is not late yet.
    expect(await idsOf(c.s, '?view=overdue&date=2027-02-09')).toEqual([]);
  });

  it('counts and adds up what the views hold', async () => {
    const c = await book();
    expect(await summary(c.s)).toEqual({
      open: '20',
      overdue: '8.5',
      counts: { unpaid: 2, overdue: 1, paid: 2, draft: 1, pending_approval: 0, rejected: 0 },
    });
    await get(c.s, '/v1/sales/invoices/summary').expect(400);
    await get(c.s, '/v1/sales/invoices/summary?date=2027-02-30').expect(400);
  });

  it('opens an invoice again when its receipt is reversed, and never shows below zero', async () => {
    const c = await setup();
    const id = await posted(c, '2027-01-10');
    const receipt = await pay(c, id, '11.5');
    expect(await idsOf(c.s, view('paid'))).toEqual([id]);
    await send(c.s, 'post', `/v1/sales/receipts/${receipt}/reverse`, {
      date: '2027-02-21',
      reason: 'Bounced',
    }).expect(200);
    expect(await idsOf(c.s, view('paid'))).toEqual([]);
    expect((await list(c.s, view('unpaid')))[0]!.open).toBe('11.5');
    expect((await journey(c.s, id)).receipts).toEqual([]);

    // Credited after it was paid: the company owes the customer, the invoice owes nothing.
    await pay(c, id, '11.5', '2027-02-22');
    await credit(c, id, '1');
    expect((await list(c.s, view('paid')))[0]!.open).toBe('0');
    expect(await summary(c.s)).toMatchObject({ open: '0', counts: { paid: 1, unpaid: 0 } });
  });

  it('pages a view, and filters it as it filters the list', async () => {
    const c = await book();
    expect(await idsOf(c.s, view('unpaid', '&limit=1'))).toEqual([c.late]);
    expect(await idsOf(c.s, view('unpaid', '&limit=1&offset=1'))).toEqual([c.current]);
    expect(await idsOf(c.s, view('unpaid', '&limit=1&offset=2'))).toEqual([]);
    expect(await idsOf(c.s, view('paid', '&limit=1&offset=1'))).toEqual([c.credited]);

    const number = (await list(c.s)).find((r) => r.id === c.late)!.number;
    expect(await idsOf(c.s, view('unpaid', `&number=${number.toLowerCase()}`))).toEqual([c.late]);
    // The same invoices match with a view as without one, pattern signs included.
    const open = [c.late, c.current];
    for (const typed of ['INV', '_', '%25', '%5C', 'I_V', 'nothing']) {
      const plain = await idsOf(c.s, `?status=posted&number=${typed}`);
      expect(await idsOf(c.s, view('unpaid', `&number=${typed}`))).toEqual(
        open.filter((id) => plain.includes(id)),
      );
    }
    expect(await idsOf(c.s, view('unpaid', '&from=2027-02-15&to=2027-02-15'))).toEqual([c.current]);
    expect(await idsOf(c.s, view('unpaid', `&customerId=${c.customer}`))).toHaveLength(2);
    expect(await idsOf(c.s, view('unpaid', `&customerId=${randomUUID()}`))).toEqual([]);
  });

  it('refuses a view with a status, without a day, or unknown', async () => {
    const c = await setup();
    for (const q of [
      view('unpaid', '&status=posted'),
      '?view=unpaid',
      view('late'),
      '?view=paid&date=2027-02-30',
    ]) {
      await get(c.s, `/v1/sales/invoices${q}`).expect(400);
    }
  });

  it('gives another company nothing', async () => {
    const a = await book();
    const b = await setup();
    for (const name of ['unpaid', 'overdue', 'paid']) {
      expect(await idsOf(b.s, view(name, `&customerId=${a.customer}`))).toEqual([]);
      expect(await idsOf(b.s, view(name))).toEqual([]);
    }
    expect(await summary(b.s)).toEqual({
      open: '0',
      overdue: '0',
      counts: { unpaid: 0, overdue: 0, paid: 0, draft: 0, pending_approval: 0, rejected: 0 },
    });
    await get(b.s, `/v1/sales/invoices/${a.late}/journey`).expect(404);
  });
});

/** Quote, order, invoice (posted) and a part payment. */
async function chain() {
  const c = await setup();
  const made = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  const quote = await made('/v1/sales/quotes', { ...c.invoice('2', '10'), date: '2027-01-07' });
  await send(c.s, 'post', `/v1/sales/quotes/${quote}/confirm`).expect(200);
  const order = await made(`/v1/sales/quotes/${quote}/convert`, { date: '2027-01-08' });
  await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
  const invoice = await made(`/v1/sales/orders/${order}/convert`, { date: '2027-01-10' });
  return { ...c, quote, order, inv: invoice };
}

describe('the journey of an invoice', () => {
  it('shows the quote, the order, the delivery and the receipts', async () => {
    const c = await chain();
    expect(await journey(c.s, c.inv)).toMatchObject({ delivery: null, receipts: [], open: null });
    await send(c.s, 'post', `/v1/sales/invoices/${c.inv}/post`).expect(200);
    const second = await pay(c, c.inv, '2', '2027-02-02');
    const first = await pay(c, c.inv, '3.5', '2027-02-01');
    expect(await journey(c.s, c.inv)).toEqual({
      customer: { id: c.customer, name: 'عميل', phone: '0500000000' },
      quote: { id: c.quote, number: expect.stringMatching(/^QUO-/), date: '2027-01-07' },
      order: { id: c.order, number: expect.stringMatching(/^SO-/), date: '2027-01-08' },
      delivery: { date: '2027-01-10', warehouse: 'الرئيسي' },
      receipts: [
        { id: first, number: expect.any(String), date: '2027-02-01', amount: '3.5' },
        { id: second, number: expect.any(String), date: '2027-02-02', amount: '2' },
      ],
      open: '17.5',
      fxOpen: null,
    });
  });

  it('has no quote, order or delivery for a service invoiced on its own', async () => {
    const c = await setup();
    const service = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'S',
        nameAr: 'S',
        nameEn: 'S',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    const id = await c.draft(c.invoice('1', '10', service));
    await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    expect(await journey(c.s, id)).toMatchObject({
      quote: null,
      order: null,
      delivery: null,
      receipts: [],
      open: '11.5',
    });
    await get(c.s, `/v1/sales/invoices/${randomUUID()}/journey`).expect(404);
    await get(c.s, '/v1/sales/invoices/nothing/journey').expect(400);
  });

  it('finds an older link on the order, and a quote invoiced directly', async () => {
    const c = await chain();
    // No route writes either shape today: older orders, and data that names a quote.
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.name}`;
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    try {
      await admin.query('DELETE FROM sales_order_invoices WHERE invoice_id = $1', [c.inv]);
      expect((await journey(c.s, c.inv)).order).toMatchObject({ id: c.order });
      await admin.query('UPDATE sales_orders SET invoice_id = NULL WHERE id = $1', [c.order]);
      await admin.query('UPDATE sales_orders SET invoice_id = $1 WHERE id = $2', [c.inv, c.quote]);
      expect(await journey(c.s, c.inv)).toMatchObject({ quote: { id: c.quote }, order: null });
    } finally {
      await admin.end();
    }
  });

  it('leaves out what the reader may not see', async () => {
    const c = await chain();
    await send(c.s, 'post', `/v1/sales/invoices/${c.inv}/post`).expect(200);
    await pay(c, c.inv, '3');
    const role = async (key: string, permissions: string[]) =>
      (await send(c.s, 'post', '/v1/roles', { key, nameAr: key, nameEn: key, permissions })).body
        .id as string;
    const only = await join(
      c.s,
      `only${seq}@example.com`,
      await role('only_invoices', ['sales.invoices.view']),
    );
    const seen = await journey(only, c.inv);
    expect(seen).toMatchObject({
      customer: { name: 'عميل', phone: null },
      quote: { id: c.quote },
      order: { id: c.order },
      receipts: [],
      open: '20',
    });

    // The same permissions, and receipts and customers too, but for one branch.
    const all = await role('branch_reader', [
      'sales.invoices.view',
      'sales.receipts.view',
      'sales.customers.view',
    ]);
    const email = `branch${seq}@example.com`;
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: all,
      scopeType: 'branch',
      scopeId: c.branch,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const limited = await signUpAndIn(email);
    await send(limited, 'post', '/v1/invitations/accept', { token }).expect(200);
    expect(await journey(limited, c.inv)).toMatchObject({
      quote: { id: c.quote },
      order: { id: c.order },
      receipts: [{ amount: '3' }],
      open: '20',
      delivery: { warehouse: 'الرئيسي' },
    });

    // An invoice of another branch is not there for them, nor counted.
    const other = (
      await send(c.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const wh = (
      await send(c.s, 'post', '/v1/inventory/warehouses', {
        branchId: other,
        code: 'WHB',
        nameAr: 'ب',
        nameEn: 'B',
      }).expect(201)
    ).body.id as string;
    const service = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'S',
        nameAr: 'S',
        nameEn: 'S',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    const away = await c.draft({ ...c.invoice('1', '10', service), warehouseId: wh });
    await send(c.s, 'post', `/v1/sales/invoices/${away}/post`).expect(200);
    await get(limited, `/v1/sales/invoices/${away}/journey`).expect(404);
    expect(await idsOf(limited, view('unpaid'))).toEqual([c.inv]);
    expect(await idsOf(c.s, view('unpaid'))).toHaveLength(2);
    expect(await summary(limited)).toMatchObject({ open: '20', counts: { unpaid: 1 } });
    expect(await summary(c.s)).toMatchObject({ open: '31.5', counts: { unpaid: 2 } });
  });
});
