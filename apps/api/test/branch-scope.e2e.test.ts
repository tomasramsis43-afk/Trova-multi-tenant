import 'reflect-metadata';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { BRANCH_ROUTE } from '../src/authz/branch-scope.js';
import { PERMISSION_KEYS } from '../src/authz/permissions.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;

const PASSWORD = 'correct horse battery';
const PUBLIC_KEY = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .publicKey.export({ type: 'spki', format: 'der' })
  .toString('base64');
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

/** Runs SQL as the app role inside one company. */
async function sql(tenantId: string, q: string) {
  const client = new pg.Client({ connectionString: db.appUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await client.query(q);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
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
  const o = await ownerOf(`sale${seq}@example.com`, `Sales Co ${seq}`);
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

// Branch-scoped roles (FR-CORE-07): a permission held for one branch reaches that branch's
// documents on the routes that opted in, and nothing anywhere else.

const EVERYTHING = [...PERMISSION_KEYS];

async function makeRole(o: Sess, key: string, permissions: string[]): Promise<string> {
  return (
    await send(o, 'post', '/v1/roles', { key, nameAr: key, nameEn: key, permissions }).expect(201)
  ).body.id as string;
}

async function joinBranches(
  o: Sess,
  email: string,
  grants: { roleId: string; branchId: string }[],
): Promise<Sess> {
  const [first, ...rest] = grants;
  await send(o, 'post', '/v1/invitations', {
    email,
    roleId: first!.roleId,
    scopeType: 'branch',
    scopeId: first!.branchId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  if (rest.length) {
    const members = (await get(o, '/v1/members').expect(200)).body as {
      id: string;
      email: string;
    }[];
    await send(o, 'put', `/v1/members/${members.find((m) => m.email === email)!.id}/roles`, {
      roles: grants.map((g) => ({ roleId: g.roleId, scopeType: 'branch', scopeId: g.branchId })),
    }).expect(200);
  }
  return s;
}

/** A company with two branches (A: the first one, B), a warehouse in each, and stock in both. */
async function twoBranches() {
  const c = await setup();
  const branchB = (
    await send(c.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
  ).body.id as string;
  const whB = (
    await send(c.s, 'post', '/v1/inventory/warehouses', {
      branchId: branchB,
      code: 'WHB',
      nameAr: 'ب',
      nameEn: 'B',
    }).expect(201)
  ).body.id as string;
  const opening = (
    await send(c.s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: whB,
      date: '2027-01-05',
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
    }).expect(201)
  ).body.id;
  await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
  const service = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'SRV',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'pcs',
      isStocked: false,
    }).expect(201)
  ).body.id as string;
  const inB = (qty: string) => ({ ...c.invoice(qty), warehouseId: whB });
  const note = (invoiceId: string, warehouseId = c.wh) => ({
    ...c.invoice('1', '5', service),
    warehouseId,
    correction: { invoiceId, reason: 'price' },
  });
  const all = await makeRole(c.s, 'branch_all', EVERYTHING);
  const userA = await joinBranches(c.s, `a${seq}@branch.test`, [
    { roleId: all, branchId: c.branch },
  ]);
  return { ...c, branchA: c.branch, branchB, whB, service, inB, note, all, userA };
}

const read = async (s: Sess, id: string) =>
  (await get(s, `/v1/sales/invoices/${id}`).expect(200)).body;
const ids = async (s: Sess, query = '') =>
  ((await get(s, `/v1/sales/invoices${query}`).expect(200)).body as { id: string }[])
    .map((r) => r.id)
    .sort();
const answer = (res: request.Response) => ({ status: res.status, body: res.body as unknown });

describe('branch-scoped roles on sales invoices', () => {
  it('lists only the own branch, whatever the filters', async () => {
    const c = await twoBranches();
    const a = await c.draft(c.invoice('1'));
    const b = await c.draft(c.inB('1'));
    const posted = (await send(c.s, 'post', `/v1/sales/invoices/${b}/post`).expect(200)).body;

    expect(await ids(c.s)).toEqual([a, b].sort());
    expect(await ids(c.userA)).toEqual([a]);
    expect(await ids(c.userA, `?customerId=${c.customer}`)).toEqual([a]);
    expect(await ids(c.userA, `?number=${posted.number}`)).toEqual([]);
    expect(await ids(c.userA, '?status=posted')).toEqual([]);
    expect(await ids(c.s, `?number=${posted.number}`)).toEqual([b]);
  });

  it('answers for another branch exactly as for a missing invoice, and changes nothing', async () => {
    const c = await twoBranches();
    const b = await c.draft(c.inB('1'));
    const before = await read(c.s, b);
    const calls = (id: string) => [
      () => get(c.userA, `/v1/sales/invoices/${id}`),
      // A valid replacement that would move the invoice into the user's own branch.
      () => send(c.userA, 'put', `/v1/sales/invoices/${id}`, c.invoice('2')),
      () => send(c.userA, 'delete', `/v1/sales/invoices/${id}`),
      () => send(c.userA, 'post', `/v1/sales/invoices/${id}/post`),
    ];
    const missing = calls(randomUUID());
    for (const [i, call] of calls(b).entries()) {
      const res = await call();
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('INVOICE_NOT_FOUND');
      expect(answer(res)).toEqual(answer(await missing[i]!()));
    }
    expect(await read(c.s, b)).toEqual(before);

    // A posted one gives nothing away either: not that it is closed.
    await send(c.s, 'post', `/v1/sales/invoices/${b}/post`).expect(200);
    for (const call of calls(b)) expect((await call()).body.code).toBe('INVOICE_NOT_FOUND');
  });

  it('cannot create in, or move to, a warehouse of another branch', async () => {
    const c = await twoBranches();
    const unknown = await send(c.userA, 'post', '/v1/sales/invoices', {
      ...c.invoice('1'),
      warehouseId: randomUUID(),
    });
    const other = await send(c.userA, 'post', '/v1/sales/invoices', c.inB('1'));
    expect(other.body.code).toBe('WAREHOUSE_NOT_FOUND');
    expect(answer(other)).toEqual(answer(unknown));

    const a = await c.draft(c.invoice('1'));
    const before = await read(c.s, a);
    const moved = await send(c.userA, 'put', `/v1/sales/invoices/${a}`, c.inB('1'));
    expect(answer(moved)).toEqual(answer(unknown));
    expect(await read(c.s, a)).toEqual(before);
    expect(await ids(c.s)).toEqual([a]);
  });

  it('cannot correct an invoice of another branch, and does not see its debit notes', async () => {
    const c = await twoBranches();
    const a = await c.draft(c.invoice('1'));
    const b = await c.draft(c.inB('1'));
    await send(c.s, 'post', `/v1/sales/invoices/${a}/post`).expect(200);
    await send(c.s, 'post', `/v1/sales/invoices/${b}/post`).expect(200);

    const other = await send(c.userA, 'post', '/v1/sales/invoices', c.note(b));
    const missing = await send(c.userA, 'post', '/v1/sales/invoices', c.note(randomUUID()));
    expect(other.status).toBe(404);
    expect(answer(other)).toEqual(answer(missing));

    // Company-wide users may put the note in another branch than the original's.
    const noteOfAinB = await c.draft(c.note(a, c.whB));
    const noteOfBinA = await c.draft(c.note(b));
    expect((await read(c.s, a)).debitNotes).toHaveLength(1);
    expect((await read(c.userA, a)).debitNotes).toEqual([]);
    await get(c.userA, `/v1/sales/invoices/${noteOfAinB}`).expect(404);

    // The note is in the user's branch, the invoice it corrects is not.
    await send(c.s, 'post', `/v1/sales/invoices/${noteOfBinA}/post`).expect(200);
    expect((await read(c.s, noteOfBinA)).correctsNumber).toMatch(/^INV-/);
    expect((await read(c.userA, noteOfBinA)).correctsNumber).toBeNull();

    const draftOfBinA = await c.draft(c.note(b));
    const before = await read(c.s, draftOfBinA);
    const body: Partial<ReturnType<typeof c.note>> = c.note(b);
    delete body.correction;
    const edit = await send(c.userA, 'put', `/v1/sales/invoices/${draftOfBinA}`, body);
    expect(edit.status).toBe(404);
    expect(edit.body.code).toBe('INVOICE_NOT_FOUND');
    expect(await read(c.s, draftOfBinA)).toEqual(before);
  });

  it('runs the whole cycle in the own branch', async () => {
    const c = await twoBranches();
    const id = (await send(c.userA, 'post', '/v1/sales/invoices', c.invoice('1')).expect(201)).body
      .id as string;
    await send(c.userA, 'put', `/v1/sales/invoices/${id}`, c.invoice('2')).expect(200);
    expect(await read(c.userA, id)).toMatchObject({ total: '46', branchId: c.branchA });
    const posted = await send(c.userA, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    expect(posted.body.number).toMatch(/^INV-/);

    const note = (await send(c.userA, 'post', '/v1/sales/invoices', c.note(id)).expect(201)).body
      .id;
    await send(c.userA, 'post', `/v1/sales/invoices/${note}/post`).expect(200);
    expect((await read(c.userA, id)).debitNotes).toHaveLength(1);
    expect((await read(c.userA, note)).correctsNumber).toBe(posted.body.number);

    const extra = (await send(c.userA, 'post', '/v1/sales/invoices', c.invoice('1')).expect(201))
      .body.id;
    await send(c.userA, 'delete', `/v1/sales/invoices/${extra}`).expect(204);
  });

  it('does not tell a branch user what the customer owes the company', async () => {
    const c = await twoBranches();
    const b = await c.draft(c.inB('5'));
    await send(c.s, 'post', `/v1/sales/invoices/${b}/post`).expect(200);
    const a = await c.draft(c.invoice('5'));
    const company = await send(c.s, 'post', `/v1/sales/invoices/${a}/post`).expect(409);
    expect(company.body).toMatchObject({ code: 'CREDIT_LIMIT_EXCEEDED', owed: '115' });
    const branch = await send(c.userA, 'post', `/v1/sales/invoices/${a}/post`).expect(409);
    expect(branch.body.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(branch.body).not.toHaveProperty('owed');
  });

  it('writes only in the branches where the writing permission is held', async () => {
    const c = await twoBranches();
    const viewer = await makeRole(c.s, 'viewer', ['sales.invoices.view']);
    const maker = await makeRole(c.s, 'maker', ['sales.invoices.create']);
    const user = await joinBranches(c.s, `v${seq}@branch.test`, [
      { roleId: viewer, branchId: c.branchA },
      { roleId: viewer, branchId: c.branchB },
      { roleId: maker, branchId: c.branchA },
    ]);
    const b = await c.draft(c.inB('1'));
    const before = await read(c.s, b);
    expect(await ids(user)).toEqual([b]);

    const create = await send(user, 'post', '/v1/sales/invoices', c.inB('1'));
    expect(create.body.code).toBe('WAREHOUSE_NOT_FOUND');
    await send(user, 'put', `/v1/sales/invoices/${b}`, c.invoice('1')).expect(404);
    await send(user, 'delete', `/v1/sales/invoices/${b}`).expect(404);
    // Posting is not held anywhere.
    const post = await send(user, 'post', `/v1/sales/invoices/${b}/post`).expect(403);
    expect(post.body).toMatchObject({
      code: 'PERMISSION_DENIED',
      permission: 'sales.invoices.post',
    });
    expect(await read(c.s, b)).toEqual(before);
    await send(user, 'post', '/v1/sales/invoices', c.invoice('1')).expect(201);
  });

  it('lists the warehouses of the own branches, and serves the reference data', async () => {
    const c = await twoBranches();
    const codes = async (s: Sess) =>
      ((await get(s, '/v1/inventory/warehouses').expect(200)).body as { code: string }[]).map(
        (w) => w.code,
      );
    expect(await codes(c.s)).toEqual(['MAIN', 'WHB']);
    expect(await codes(c.userA)).toEqual(['MAIN']);
    await get(c.userA, '/v1/sales/tax-codes').expect(200);
    await get(c.userA, '/v1/sales/print-header').expect(200);
    await get(c.userA, `/v1/sales/price-lists/for-customer/${c.customer}`).expect(200);
  });
});

const SAME_AS_MISSING = async (
  calls: (id: string) => (() => request.Test)[],
  id: string,
  code: string,
) => {
  const missing = calls(randomUUID());
  for (const [i, call] of calls(id).entries()) {
    const res = await call();
    expect(`${i} ${res.status} ${res.body.code}`).toBe(`${i} 404 ${code}`);
    expect(answer(res)).toEqual(answer(await missing[i]!()));
  }
};
const made = async (s: Sess, path: string, body: object) =>
  (await send(s, 'post', path, body).expect(201)).body.id as string;
const listed = async (s: Sess, path: string) =>
  ((await get(s, path).expect(200)).body as { id: string }[]).map((r) => r.id).sort();

describe.each([
  ['quotes', '/v1/sales/quotes'],
  ['orders', '/v1/sales/orders'],
])('branch-scoped roles on sales %s', (kind, url) => {
  it('lists and shows only the own branch, and changes nothing elsewhere', async () => {
    const c = await twoBranches();
    const a = await made(c.s, url, c.invoice('1'));
    const b = await made(c.s, url, c.inB('1'));
    expect(await listed(c.userA, url)).toEqual([a]);
    expect(await listed(c.userA, `${url}?customerId=${c.customer}`)).toEqual([a]);
    expect(await listed(c.s, url)).toEqual([a, b].sort());

    const calls = (id: string) => [
      () => get(c.userA, `${url}/${id}`),
      () => send(c.userA, 'put', `${url}/${id}`, c.invoice('2')),
      () => send(c.userA, 'post', `${url}/${id}/confirm`),
      () => send(c.userA, 'post', `${url}/${id}/cancel`),
      () => send(c.userA, 'post', `${url}/${id}/convert`, { date: '2027-01-12' }),
    ];
    const read = async () => (await get(c.s, `${url}/${b}`).expect(200)).body;
    const draft = await read();
    await SAME_AS_MISSING(calls, b, 'DOCUMENT_NOT_FOUND');
    expect(await read()).toEqual(draft);
    // Nor once it is confirmed and could be converted.
    await send(c.s, 'post', `${url}/${b}/confirm`).expect(200);
    const confirmed = await read();
    await SAME_AS_MISSING(calls, b, 'DOCUMENT_NOT_FOUND');
    expect(await read()).toEqual(confirmed);
  });

  it('cannot create in, or move to, another branch, and works in its own', async () => {
    const c = await twoBranches();
    const out = await send(c.userA, 'post', url, c.inB('1')).expect(400);
    expect(out.body.code).toBe('WAREHOUSE_NOT_FOUND');
    const id = await made(c.userA, url, c.invoice('1'));
    const moved = await send(c.userA, 'put', `${url}/${id}`, c.inB('1')).expect(400);
    expect(moved.body.code).toBe('WAREHOUSE_NOT_FOUND');
    await send(c.userA, 'put', `${url}/${id}`, c.invoice('2')).expect(200);
    await send(c.userA, 'post', `${url}/${id}/confirm`).expect(200);
    const next = await made(c.userA, `${url}/${id}/convert`, { date: '2027-01-12' });
    const target = kind === 'quotes' ? '/v1/sales/orders' : '/v1/sales/invoices';
    expect((await get(c.userA, `${target}/${next}`).expect(200)).body.branchId).toBe(c.branchA);
    const extra = await made(c.userA, url, c.invoice('1'));
    await send(c.userA, 'post', `${url}/${extra}/cancel`).expect(200);
  });
});

describe('documents made from a sales order that left the branch', () => {
  it('are not named to a branch user', async () => {
    const c = await twoBranches();
    const quote = await made(c.s, '/v1/sales/quotes', c.inB('1'));
    await send(c.s, 'post', `/v1/sales/quotes/${quote}/confirm`).expect(200);
    const order = await made(c.s, `/v1/sales/quotes/${quote}/convert`, { date: '2027-01-12' });
    await send(c.s, 'put', `/v1/sales/orders/${order}`, c.invoice('1')).expect(200);
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    const invoice = await made(c.s, `/v1/sales/orders/${order}/convert`, { date: '2027-01-12' });
    await send(c.s, 'put', `/v1/sales/invoices/${invoice}`, c.inB('1')).expect(200);

    const seen = (await get(c.userA, `/v1/sales/orders/${order}`).expect(200)).body;
    expect(seen).toMatchObject({ sourceId: null, invoiceId: null, invoiceIds: [] });
    const all = (await get(c.s, `/v1/sales/orders/${order}`).expect(200)).body;
    expect(all).toMatchObject({ sourceId: quote, invoiceId: invoice, invoiceIds: [invoice] });
  });
});

async function posted(c: Awaited<ReturnType<typeof twoBranches>>, body: object) {
  const id = await c.draft(body);
  await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
  return id;
}

describe('branch-scoped roles on credit notes', () => {
  const url = '/v1/sales/credit-notes';
  const note = (invoiceId: string) => ({
    invoiceId,
    date: '2027-01-12',
    reason: 'return',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });

  it('lists and shows only the own branch, and changes nothing elsewhere', async () => {
    const c = await twoBranches();
    const invA = await posted(c, c.invoice('2'));
    const invB = await posted(c, c.inB('2'));
    const a = await made(c.s, url, note(invA));
    const b = await made(c.s, url, note(invB));
    expect(await listed(c.userA, url)).toEqual([a]);
    expect(await listed(c.userA, `${url}?invoiceId=${invB}`)).toEqual([]);

    const before = (await get(c.s, `${url}/${b}`).expect(200)).body;
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () => send(c.userA, 'put', `${url}/${id}`, note(invA)),
        () => send(c.userA, 'delete', `${url}/${id}`),
        () => send(c.userA, 'post', `${url}/${id}/post`),
      ],
      b,
      'CREDIT_NOTE_NOT_FOUND',
    );
    expect((await get(c.s, `${url}/${b}`).expect(200)).body).toEqual(before);

    // Neither a new note nor an existing one can be pointed at another branch's invoice.
    await SAME_AS_MISSING(
      (id) => [
        () => send(c.userA, 'post', url, note(id)),
        () => send(c.userA, 'put', `${url}/${a}`, note(id)),
      ],
      invB,
      'INVOICE_NOT_FOUND',
    );
    expect((await get(c.s, `${url}/${a}`).expect(200)).body.invoiceId).toBe(invA);
  });

  it('runs the whole cycle in the own branch', async () => {
    const c = await twoBranches();
    const inv = await posted(c, c.invoice('2'));
    const id = await made(c.userA, url, note(inv));
    await send(c.userA, 'put', `${url}/${id}`, note(inv)).expect(200);
    await send(c.userA, 'post', `${url}/${id}/post`).expect(200);
    const extra = await made(c.userA, url, note(inv));
    await send(c.userA, 'delete', `${url}/${extra}`).expect(204);
  });
});

describe('branch-scoped roles on receipts', () => {
  const url = '/v1/sales/receipts';
  const receipt = (
    c: Awaited<ReturnType<typeof twoBranches>>,
    branchId: string,
    amount: string,
    allocations: { invoiceId: string; amount: string }[] = [],
  ) => ({
    requestId: randomUUID(),
    customerId: c.customer,
    branchId,
    accountId: c.acc['1101'],
    date: '2027-01-15',
    amount,
    allocations,
  });

  it('lists, shows and offers only the own branch', async () => {
    const c = await twoBranches();
    const invA = await posted(c, c.invoice('1'));
    const invB = await posted(c, c.inB('1'));
    const a = await made(c.s, url, receipt(c, c.branchA, '5'));
    const b = await made(c.s, url, receipt(c, c.branchB, '5'));
    expect(await listed(c.userA, url)).toEqual([a]);
    expect(await listed(c.userA, `${url}?customerId=${c.customer}`)).toEqual([a]);
    await get(c.userA, `${url}/${a}`).expect(200);
    expect(await listed(c.userA, `${url}/open-invoices?customerId=${c.customer}`)).toEqual([invA]);
    expect(await listed(c.s, `${url}/open-invoices?customerId=${c.customer}`)).toEqual(
      [invA, invB].sort(),
    );

    const options = (await get(c.userA, `${url}/options`).expect(200)).body as {
      branches: { id: string }[];
      accounts: object[];
    };
    expect(options.branches.map((x) => x.id)).toEqual([c.branchA]);
    expect(options.accounts.length).toBeGreaterThan(0);
    expect(JSON.stringify(options.accounts)).not.toMatch(/balance|debit|credit/i);

    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () =>
          send(c.userA, 'post', `${url}/${id}/allocations`, {
            allocations: [{ invoiceId: invA, amount: '1' }],
          }),
        () => send(c.userA, 'post', `${url}/${id}/reverse`, { date: '2027-01-16', reason: 'x' }),
      ],
      b,
      'RECEIPT_NOT_FOUND',
    );
    expect((await get(c.s, `${url}/${b}`).expect(200)).body).toMatchObject({
      allocations: [],
      reversal: null,
    });
  });

  it('cannot receive in another branch, nor settle its invoices', async () => {
    const c = await twoBranches();
    const invA = await posted(c, c.invoice('1'));
    const invB = await posted(c, c.inB('1'));
    const out = await send(c.userA, 'post', url, receipt(c, c.branchB, '5')).expect(400);
    expect(out.body.code).toBe('BRANCH_NOT_FOUND');
    const toB = await send(
      c.userA,
      'post',
      url,
      receipt(c, c.branchA, '5', [{ invoiceId: invB, amount: '5' }]),
    ).expect(409);
    expect(toB.body.code).toBe('INVOICE_NOT_OPEN');

    const mine = receipt(c, c.branchA, '10', [{ invoiceId: invA, amount: '5' }]);
    const id = await made(c.userA, url, mine);
    const later = await send(c.userA, 'post', `${url}/${id}/allocations`, {
      allocations: [{ invoiceId: invB, amount: '5' }],
    }).expect(409);
    expect(later.body.code).toBe('INVOICE_NOT_OPEN');
    await send(c.userA, 'post', `${url}/${id}/reverse`, {
      date: '2027-01-16',
      reason: 'x',
    }).expect(200);

    // A repeated request never hands back a receipt of another branch.
    const theirs = receipt(c, c.branchB, '7');
    await made(c.s, url, theirs);
    const replay = await send(c.userA, 'post', url, { ...theirs, branchId: c.branchA }).expect(409);
    expect(replay.body.code).toBe('REQUEST_ID_REUSED');
  });

  it('receives into cash and bank only, never into the till of another branch', async () => {
    const c = await twoBranches();
    const account = async (code: string) =>
      made(c.s, '/v1/accounting/accounts', {
        code,
        nameAr: code,
        nameEn: code,
        type: 'asset',
        parentId: c.acc['11'],
      });
    const tillA = await account('110150');
    const tillB = await account('110151');
    const other = await account('1190');
    const walkIn = await made(c.s, '/v1/sales/customers', {
      code: 'CASH',
      nameAr: 'نقدي',
      nameEn: 'Walk-in',
    });
    const device = (code: string, warehouseId: string, cashAccountId: string) =>
      made(c.s, '/v1/pos/devices', {
        code,
        name: code,
        warehouseId,
        cashAccountId,
        customerId: walkIn,
        publicKey: PUBLIC_KEY,
      });
    await device('T1', c.wh, tillA);
    await device('T2', c.whB, tillB);

    const offered = async (s: Sess) =>
      (
        (await get(s, `${url}/options`).expect(200)).body as { accounts: { id: string }[] }
      ).accounts.map((a) => a.id);
    expect(await offered(c.s)).toEqual(expect.arrayContaining([tillA, tillB, other]));
    const mine = await offered(c.userA);
    expect(mine).toEqual(expect.arrayContaining([c.acc['1101'], c.acc['1102'], tillA]));
    expect(mine).not.toContain(tillB);
    expect(mine).not.toContain(other);

    for (const accountId of [tillB, other]) {
      const body = { ...receipt(c, c.branchA, '5'), accountId };
      const res = await send(c.userA, 'post', url, body).expect(400);
      expect(res.body.code).toBe('ACCOUNT_INVALID');
    }
    const id = await made(c.userA, url, { ...receipt(c, c.branchA, '5'), accountId: tillA });
    expect((await get(c.userA, `${url}/${id}`).expect(200)).body.account).toMatchObject({
      code: '110150',
    });
    // Company-wide users are not narrowed.
    await made(c.s, url, { ...receipt(c, c.branchA, '5'), accountId: other });
  });

  it('gives the form choices only to who may record a receipt', async () => {
    const c = await twoBranches();
    const viewer = await makeRole(c.s, 'rv', ['sales.receipts.view']);
    const user = await joinBranches(c.s, `rv${seq}@branch.test`, [
      { roleId: viewer, branchId: c.branchA },
    ]);
    const res = await get(user, `${url}/options`).expect(403);
    expect(res.body.permission).toBe('sales.receipts.create');
    const id = await made(c.s, url, receipt(c, c.branchA, '5'));
    expect((await get(user, `${url}/${id}`).expect(200)).body.account.code).toBe('1101');
  });

  it('keeps a receipt that reaches another branch from being undone or read into', async () => {
    const c = await twoBranches();
    const invA = await posted(c, c.invoice('1'));
    const invB = await posted(c, c.inB('1'));
    const id = await made(
      c.s,
      url,
      receipt(c, c.branchA, '10', [
        { invoiceId: invA, amount: '4' },
        { invoiceId: invB, amount: '6' },
      ]),
    );
    const seen = (await get(c.userA, `${url}/${id}`).expect(200)).body as {
      allocations: { invoiceId: string | null; amount: string }[];
    };
    expect(seen.allocations.map((a) => `${a.invoiceId} ${a.amount}`).sort()).toEqual(
      [`${invA} 4`, 'null 6'].sort(),
    );
    const res = await send(c.userA, 'post', `${url}/${id}/reverse`, {
      date: '2027-01-16',
      reason: 'x',
    }).expect(403);
    expect(res.body.code).toBe('RECEIPT_HAS_OTHER_BRANCH');
    expect((await get(c.s, `${url}/${id}`).expect(200)).body.reversal).toBeNull();
  });

  it('does not show a branch user the receipts of another branch on their invoice', async () => {
    const c = await twoBranches();
    const invA = await posted(c, c.invoice('1'));
    await made(c.s, url, receipt(c, c.branchB, '3', [{ invoiceId: invA, amount: '3' }]));
    await made(c.s, url, receipt(c, c.branchA, '4', [{ invoiceId: invA, amount: '4' }]));
    const amounts = async (s: Sess) =>
      (
        (await get(s, `/v1/sales/invoices/${invA}/journey`).expect(200)).body as {
          receipts: { amount: string }[];
        }
      ).receipts
        .map((r) => r.amount)
        .sort();
    expect(await amounts(c.userA)).toEqual(['4']);
    expect(await amounts(c.s)).toEqual(['3', '4']);
  });
});

describe('customers and items for a branch user', () => {
  it('are read without the credit limit, and never written', async () => {
    const c = await twoBranches();
    const list = async (s: Sess) =>
      (await get(s, '/v1/sales/customers').expect(200)).body as { creditLimit: string | null }[];
    expect((await list(c.s))[0]!.creditLimit).toBe('200');
    expect((await list(c.userA))[0]!.creditLimit).toBeNull();
    expect(Object.keys((await list(c.userA))[0]!).join()).not.toMatch(/balance|owed|debt/i);
    await get(c.userA, '/v1/inventory/items').expect(200);
    const price = await made(c.s, '/v1/sales/price-lists', { name: 'VIP' });
    await get(c.userA, '/v1/sales/price-lists').expect(200);
    await get(c.userA, `/v1/sales/price-lists/${price}/items`).expect(200);

    const writes: ['post' | 'put' | 'patch', string][] = [
      ['post', '/v1/sales/customers'],
      ['patch', `/v1/sales/customers/${c.customer}`],
      ['post', '/v1/inventory/items'],
      ['patch', `/v1/inventory/items/${c.itemA}`],
      ['put', `/v1/inventory/items/${c.itemA}/units`],
      ['post', '/v1/sales/price-lists'],
      ['patch', `/v1/sales/price-lists/${price}`],
      ['put', `/v1/sales/price-lists/${price}/items/${c.itemA}`],
      ['post', `/v1/sales/price-lists/${price}/import`],
    ];
    for (const [method, path] of writes) {
      const res = await send(c.userA, method, path, {});
      expect(`${path} ${res.status} ${res.body.code}`).toBe(`${path} 403 PERMISSION_DENIED`);
    }
    const access = (await get(c.userA, '/v1/me/access').expect(200)).body.access;
    expect(access.branchOnly).toContain('sales.customers.manage');
    expect((await get(c.s, '/v1/me/access').expect(200)).body.access.branchOnly).toEqual([]);
  });
});

/** `twoBranches` plus what purchases need. */
async function supply() {
  const c = await twoBranches();
  await send(c.s, 'put', '/v1/purchases/settings', { expenseAccountId: c.expense }).expect(200);
  const supplier = await made(c.s, '/v1/purchases/suppliers', {
    code: 'S1',
    nameAr: 'مورد',
    nameEn: 'Vendor',
    paymentTermsDays: 30,
    email: 'vendor@example.com',
  });
  const order = (warehouseId = c.wh) => ({
    supplierId: supplier,
    warehouseId,
    date: '2027-01-05',
    lines: [{ itemId: c.itemA, qty: '4', unitPrice: '5', taxCodeId: c.tax }],
  });
  let ref = 0;
  const bill = (warehouseId = c.wh) => ({
    supplierId: supplier,
    supplierRef: `R-${(ref += 1)}`,
    warehouseId,
    date: '2027-01-10',
    lines: [{ itemId: c.itemA, qty: '4', unitPrice: '5', taxCodeId: c.tax }],
  });
  const ok = async (s: Sess, path: string, body: object = {}) =>
    (await send(s, 'post', path, body).expect(200)).body;
  return { ...c, supplier, order, bill, ok };
}

/** Lines of a confirmed order, as a delivery names them. */
async function delivery(s: Sess, orderId: string, qty: string) {
  const { lines } = (await get(s, `/v1/purchases/orders/${orderId}`).expect(200)).body;
  return {
    orderId,
    date: '2027-01-06',
    lines: [{ orderLineId: (lines as { id: string }[])[0]!.id, qty }],
  };
}

const refusedWith = async (res: request.Test, status: number, code: string) => {
  const r = await res;
  expect(`${r.status} ${r.body.code}`).toBe(`${status} ${code}`);
};

describe('branch-scoped roles on stock', () => {
  it('reads balances, lots and movements of the own warehouses only', async () => {
    const c = await twoBranches();
    for (const path of [
      'stock',
      'lots',
      `moves?itemId=${c.itemA}`,
      'reports/low-stock',
      'reports/slow-moving',
    ]) {
      const res = await get(c.userA, `/v1/inventory/${path}`);
      expect(`${path} ${res.status} ${JSON.stringify(res.body.code)}`).toBe(
        `${path} 200 undefined`,
      );
      expect(JSON.stringify(res.body)).not.toContain(c.whB);
    }
    for (const path of ['stock?', `moves?itemId=${c.itemA}&`]) {
      const own = await get(c.userA, `/v1/inventory/${path}`).expect(200);
      expect(JSON.stringify(own.body)).toContain(c.wh);
      const other = await get(c.userA, `/v1/inventory/${path}warehouseId=${c.whB}`).expect(200);
      expect(other.body).toEqual([]);
    }
    await get(c.userA, '/v1/inventory/settings').expect(200);
    await get(c.userA, `/v1/inventory/items/${c.itemA}/units`).expect(200);
    await refusedWith(get(c.userA, '/v1/inventory/valuation'), 403, 'PERMISSION_DENIED');
  });

  it('keeps stock documents to the own warehouses and safe accounts', async () => {
    const c = await twoBranches();
    const url = '/v1/inventory/adjustments';
    const doc = (warehouseId: string, offsetAccountId = c.expense) => ({
      kind: 'adjustment',
      warehouseId,
      date: '2027-01-08',
      offsetAccountId,
      lines: [{ itemId: c.itemA, qty: '-1' }],
    });
    const b = await made(c.s, url, doc(c.whB));
    expect(await listed(c.userA, url)).not.toContain(b);
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () => send(c.userA, 'put', `${url}/${id}`, doc(c.wh)),
        () => send(c.userA, 'delete', `${url}/${id}`),
        () => send(c.userA, 'post', `${url}/${id}/post`),
      ],
      b,
      'ADJUSTMENT_NOT_FOUND',
    );

    const offered = (await get(c.userA, `${url}/options`).expect(200)).body.accounts as {
      id: string;
      type: string;
    }[];
    expect(offered.map((a) => a.id)).toContain(c.expense);
    expect(offered.filter((a) => a.type === 'asset' || a.type === 'liability')).toEqual([]);
    await refusedWith(send(c.userA, 'post', url, doc(c.whB)), 400, 'WAREHOUSE_NOT_FOUND');
    await refusedWith(
      send(c.userA, 'post', url, doc(c.wh, c.acc['1101']!)),
      400,
      'OFFSET_ACCOUNT_INVALID',
    );

    const a = await made(c.userA, url, doc(c.wh));
    await refusedWith(send(c.userA, 'put', `${url}/${a}`, doc(c.whB)), 400, 'WAREHOUSE_NOT_FOUND');
    await send(c.userA, 'put', `${url}/${a}`, doc(c.wh)).expect(200);
    const read = (await get(c.userA, `${url}/${a}`).expect(200)).body;
    expect(read.offsetAccount.code).toEqual(expect.any(String));
    await send(c.userA, 'post', `${url}/${a}/post`).expect(200);
    const dropped = await made(c.userA, url, doc(c.wh));
    await send(c.userA, 'delete', `${url}/${dropped}`).expect(204);
  });

  it('counts a style only in the own warehouses', async () => {
    const t = await twoBranches();
    const style = (
      await send(t.s, 'post', '/v1/inventory/item-styles', {
        nameAr: 'قميص',
        skuPrefix: 'SHIRT',
        sizes: ['M'],
        colors: [],
        baseUnit: 'pcs',
      }).expect(201)
    ).body as { id: string; items: { id: string }[] };
    const opening = (
      await send(t.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: t.whB,
        date: '2027-01-05',
        offsetAccountId: t.acc['3101'],
        lines: [{ itemId: style.items[0]!.id, qty: '4', unitCost: '5' }],
      }).expect(201)
    ).body.id;
    await send(t.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
    const path = `/v1/inventory/item-styles/${style.id}/stock`;
    expect((await get(t.s, path).expect(200)).body).toEqual({ [style.items[0]!.id]: '4' });
    expect((await get(t.userA, path).expect(200)).body).toEqual({});
  });

  it('counts only the own warehouses', async () => {
    const c = await twoBranches();
    const url = '/v1/inventory/counts';
    const start = (warehouseId: string) => ({
      warehouseId,
      date: '2027-01-08',
      offsetAccountId: c.expense,
      itemIds: [c.itemA],
    });
    const lines = { lines: [{ itemId: c.itemA, qty: '10' }] };
    const b = await made(c.s, url, start(c.whB));
    expect(await listed(c.userA, url)).toEqual([]);
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () => send(c.userA, 'put', `${url}/${id}/lines`, lines),
        () => send(c.userA, 'post', `${url}/${id}/complete`),
        () => send(c.userA, 'post', `${url}/${id}/cancel`),
      ],
      b,
      'COUNT_NOT_FOUND',
    );
    await refusedWith(send(c.userA, 'post', url, start(c.whB)), 400, 'WAREHOUSE_NOT_FOUND');

    const a = await made(c.userA, url, start(c.wh));
    expect(await listed(c.userA, url)).toEqual([a]);
    await get(c.userA, `${url}/${a}`).expect(200);
    await send(c.userA, 'put', `${url}/${a}/lines`, lines).expect(204);
    const done = await send(c.userA, 'post', `${url}/${a}/complete`);
    expect([done.status, done.body.code]).toEqual([200, undefined]);
    const next = await made(c.userA, url, start(c.wh));
    await send(c.userA, 'post', `${url}/${next}/cancel`).expect(204);
  });

  it('moves stock only between two branches both within reach', async () => {
    const c = await twoBranches();
    const url = '/v1/inventory/transfers';
    const move = (fromWarehouseId: string, toWarehouseId: string, id: string = randomUUID()) => ({
      id,
      fromWarehouseId,
      toWarehouseId,
      date: '2027-01-08',
      lines: [{ itemId: c.itemA, qty: '1' }],
    });
    for (const [from, to] of [
      [c.wh, c.whB],
      [c.whB, c.wh],
    ]) {
      await refusedWith(send(c.userA, 'post', url, move(from!, to!)), 404, 'WAREHOUSE_NOT_FOUND');
    }
    await send(c.s, 'post', url, move(c.wh, c.whB)).expect(200);
    expect((await get(c.userA, url).expect(200)).body).toEqual([]);

    const both = await joinBranches(c.s, `both${seq}@branch.test`, [
      { roleId: c.all, branchId: c.branchA },
      { roleId: c.all, branchId: c.branchB },
    ]);
    await send(both, 'post', url, move(c.wh, c.whB)).expect(200);
    expect((await get(both, url).expect(200)).body).toHaveLength(2);

    // Drafts, the printed document and posting stay within reach too.
    const drafts = `${url}/drafts`;
    const body = {
      fromWarehouseId: c.wh,
      toWarehouseId: c.whB,
      date: '2027-01-09',
      lines: [{ itemId: c.itemA, qty: '1' }],
    };
    const id = await made(c.s, drafts, body);
    expect((await get(c.userA, drafts).expect(200)).body).toEqual([]);
    for (const refused of [
      get(c.userA, `${url}/${id}`),
      send(c.userA, 'put', `${drafts}/${id}`, body),
      send(c.userA, 'delete', `${drafts}/${id}`),
      send(c.userA, 'post', `${drafts}/${id}/post`),
    ]) {
      await refusedWith(refused, 404, 'DOCUMENT_NOT_FOUND');
    }
    await refusedWith(send(c.userA, 'post', drafts, body), 404, 'WAREHOUSE_NOT_FOUND');
  });
});

describe('branch-scoped roles on purchases', () => {
  it('reaches the attachments of the own branch only', async () => {
    const c = await supply();
    const theirs = await made(c.s, '/v1/purchases/invoices', c.bill(c.whB));
    const url = `/v1/attachments/purchase-invoices/${theirs}`;
    const file = { fileName: 'a.pdf', data: Buffer.from('%PDF-1.4').toString('base64') };
    const added = await made(c.s, url, file);
    for (const refused of [
      get(c.userA, url),
      get(c.userA, `${url}/${added}`),
      send(c.userA, 'post', url, file),
      send(c.userA, 'delete', `${url}/${added}`),
    ]) {
      await refusedWith(refused, 404, 'DOCUMENT_NOT_FOUND');
    }
  });

  it('keeps orders and receipts to the own warehouses', async () => {
    const c = await supply();
    const url = '/v1/purchases/orders';
    const receipts = '/v1/purchases/receipts';
    const b = await made(c.s, url, c.order(c.whB));
    await c.ok(c.s, `${url}/${b}/confirm`);
    const received = await made(c.s, receipts, await delivery(c.s, b, '1'));
    expect(await listed(c.userA, url)).toEqual([]);
    expect(await listed(c.userA, receipts)).toEqual([]);
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () => get(c.userA, `${url}/${id}/billable`),
        () => send(c.userA, 'put', `${url}/${id}`, c.order()),
        () => send(c.userA, 'post', `${url}/${id}/confirm`),
        () => send(c.userA, 'post', `${url}/${id}/cancel`),
        () => send(c.userA, 'post', `${url}/${id}/close`),
      ],
      b,
      'ORDER_NOT_FOUND',
    );
    const other = await delivery(c.s, b, '1');
    await refusedWith(send(c.userA, 'post', receipts, other), 404, 'ORDER_NOT_FOUND');
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${receipts}/${id}`),
        () => send(c.userA, 'delete', `${receipts}/${id}`),
        () => send(c.userA, 'post', `${receipts}/${id}/post`),
        () =>
          send(c.userA, 'post', `${receipts}/${id}/reverse`, { date: '2027-01-07', reason: 'x' }),
      ],
      received,
      'RECEIPT_NOT_FOUND',
    );

    await refusedWith(send(c.userA, 'post', url, c.order(c.whB)), 400, 'WAREHOUSE_NOT_FOUND');
    const a = await made(c.userA, url, c.order());
    await refusedWith(
      send(c.userA, 'put', `${url}/${a}`, c.order(c.whB)),
      400,
      'WAREHOUSE_NOT_FOUND',
    );
    await send(c.userA, 'put', `${url}/${a}`, c.order()).expect(200);
    await c.ok(c.userA, `${url}/${a}/confirm`);
    await get(c.userA, `${url}/${a}/billable`).expect(200);
    const mine = await made(c.userA, receipts, await delivery(c.userA, a, '1'));
    await send(c.userA, 'put', `${receipts}/${mine}`, await delivery(c.userA, a, '2')).expect(200);
    await refusedWith(send(c.userA, 'put', `${receipts}/${mine}`, other), 404, 'ORDER_NOT_FOUND');
    await c.ok(c.userA, `${receipts}/${mine}/post`);
    await get(c.userA, `${receipts}/${mine}`).expect(200);
    await c.ok(c.userA, `${receipts}/${mine}/reverse`, { date: '2027-01-07', reason: 'x' });
    const spare = await made(c.userA, receipts, await delivery(c.userA, a, '1'));
    await send(c.userA, 'delete', `${receipts}/${spare}`).expect(204);
    await c.ok(c.userA, `${url}/${a}/close`);
    const unwanted = await made(c.userA, url, c.order());
    await c.ok(c.userA, `${url}/${unwanted}/cancel`);
  });

  it('keeps invoices and debit notes to the own warehouses', async () => {
    const c = await supply();
    const url = '/v1/purchases/invoices';
    const returns = '/v1/purchases/returns';
    const note = (invoiceId: string) => ({
      invoiceId,
      date: '2027-01-12',
      reason: 'damaged',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
    const b = await made(c.s, url, c.bill(c.whB));
    await send(c.s, 'post', `${url}/${b}/post`).expect(200);
    const draftB = await made(c.s, url, c.bill(c.whB));
    const backB = await made(c.s, returns, note(b));
    expect(await listed(c.userA, url)).toEqual([]);
    expect(await listed(c.userA, returns)).toEqual([]);
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () => send(c.userA, 'put', `${url}/${id}`, c.bill()),
        () => send(c.userA, 'delete', `${url}/${id}`),
        () => send(c.userA, 'post', `${url}/${id}/post`),
      ],
      draftB,
      'INVOICE_NOT_FOUND',
    );
    await refusedWith(send(c.userA, 'post', returns, note(b)), 404, 'INVOICE_NOT_FOUND');
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${returns}/${id}`),
        () => send(c.userA, 'delete', `${returns}/${id}`),
        () => send(c.userA, 'post', `${returns}/${id}/post`),
      ],
      backB,
      'RETURN_NOT_FOUND',
    );

    await refusedWith(send(c.userA, 'post', url, c.bill(c.whB)), 400, 'WAREHOUSE_NOT_FOUND');
    const a = await made(c.userA, url, c.bill());
    await refusedWith(
      send(c.userA, 'put', `${url}/${a}`, c.bill(c.whB)),
      400,
      'WAREHOUSE_NOT_FOUND',
    );
    await send(c.userA, 'put', `${url}/${a}`, c.bill()).expect(200);
    await send(c.userA, 'post', `${url}/${a}/post`).expect(200);
    await get(c.userA, `${url}/${a}`).expect(200);
    expect(await listed(c.userA, url)).toEqual([a]);
    const spare = await made(c.userA, url, c.bill());
    await send(c.userA, 'delete', `${url}/${spare}`).expect(204);

    const back = await made(c.userA, returns, note(a));
    await refusedWith(
      send(c.userA, 'put', `${returns}/${back}`, note(b)),
      404,
      'INVOICE_NOT_FOUND',
    );
    await send(c.userA, 'put', `${returns}/${back}`, note(a)).expect(200);
    await get(c.userA, `${returns}/${back}`).expect(200);
    expect(await listed(c.userA, returns)).toEqual([back]);
    await send(c.userA, 'post', `${returns}/${back}/post`).expect(200);
    const unwanted = await made(c.userA, returns, note(a));
    await send(c.userA, 'delete', `${returns}/${unwanted}`).expect(204);
  });

  it('keeps purchase requests and their quotes to the own branch', async () => {
    const c = await supply();
    const url = '/v1/purchases/requests';
    const ask = (warehouseId = c.wh) => ({
      warehouseId,
      date: '2027-01-05',
      lines: [{ itemId: c.itemA, qty: '3' }],
    });
    const quote = async (s: Sess, id: string) => {
      const line = (await get(s, `${url}/${id}`).expect(200)).body.lines[0].id as string;
      return {
        supplierId: c.supplier,
        date: '2027-01-06',
        prices: [{ requestLineId: line, unitPrice: '10', taxCodeId: c.tax }],
      };
    };
    const b = await made(c.s, url, ask(c.whB));
    expect(await listed(c.userA, url)).toEqual([]);
    const prices = await quote(c.s, b);
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () => send(c.userA, 'put', `${url}/${id}`, ask()),
        () => send(c.userA, 'post', `${url}/${id}/submit`),
        () => send(c.userA, 'post', `${url}/${id}/approve`),
        () => send(c.userA, 'post', `${url}/${id}/reject`, { reason: 'no need' }),
        () => send(c.userA, 'post', `${url}/${id}/cancel`),
        () => send(c.userA, 'put', `${url}/${id}/quotes`, prices),
        () =>
          send(c.userA, 'post', `${url}/${id}/order`, {
            quoteId: randomUUID(),
            date: '2027-01-07',
          }),
      ],
      b,
      'REQUEST_NOT_FOUND',
    );

    await refusedWith(send(c.userA, 'post', url, ask(c.whB)), 400, 'WAREHOUSE_NOT_FOUND');
    // Asked by the owner: nobody approves their own request.
    const a = await made(c.s, url, ask());
    await c.ok(c.s, `${url}/${a}/submit`);
    await c.ok(c.userA, `${url}/${a}/approve`);
    const quoted = await send(c.userA, 'put', `${url}/${a}/quotes`, await quote(c.userA, a));
    expect(quoted.status).toBe(200);
    const read = (await get(c.userA, `${url}/${a}`).expect(200)).body;
    const ordered = await send(c.userA, 'post', `${url}/${a}/order`, {
      quoteId: read.quotes[0].id,
      date: '2027-01-07',
    });
    expect(ordered.status).toBeLessThan(300);
    const no = await made(c.s, url, ask());
    await c.ok(c.s, `${url}/${no}/submit`);
    await c.ok(c.userA, `${url}/${no}/reject`, { reason: 'no need' });
    const dropped = await made(c.userA, url, ask());
    await send(c.userA, 'put', `${url}/${dropped}`, ask()).expect(200);
    await c.ok(c.userA, `${url}/${dropped}/cancel`);
  });

  it('pays from the own branch, and reads nothing of another', async () => {
    const c = await supply();
    const url = '/v1/purchases/payments';
    const billed = async (warehouseId: string) => {
      const id = await made(c.s, '/v1/purchases/invoices', c.bill(warehouseId));
      await send(c.s, 'post', `/v1/purchases/invoices/${id}/post`).expect(200);
      return id;
    };
    const invA = await billed(c.wh);
    const invB = await billed(c.whB);
    const pay = (branchId: string, invoiceId?: string, more: object = {}) => ({
      requestId: randomUUID(),
      supplierId: c.supplier,
      branchId,
      accountId: c.acc['1101'],
      date: '2027-01-12',
      amount: '10',
      allocations: invoiceId ? [{ invoiceId, amount: '10' }] : [],
      ...more,
    });
    const theirs = pay(c.branchB, invB);
    const b = await made(c.s, url, theirs);
    expect(await listed(c.userA, url)).toEqual([]);
    const open = (await get(c.userA, `${url}/open-invoices?supplierId=${c.supplier}`).expect(200))
      .body as { id: string }[];
    expect(open.map((i) => i.id)).toEqual([invA]);
    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${url}/${id}`),
        () =>
          send(c.userA, 'post', `${url}/${id}/allocations`, {
            allocations: [{ invoiceId: invA, amount: '1' }],
          }),
        () => send(c.userA, 'post', `${url}/${id}/reverse`, { date: '2027-01-13', reason: 'x' }),
      ],
      b,
      'PAYMENT_NOT_FOUND',
    );

    const options = (await get(c.userA, `${url}/options`).expect(200)).body as {
      branches: { id: string }[];
      accounts: { id: string }[];
    };
    expect(options.branches.map((x) => x.id)).toEqual([c.branchA]);
    expect(options.accounts.map((x) => x.id)).toContain(c.acc['1101']);
    const mine = (body: object) => send(c.userA, 'post', url, body);
    expect((await mine(pay(c.branchB))).status).toBeGreaterThanOrEqual(400);
    expect((await mine(pay(c.branchA, invB))).status).toBeGreaterThanOrEqual(400);
    await refusedWith(
      mine(pay(c.branchA, undefined, { accountId: c.expense })),
      400,
      'ACCOUNT_INVALID',
    );
    await refusedWith(
      mine(pay(c.branchA, undefined, { requestId: theirs.requestId })),
      409,
      'REQUEST_ID_REUSED',
    );

    const a = await made(c.userA, url, pay(c.branchA));
    await send(c.userA, 'post', `${url}/${a}/allocations`, {
      allocations: [{ invoiceId: invA, amount: '10' }],
    }).expect(200);
    expect(await listed(c.userA, url)).toEqual([a]);
    expect((await get(c.userA, `${url}/${a}`).expect(200)).body.account.code).toBe('1101');
    await send(c.userA, 'post', `${url}/${a}/reverse`, {
      date: '2027-01-13',
      reason: 'x',
    }).expect(200);

    // A payment of the own branch that settled another's invoice: seen, not named, not undone.
    const mixed = await made(c.s, url, pay(c.branchA, invB));
    const seen = (await get(c.userA, `${url}/${mixed}`).expect(200)).body;
    expect(seen.allocations.map((x: { invoiceId: string | null }) => x.invoiceId)).toEqual([null]);
    await refusedWith(
      send(c.userA, 'post', `${url}/${mixed}/reverse`, { date: '2027-01-13', reason: 'x' }),
      403,
      'PAYMENT_HAS_OTHER_BRANCH',
    );
  });

  it('shows held payments of the own branch only', async () => {
    const c = await supply();
    const url = '/v1/purchases/payments';
    const approverRole = await makeRole(c.s, 'payer_approver', ['purchases.payments.view']);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'payments.payment',
      name: 'payments',
      levels: [{ approverType: 'role', approverId: approverRole }],
    }).expect(201);
    const hold = async (branchId: string) =>
      (
        await send(c.s, 'post', url, {
          requestId: randomUUID(),
          supplierId: c.supplier,
          branchId,
          accountId: c.acc['1101'],
          date: '2027-01-12',
          amount: '10',
          allocations: [],
        }).expect(201)
      ).body.id as string;
    const a = await hold(c.branchA);
    const b = await hold(c.branchB);
    expect(await listed(c.userA, `${url}/pending`)).toEqual([a]);
    await get(c.userA, `${url}/pending/${a}`).expect(200);
    await SAME_AS_MISSING(
      (id) => [() => get(c.userA, `${url}/pending/${id}`)],
      b,
      'PAYMENT_NOT_FOUND',
    );
  });

  it("does not name another branch's invoice on a held payment", async () => {
    const c = await supply();
    const url = '/v1/purchases/payments';
    const approverRole = await makeRole(c.s, 'mix_approver', ['purchases.payments.view']);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'payments.payment',
      name: 'payments',
      levels: [{ approverType: 'role', approverId: approverRole }],
    }).expect(201);
    const invB = await made(c.s, '/v1/purchases/invoices', c.bill(c.whB));
    await c.ok(c.s, `/v1/purchases/invoices/${invB}/post`);
    const held = (
      await send(c.s, 'post', url, {
        requestId: randomUUID(),
        supplierId: c.supplier,
        branchId: c.branchA,
        accountId: c.acc['1101'],
        date: '2027-01-12',
        amount: '10',
        allocations: [{ invoiceId: invB, amount: '10' }],
      }).expect(201)
    ).body.id as string;
    const seen = async (s: Sess) =>
      (await get(s, `${url}/pending/${held}`).expect(200)).body.allocations;
    expect(await seen(c.userA)).toEqual([{ number: null, amount: '10', fxAmount: null }]);
    // Whoever asked for it is part of the approval.
    expect((await seen(c.s))[0].number).toEqual(expect.any(String));
  });

  it("does not name an order that moved out of the reader's branch on its request", async () => {
    const c = await supply();
    const url = '/v1/purchases/requests';
    const id = await made(c.s, url, {
      warehouseId: c.wh,
      date: '2027-01-05',
      lines: [{ itemId: c.itemA, qty: '4' }],
    });
    await c.ok(c.s, `${url}/${id}/submit`);
    await c.ok(c.userA, `${url}/${id}/approve`);
    const line = (await get(c.s, `${url}/${id}`).expect(200)).body.lines[0].id as string;
    await send(c.s, 'put', `${url}/${id}/quotes`, {
      supplierId: c.supplier,
      date: '2027-01-06',
      prices: [{ requestLineId: line, unitPrice: '10', taxCodeId: c.tax }],
    }).expect(200);
    const quoteId = (await get(c.s, `${url}/${id}`).expect(200)).body.quotes[0].id;
    const ordered = await send(c.userA, 'post', `${url}/${id}/order`, {
      quoteId,
      date: '2027-01-07',
    });
    expect(ordered.status).toBeLessThan(300);
    const order = async (s: Sess) => (await get(s, `${url}/${id}`).expect(200)).body.order;
    const { id: orderId } = await order(c.userA);
    await send(c.s, 'put', `/v1/purchases/orders/${orderId}`, c.order(c.whB)).expect(200);
    expect(await order(c.userA)).toBeNull();
    expect((await order(c.s)).id).toBe(orderId);
  });

  it('reads suppliers and tax codes without contacts, and changes neither', async () => {
    const c = await supply();
    const buyer = await joinBranches(c.s, `buyer${seq}@branch.test`, [
      {
        roleId: await makeRole(c.s, 'buyer', ['purchases.orders.view']),
        branchId: c.branchA,
      },
    ]);
    const whole = await makeRole(c.s, 'reader', ['purchases.suppliers.view']);
    const reader = await joinBranches(c.s, `reader${seq}@branch.test`, [
      { roleId: whole, branchId: c.branchA },
    ]);
    const [row] = (await get(reader, '/v1/purchases/suppliers').expect(200)).body;
    expect(row).toMatchObject({ id: c.supplier, email: null, address: null });
    await get(buyer, '/v1/purchases/tax-codes').expect(200);
    await refusedWith(
      send(c.userA, 'post', '/v1/purchases/suppliers', {}),
      403,
      'PERMISSION_DENIED',
    );
    await refusedWith(
      get(c.userA, `/v1/purchases/suppliers/${c.supplier}/rating`),
      403,
      'PERMISSION_DENIED',
    );
  });
});

describe('branch-scoped roles on the POS back office', () => {
  it('shows the sales of the own tills only', async () => {
    const c = await twoBranches();
    const walkIn = await made(c.s, '/v1/sales/customers', {
      code: 'CASH',
      nameAr: 'نقدي',
      nameEn: 'Walk-in',
    });
    /** A till with one sale synced, and one document the server refused. */
    const sold = async (code: string, warehouseId: string) => {
      const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const device = await made(c.s, '/v1/pos/devices', {
        code,
        name: code,
        warehouseId,
        cashAccountId: c.acc['1101'],
        customerId: walkIn,
        publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      });
      await send(c.s, 'post', `/v1/pos/devices/${device}/blocks`, { size: 10 }).expect(201);
      const shiftId = await made(c.s, `/v1/pos/devices/${device}/shifts`, { cash: '0' });
      const payload = JSON.stringify({
        deviceId: device,
        shiftId,
        clientTxnId: randomUUID(),
        seq: 1,
        prevHash: '',
        soldAt: '2027-01-10T09:00:00.000Z',
        total: '23.00',
        lines: [{ itemId: c.itemA, qty: '1', unitPrice: '20', taxCodeId: c.tax }],
      });
      const signature = sign('sha256', Buffer.from(payload), {
        key: keys.privateKey,
        dsaEncoding: 'ieee-p1363',
      }).toString('base64');
      await send(c.s, 'post', `/v1/pos/devices/${device}/sync`, {
        sales: [
          { payload, signature },
          { payload, signature: 'x' },
        ],
      }).expect(200);
    };
    await sold('B1', c.whB);
    const rows = async (s: Sess, path: string) =>
      (await get(s, `/v1/pos/${path}`).expect(200)).body as { id: string }[];
    const [theirs] = await rows(c.s, 'sales');
    expect(await rows(c.s, 'refused-sales')).toHaveLength(1);
    expect(await rows(c.userA, 'sales')).toEqual([]);
    expect(await rows(c.userA, 'refused-sales')).toEqual([]);
    await SAME_AS_MISSING(
      (id) => [() => send(c.userA, 'post', `/v1/pos/sales/${id}/retry`)],
      theirs!.id,
      'SALE_NOT_FOUND',
    );

    await sold('A1', c.wh);
    const own = await rows(c.userA, 'sales');
    expect(own).toHaveLength(1);
    expect(own[0]!.id).not.toBe(theirs!.id);
    expect(await rows(c.userA, 'refused-sales')).toHaveLength(1);
    await send(c.userA, 'post', `/v1/pos/sales/${own[0]!.id}/retry`).expect(200);
  });

  it('gives a device the main cash account or a cash box of its own only', async () => {
    const c = await twoBranches();
    const box = (code: string) =>
      made(c.s, '/v1/accounting/accounts', {
        code,
        nameAr: code,
        nameEn: code,
        type: 'asset',
        parentId: c.acc['11'],
      });
    const [free, byMethod, byReceipt, byPayment] = [
      await box('110160'),
      await box('110161'),
      await box('110162'),
      await box('110163'),
    ];
    const bankSub = await box('110260');
    const walkIn = await made(c.s, '/v1/sales/customers', {
      code: 'CASH',
      nameAr: 'نقدي',
      nameEn: 'Walk-in',
    });
    await made(c.s, '/v1/pos/payment-methods', { name: 'Card', accountId: byMethod });
    await made(c.s, '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: c.customer,
      branchId: c.branchB,
      accountId: byReceipt,
      date: '2027-01-15',
      amount: '5',
      allocations: [],
    });
    const supplier = await made(c.s, '/v1/purchases/suppliers', {
      code: 'S9',
      nameAr: 'مورد',
      nameEn: 'Vendor',
    });
    const pay = (accountId: string) => ({
      requestId: randomUUID(),
      supplierId: supplier,
      branchId: c.branchB,
      accountId,
      date: '2027-01-15',
      amount: '5',
      allocations: [],
    });
    await made(c.s, '/v1/purchases/payments', pay(byPayment));

    const device = (cashAccountId: string) => ({
      code: 'A1',
      name: 'A1',
      warehouseId: c.wh,
      cashAccountId,
      customerId: walkIn,
      publicKey: PUBLIC_KEY,
    });
    const offered = (
      (await get(c.userA, '/v1/pos/devices/options').expect(200)).body as {
        accounts: { id: string }[];
      }
    ).accounts.map((a) => a.id);
    expect(offered.sort()).toEqual([c.acc['1101'], free].sort());
    for (const id of [c.acc['1102']!, bankSub, byMethod, byReceipt, byPayment]) {
      await refusedWith(
        send(c.userA, 'post', '/v1/pos/devices', device(id)),
        400,
        'ACCOUNT_INVALID',
      );
    }
    // The bank stays usable by the other branch.
    const all = await makeRole(c.s, 'branch_b', EVERYTHING);
    const userB = await joinBranches(c.s, `b${seq}@branch.test`, [
      { roleId: all, branchId: c.branchB },
    ]);
    await made(userB, '/v1/purchases/payments', pay(c.acc['1102']!));
    await made(c.userA, '/v1/pos/devices', device(free));
  });

  it('manages the devices and drawers of the own branch only', async () => {
    const c = await twoBranches();
    const walkIn = await made(c.s, '/v1/sales/customers', {
      code: 'CASH',
      nameAr: 'نقدي',
      nameEn: 'Walk-in',
    });
    const device = (code: string, warehouseId: string, cashAccountId = c.acc['1101']) => ({
      code,
      name: code,
      warehouseId,
      cashAccountId,
      customerId: walkIn,
      publicKey: PUBLIC_KEY,
    });
    const till = async (code: string, warehouseId: string) => {
      const id = await made(c.s, '/v1/pos/devices', device(code, warehouseId));
      const shift = await made(c.s, `/v1/pos/devices/${id}/shifts`, { cash: '100' });
      return { id, shift };
    };
    const b = await till('B1', c.whB);
    const sync = { sales: [{ payload: '{}', signature: 'x' }] };
    const move = (accountId: string) => ({
      requestId: randomUUID(),
      kind: 'in',
      amount: '1',
      accountId,
      note: 'float',
    });
    expect(await listed(c.userA, '/v1/pos/devices')).toEqual([]);
    await SAME_AS_MISSING(
      (id) => [
        () => send(c.userA, 'post', `/v1/pos/devices/${id}/revoke`),
        () => send(c.userA, 'post', `/v1/pos/devices/${id}/unsent`, sync),
      ],
      b.id,
      'DEVICE_NOT_FOUND',
    );
    await SAME_AS_MISSING(
      (id) => [
        () => send(c.userA, 'post', `/v1/pos/shifts/${id}/cash-moves`, move(c.expense)),
        () => send(c.userA, 'post', `/v1/pos/shifts/${id}/post-difference`),
      ],
      b.shift,
      'SHIFT_NOT_FOUND',
    );
    expect((await get(c.userA, '/v1/pos/shifts/open').expect(200)).body.shifts).toEqual([]);
    for (const path of ['shifts', 'sales', 'refused-sales']) {
      expect((await get(c.userA, `/v1/pos/${path}`).expect(200)).body).toEqual([]);
    }
    await SAME_AS_MISSING(
      (id) => [() => send(c.userA, 'post', `/v1/pos/sales/${id}/retry`)],
      randomUUID(),
      'SALE_NOT_FOUND',
    );

    const options = (await get(c.userA, '/v1/pos/devices/options').expect(200)).body;
    expect(options.accounts.map((x: { id: string }) => x.id)).toContain(c.acc['1101']);
    await refusedWith(
      send(c.userA, 'post', '/v1/pos/devices', device('X1', c.whB)),
      400,
      'WAREHOUSE_NOT_FOUND',
    );
    await refusedWith(
      send(c.userA, 'post', '/v1/pos/devices', device('X1', c.wh, c.revenue)),
      400,
      'ACCOUNT_INVALID',
    );
    const a = await made(c.userA, '/v1/pos/devices', device('A1', c.wh));
    expect(await listed(c.userA, '/v1/pos/devices')).toEqual([a]);
    const shift = await made(c.s, `/v1/pos/devices/${a}/shifts`, { cash: '100' });
    const opened = (await get(c.userA, '/v1/pos/shifts/open').expect(200)).body.shifts;
    expect(opened.map((x: { id: string }) => x.id)).toEqual([shift]);
    // A cash move is dated today by the company's clock: stretch the first period back to it.
    await sql(
      c.o.companyId,
      `UPDATE fiscal_periods SET start_date = LEAST(start_date, current_date - 1)
        WHERE start_date = '2027-01-01'`,
    );
    const moved = await send(
      c.userA,
      'post',
      `/v1/pos/shifts/${shift}/cash-moves`,
      move(c.expense),
    );
    expect([moved.status, moved.body.code]).toEqual([201, undefined]);
    await refusedWith(
      send(c.userA, 'post', `/v1/pos/shifts/${shift}/cash-moves`, move(c.revenue)),
      400,
      'ACCOUNT_INVALID',
    );
    await send(c.s, 'put', '/v1/pos/settings', { cashDifferenceAccountId: c.expense }).expect(200);
    await send(c.s, 'post', `/v1/pos/shifts/${shift}/close`, { cash: '105' }).expect(200);
    expect(await listed(c.userA, '/v1/pos/shifts')).toEqual([shift]);
    await send(c.userA, 'post', `/v1/pos/shifts/${shift}/post-difference`).expect(200);
    await send(c.userA, 'post', `/v1/pos/devices/${a}/unsent`, sync).expect(200);
    await send(c.userA, 'post', `/v1/pos/devices/${a}/revoke`).expect(200);

    await get(c.userA, '/v1/pos/payment-methods').expect(200);
    await get(c.userA, '/v1/pos/settings').expect(200);
    // The till itself stays company-wide: its offline sync is unchanged.
    for (const res of [
      get(c.userA, '/v1/pos/catalog'),
      get(c.userA, `/v1/pos/devices/${a}/state`),
      send(c.userA, 'post', `/v1/pos/devices/${a}/sync`, sync),
    ]) {
      await refusedWith(res, 403, 'PERMISSION_DENIED');
    }
  });
});

describe('branch-scoped roles on the restaurant back office', () => {
  it('works on the floor, kitchen and orders of the own branch only', async () => {
    const c = await twoBranches();
    const R = '/v1/restaurant';
    const meal = await made(c.s, '/v1/inventory/items', {
      sku: 'MEAL',
      nameAr: 'وجبة',
      nameEn: 'Meal',
      baseUnit: 'pcs',
      isStocked: false,
      salePrice: '20',
      saleTaxCodeId: c.tax,
    });
    const station = await made(c.s, `${R}/stations`, { name: 'المطبخ' });
    const section = await made(c.s, `${R}/sections`, { name: 'الرئيسية' });
    await made(c.s, `${R}/menu-items`, {
      itemId: meal,
      sectionId: section,
      stationId: station,
    });
    const areaB = await made(c.s, `${R}/areas`, { branchId: c.branchB, name: 'ب' });
    const tableB = await made(c.s, `${R}/tables`, { areaId: areaB, name: '1', seats: 2 });
    const orderOf = (branchId: string, id = randomUUID()) => ({ id, branchId, kind: 'takeaway' });
    const lines = () => ({ lines: [{ id: randomUUID(), itemId: meal, qty: 1 }] });
    const orderB = orderOf(c.branchB);
    await send(c.s, 'post', `${R}/orders`, orderB).expect(201);
    const lineB = lines().lines[0]!;
    await send(c.s, 'post', `${R}/orders/${orderB.id}/lines`, { lines: [lineB] }).expect(201);
    await send(c.s, 'post', `${R}/orders/${orderB.id}/send`).expect(200);

    const branches = (await get(c.userA, `${R}/branches`).expect(200)).body as { id: string }[];
    expect(branches.map((x) => x.id)).toEqual([c.branchA]);
    for (const path of ['floor', 'orders', 'kitchen', 'menu']) {
      await refusedWith(
        get(c.userA, `${R}/${path}?branchId=${c.branchB}`),
        404,
        'BRANCH_NOT_FOUND',
      );
      await get(c.userA, `${R}/${path}?branchId=${c.branchA}`).expect(200);
    }
    for (const path of ['stations', 'sections', 'items/candidates', 'option-groups']) {
      await get(c.userA, `${R}/${path}`).expect(200);
    }
    for (const path of ['stations', 'sections', 'option-groups', 'menu-items']) {
      await refusedWith(send(c.userA, 'post', `${R}/${path}`, {}), 403, 'PERMISSION_DENIED');
    }

    await refusedWith(
      send(c.userA, 'post', `${R}/areas`, { branchId: c.branchB, name: 'x' }),
      404,
      'BRANCH_NOT_FOUND',
    );
    await SAME_AS_MISSING(
      (id) => [
        () => send(c.userA, 'patch', `${R}/areas/${id}`, { name: 'x' }),
        () => send(c.userA, 'delete', `${R}/areas/${id}`),
        () => send(c.userA, 'put', `${R}/areas/order`, { ids: [id] }),
        () => send(c.userA, 'post', `${R}/tables`, { areaId: id, name: '9', seats: 2 }),
      ],
      areaB,
      'AREA_NOT_FOUND',
    );
    await SAME_AS_MISSING(
      (id) => [
        () => send(c.userA, 'patch', `${R}/tables/${id}`, { name: 'x' }),
        () => send(c.userA, 'delete', `${R}/tables/${id}`),
      ],
      tableB,
      'TABLE_NOT_FOUND',
    );
    const area = await made(c.userA, `${R}/areas`, { branchId: c.branchA, name: 'أ' });
    await send(c.userA, 'patch', `${R}/areas/${area}`, { name: 'الصالة' }).expect(200);
    await send(c.userA, 'put', `${R}/areas/order`, { ids: [area] }).expect(200);
    const table = await made(c.userA, `${R}/tables`, { areaId: area, name: '1', seats: 2 });
    await send(c.userA, 'patch', `${R}/tables/${table}`, { seats: 4 }).expect(200);
    await refusedWith(
      send(c.userA, 'patch', `${R}/tables/${table}`, { areaId: areaB }),
      404,
      'AREA_NOT_FOUND',
    );
    await send(c.userA, 'delete', `${R}/tables/${table}`).expect(204);
    await send(c.userA, 'delete', `${R}/areas/${area}`).expect(204);

    await SAME_AS_MISSING(
      (id) => [
        () => get(c.userA, `${R}/orders/${id}`),
        () => send(c.userA, 'patch', `${R}/orders/${id}`, { notes: 'x' }),
        () => send(c.userA, 'post', `${R}/orders/${id}/lines`, lines()),
        () => send(c.userA, 'patch', `${R}/orders/${id}/lines/${lineB.id}`, { qty: 2 }),
        () => send(c.userA, 'delete', `${R}/orders/${id}/lines/${lineB.id}`),
        () => send(c.userA, 'post', `${R}/orders/${id}/send`),
        () => send(c.userA, 'post', `${R}/orders/${id}/lines/served`, { lineIds: [lineB.id] }),
        () =>
          send(c.userA, 'post', `${R}/orders/${id}/lines/${lineB.id}/void`, {
            qty: 1,
            reason: 'mistake',
          }),
        () => send(c.userA, 'post', `${R}/orders/${id}/cancel`, { reason: 'mistake' }),
      ],
      orderB.id,
      'ORDER_NOT_FOUND',
    );
    await refusedWith(
      send(c.userA, 'post', `${R}/orders`, orderOf(c.branchB)),
      404,
      'BRANCH_NOT_FOUND',
    );
    await refusedWith(
      send(c.userA, 'post', `${R}/orders`, orderOf(c.branchA, orderB.id)),
      409,
      'ORDER_ID_REUSED',
    );
    const marked = await send(c.userA, 'post', `${R}/kitchen/lines`, {
      lineIds: [lineB.id],
      status: 'ready',
    });
    expect(marked.body).toEqual({ updated: [] });

    const order = orderOf(c.branchA);
    await send(c.userA, 'post', `${R}/orders`, order).expect(201);
    const path = `${R}/orders/${order.id}`;
    await send(c.userA, 'patch', path, { notes: 'x' }).expect(200);
    const [one, two, three] = [lines(), lines(), lines()].map((l) => l.lines[0]!);
    await send(c.userA, 'post', `${path}/lines`, { lines: [one, two, three] }).expect(201);
    await send(c.userA, 'patch', `${path}/lines/${one!.id}`, { qty: 2 }).expect(200);
    await send(c.userA, 'delete', `${path}/lines/${three!.id}`).expect(204);
    await send(c.userA, 'post', `${path}/send`).expect(200);
    await send(c.userA, 'post', `${R}/kitchen/lines`, {
      lineIds: [one!.id],
      status: 'ready',
    }).expect(200);
    await send(c.userA, 'post', `${path}/lines/served`, { lineIds: [one!.id] }).expect(200);
    await send(c.userA, 'post', `${path}/lines/${two!.id}/void`, {
      qty: 1,
      reason: 'mistake',
    }).expect(200);
    await send(c.userA, 'post', `${path}/cancel`, { reason: 'mistake' }).expect(200);
    await get(c.userA, path).expect(200);

    await refusedWith(
      send(c.userA, 'put', `${R}/sold-out`, { branchId: c.branchB, itemId: meal, soldOut: true }),
      404,
      'BRANCH_NOT_FOUND',
    );
    await send(c.userA, 'put', `${R}/sold-out`, {
      branchId: c.branchA,
      itemId: meal,
      soldOut: true,
    }).expect(200);
  });
});

describe('everything that did not opt in', () => {
  it('stays closed to a member who holds every permission on one branch', async () => {
    const c = await twoBranches();
    const id = randomUUID();
    const closed: ['get' | 'post' | 'put' | 'patch' | 'delete', string][] = [
      ['post', '/v1/sales/tax-codes'],
      ['get', '/v1/inventory/valuation'],
      ['post', '/v1/inventory/warehouses'],
      ['patch', `/v1/inventory/warehouses/${id}`],
      ['post', '/v1/inventory/items'],
      ['post', '/v1/purchases/suppliers'],
      ['get', '/v1/purchases/settings'],
      ['post', '/v1/pos/payment-methods'],
      ['get', '/v1/pos/catalog'],
      ['post', `/v1/pos/devices/${id}/sync`],
      ['post', '/v1/restaurant/stations'],
      ['post', '/v1/restaurant/menu-items'],
      ['get', '/v1/hr/employees'],
      ['get', '/v1/manufacturing/orders'],
      ['get', '/v1/accounting/journal'],
      ['get', '/v1/accounting/reports/trial-balance'],
      ['get', '/v1/accounting/reports/statement'],
      ['get', '/v1/accounting/reports/parties'],
      ['get', '/v1/accounting/accounts'],
      ['get', '/v1/branches'],
      ['get', '/v1/company/export'],
      ['get', '/v1/e-invoicing/documents'],
      ['get', `/v1/projects/${id}`],
      ['get', '/v1/members'],
      ['get', '/v1/roles'],
      ['post', '/v1/branches'],
    ];
    for (const [method, path] of closed) {
      const res = await (method === 'get' ? get(c.userA, path) : send(c.userA, method, path, {}));
      expect(`${method} ${path} ${res.status} ${res.body.code}`).toBe(
        `${method} ${path} 403 PERMISSION_DENIED`,
      );
    }
  });

  // Opening a route to branch users is a decision: it is listed here, and it needs tests above.
  it('opts in exactly these handlers', () => {
    const marked: string[] = [];
    for (const module of app.get(ModulesContainer).values()) {
      for (const { metatype } of module.controllers.values()) {
        const proto = (metatype as { prototype: Record<string, unknown> }).prototype;
        // A marker on a class does nothing, so one there is a mistake.
        expect(Reflect.getMetadata(BRANCH_ROUTE, metatype as object)).toBeUndefined();
        for (const name of Object.getOwnPropertyNames(proto)) {
          const handler = Object.getOwnPropertyDescriptor(proto, name)!.value as unknown;
          if (typeof handler !== 'function') continue;
          const kind = Reflect.getMetadata(BRANCH_ROUTE, handler) as string | undefined;
          if (!kind) continue;
          if (kind === 'shared') {
            expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
          }
          marked.push(`${kind} ${(metatype as { name: string }).name}.${name}`);
        }
      }
    }
    expect(marked.sort()).toEqual(
      [
        'scoped CreditNotesController.create',
        ...['collect', 'create', 'due', 'get', 'list'].map(
          (n) => `scoped InstallmentSalesController.${n}`,
        ),
        'scoped CreditNotesController.list',
        'scoped CreditNotesController.one',
        'scoped CreditNotesController.post',
        'scoped CreditNotesController.remove',
        'scoped CreditNotesController.replace',
        'scoped InventoryController.warehouses',
        'scoped ItemStylesController.stock',
        'scoped StorageLocationsController.list',
        'scoped StorageLocationsController.save',
        'shared ItemStylesController.one',
        'scoped OperationsController.board',
        ...['quotes', 'orders'].flatMap(() =>
          ['cancel', 'confirm', 'convert', 'create', 'list', 'one', 'replace'].map(
            (n) => `scoped OrdersController.${n}`,
          ),
        ),
        'scoped ReceiptsController.cheques',
        'scoped ReceiptsController.chequeOptions',
        'scoped ReceiptsController.clear',
        'scoped ReceiptsController.credit',
        'scoped ReceiptsController.refunds',
        'scoped ReceiptsController.refund',
        'scoped ReceiptsController.undoRefund',
        'scoped PaymentsController.cheques',
        'scoped PaymentsController.chequeOptions',
        'scoped PaymentsController.clear',
        'scoped PaymentsController.credit',
        'scoped PaymentsController.refunds',
        'scoped PaymentsController.refund',
        'scoped PaymentsController.undoRefund',
        'scoped PosController.approve',
        'scoped PosController.closeRevoked',
        'shared InventoryController.barcodes',
        'shared InventoryController.categories',
        'shared SalesMasterController.salespeople',
        'scoped ReceiptsController.advance',
        'scoped ReceiptsController.allocate',
        'scoped ReceiptsController.create',
        'scoped ReceiptsController.list',
        'scoped ReceiptsController.one',
        'scoped ReceiptsController.open',
        'scoped ReceiptsController.options',
        'scoped ReceiptsController.reverse',
        'scoped Recurring:sales-invoices.create',
        'scoped Recurring:sales-invoices.generate',
        'scoped Recurring:sales-invoices.list',
        'scoped Recurring:sales-invoices.one',
        'scoped Recurring:sales-invoices.pause',
        'scoped Recurring:sales-invoices.remove',
        'scoped Recurring:sales-invoices.replace',
        'scoped Recurring:sales-invoices.resume',
        'scoped Recurring:sales-invoices.skip',
        'scoped Recurring:sales-invoices.source',
        'scoped SalesInvoicesController.correct',
        'scoped SalesInvoicesController.create',
        'scoped SalesInvoicesController.journey',
        'scoped SalesInvoicesController.list',
        'scoped SalesInvoicesController.one',
        'scoped SalesInvoicesController.post',
        'scoped SalesInvoicesController.remove',
        'scoped SalesInvoicesController.replace',
        'scoped SalesInvoicesController.summary',
        'shared InventoryController.items',
        'shared OffersController.list',
        'shared PriceListsController.forCustomer',
        'shared PriceListsController.items',
        'shared PriceListsController.lists',
        'shared SalesMasterController.customers',
        'shared SalesMasterController.printHeader',
        'shared SalesMasterController.taxCodes',
        'scoped StockAdjustmentsController.create',
        'scoped StockAdjustmentsController.list',
        'scoped StockAdjustmentsController.one',
        'scoped StockAdjustmentsController.options',
        'scoped StockAdjustmentsController.post',
        'scoped StockAdjustmentsController.remove',
        'scoped StockAdjustmentsController.replace',
        'scoped StockAdjustmentsController.reverse',
        'scoped StockCountsController.cancel',
        'scoped StockCountsController.complete',
        'scoped StockCountsController.list',
        'scoped StockCountsController.one',
        'scoped StockCountsController.record',
        'scoped StockCountsController.start',
        ...['add', 'download', 'list', 'remove'].map((n) => `scoped AttachmentsController.${n}`),
        ...['add', 'download', 'list', 'remove'].map((n) => `scoped AttachmentsController.${n}`),
        // The car's photos at hand-over and at return.
        ...['add', 'download', 'list', 'remove'].map((n) => `scoped AttachmentsController.${n}`),
        ...['add', 'download', 'list', 'remove'].map((n) => `scoped AttachmentsController.${n}`),
        ...['createDraft', 'drafts', 'one', 'post', 'removeDraft', 'replaceDraft'].map(
          (n) => `scoped StockTransfersController.${n}`,
        ),
        'scoped SalesOrderCloseController.close',
        'scoped StockTransfersController.create',
        'scoped StockTransfersController.list',
        'scoped InventoryController.stock',
        'scoped InventoryController.lowStock',
        'scoped InventoryController.slowMoving',
        'scoped InventoryController.lots',
        'scoped PharmacyController.options',
        'scoped PharmacyController.search',
        'scoped PharmacyController.quote',
        'scoped PharmacyController.sell',
        'scoped PharmacyController.claims',
        'shared PharmacyController.insurers',
        'scoped PharmacyController.drugs',
        'scoped PharmacyController.controlled',
        'scoped PharmacyController.movements',
        'scoped PharmacyController.record',
        'scoped PharmacyController.reorder',
        'scoped PatientsController.create',
        'scoped PatientsController.update',
        'scoped PatientsController.remove',
        'scoped PatientsController.profile',
        'scoped PatientsController.setRefill',
        'scoped PatientsController.stopRefill',
        'scoped PatientsController.unlink',
        'shared PatientsController.list',
        'shared PatientsController.due',
        'shared PatientsController.interactions',
        'scoped PharmacyController.alternatives',
        'scoped PharmacyController.expiry',
        'scoped PrescriptionsController.list',
        'scoped PrescriptionsController.items',
        'scoped PrescriptionsController.detail',
        'scoped PrescriptionsController.quote',
        'scoped PrescriptionsController.sell',
        'scoped HotelController.addCharge',
        'scoped HotelController.availability',
        'scoped HotelController.board',
        'scoped HotelController.cancel',
        'scoped HotelController.checkIn',
        'scoped HotelController.checkOut',
        'scoped HotelController.collect',
        'scoped HotelController.create',
        'scoped HotelController.createRoom',
        'scoped HotelController.get',
        'scoped HotelController.guests',
        'scoped HotelController.list',
        'scoped HotelController.noShow',
        'scoped FleetController.addCharge',
        'scoped FleetController.availability',
        'scoped FleetController.book',
        'scoped FleetController.cancelRental',
        'scoped FleetController.change',
        'scoped FleetController.collect',
        'scoped FleetController.handOver',
        'scoped FleetController.pay',
        'scoped FleetController.quote',
        'scoped FleetController.refund',
        'scoped FleetController.rental',
        'scoped FleetController.rentalList',
        'scoped FleetController.returnCar',
        'scoped FleetController.voidCharge',
        'scoped FleetController.create',
        'scoped FleetController.createDriver',
        'scoped FleetController.createVehicle',
        'scoped FleetController.drivers',
        'scoped FleetController.expenseList',
        'scoped FleetController.fine',
        'scoped FleetController.upkeepOf',
        'scoped FleetController.stopPlan',
        'scoped FleetController.planDone',
        'scoped FleetController.cancelBlock',
        'scoped FleetController.addPlan',
        'scoped FleetController.addBlock',
        'scoped FleetController.invoice',
        'scoped FleetController.billMonth',
        'scoped FleetController.contractList',
        'scoped FleetController.createContract',
        'scoped FleetController.updateContract',
        'scoped FleetController.one',
        'scoped FleetController.proof',
        'scoped FleetController.list',
        'scoped FleetController.move',
        'scoped FleetController.options',
        'scoped FleetController.report',
        'scoped FleetController.update',
        'scoped FleetController.updateDriver',
        'scoped FleetController.updateVehicle',
        'scoped FleetController.vehicles',
        'scoped SchoolController.addPeriod',
        'scoped SchoolController.assessment',
        'scoped SchoolController.attendance',
        'scoped SchoolController.certificate',
        'scoped SchoolController.collect',
        'scoped SchoolController.createPortal',
        'scoped SchoolController.createGroup',
        'scoped SchoolController.due',
        'scoped SchoolController.enroll',
        'scoped SchoolController.enrollment',
        'scoped SchoolController.grades',
        'scoped SchoolController.group',
        'scoped SchoolController.groups',
        'scoped SchoolController.guardian',
        'scoped SchoolController.invoice',
        'scoped SchoolController.mark',
        'scoped SchoolController.messages',
        'scoped SchoolController.options',
        'scoped SchoolController.portal',
        'scoped SchoolController.readMessage',
        'scoped SchoolController.removePortal',
        'scoped SchoolController.sendMessage',
        'scoped SchoolController.promote',
        'scoped SchoolController.removePeriod',
        'scoped SchoolController.report',
        'scoped SchoolController.scores',
        'scoped SchoolController.sibling',
        'scoped SchoolController.student',
        'scoped SchoolController.timetable',
        'scoped SchoolController.updateGroup',
        'scoped SchoolController.withdraw',
        'shared SchoolController.settings',
        'shared SchoolController.students',
        'shared SchoolController.subjects',
        'shared SchoolController.teachers',
        'scoped HotelController.options',
        'scoped HotelController.pay',
        'scoped HotelController.refund',
        'scoped HotelController.report',
        'scoped HotelController.checkOutGroup',
        'scoped HotelController.createGroup',
        'scoped HotelController.group',
        'scoped HotelController.groupList',
        'scoped HotelController.leaveGroup',
        'scoped HotelController.billRent',
        'scoped HotelController.assign',
        'scoped HotelController.confirmRequest',
        'scoped HotelController.declineRequest',
        'scoped HotelController.items',
        'scoped HotelController.statement',
        'scoped HotelController.roomState',
        'scoped HotelController.update',
        'scoped HotelController.updateRoom',
        'scoped HotelController.voidCharge',
        'shared FleetController.terms',
        'shared HotelController.bookingRequests',
        'shared HotelController.bookingSettings',
        'shared HotelController.cleaners',
        'shared HotelController.seasons',
        'shared HotelController.settings',
        'shared HotelController.types',
        'scoped RealEstateController.options',
        'shared RealEstateController.owners',
        'shared RealEstateController.requestAccounts',
        'shared RealEstateController.terms',
        'scoped RealEstateController.list',
        'scoped RealEstateController.create',
        'scoped RealEstateController.update',
        'scoped RealEstateController.createUnit',
        'scoped RealEstateController.createUnits',
        'scoped RealEstateController.updateUnit',
        'scoped RealEstateController.leaseList',
        'scoped RealEstateController.lease',
        'scoped RealEstateController.createBill',
        'scoped RealEstateController.createLease',
        'scoped RealEstateController.createPortalLink',
        'scoped RealEstateController.createRequest',
        'scoped RealEstateController.end',
        'scoped RealEstateController.endPreview',
        'scoped RealEstateController.deposit',
        'scoped RealEstateController.due',
        'scoped RealEstateController.editLease',
        'scoped RealEstateController.income',
        'scoped RealEstateController.invoice',
        'scoped RealEstateController.billList',
        'scoped RealEstateController.cancel',
        'scoped RealEstateController.cancelBill',
        'scoped RealEstateController.cancelRequest',
        'scoped RealEstateController.closeRequest',
        'scoped RealEstateController.collect',
        'scoped RealEstateController.requestList',
        'scoped RealEstateController.reverse',
        'scoped RealEstateController.statement',
        'scoped RealEstateController.payout',
        'scoped RealEstateController.portalStatus',
        'scoped RealEstateController.previewBill',
        'scoped RealEstateController.renew',
        'scoped RealEstateController.reprice',
        'scoped RealEstateController.expense',
        'scoped RealEstateController.fee',
        'scoped RealEstateController.reverseMove',
        'scoped RealEstateController.saleList',
        'scoped RealEstateController.revokePortalLink',
        'scoped RealEstateController.sale',
        'scoped RealEstateController.createSale',
        'scoped InventoryController.moves',
        'scoped PurchaseOrdersController.billable',
        'scoped PurchaseOrdersController.cancel',
        'scoped PurchaseOrdersController.close',
        'scoped PurchaseOrdersController.confirm',
        'scoped PurchaseOrdersController.create',
        'scoped PurchaseOrdersController.list',
        'scoped PurchaseOrdersController.one',
        'scoped PurchaseOrdersController.replace',
        'scoped GiftCardController.accounts',
        'scoped GiftCardController.detail',
        'scoped GiftCardController.list',
        'scoped GiftCardController.load',
        'scoped GiftCardController.refund',
        'scoped GoodsReceiptsController.create',
        'scoped GoodsReceiptsController.list',
        'scoped GoodsReceiptsController.one',
        'scoped GoodsReceiptsController.post',
        'scoped GoodsReceiptsController.remove',
        'scoped GoodsReceiptsController.replace',
        'scoped GoodsReceiptsController.reverse',
        'scoped PurchaseInvoicesController.create',
        'scoped PurchaseInvoicesController.list',
        'scoped PurchaseInvoicesController.one',
        'scoped PurchaseInvoicesController.post',
        'scoped PurchaseInvoicesController.remove',
        'scoped PurchaseInvoicesController.replace',
        'scoped PurchaseReturnsController.create',
        'scoped PurchaseReturnsController.list',
        'scoped PurchaseReturnsController.one',
        'scoped PurchaseReturnsController.post',
        'scoped PurchaseReturnsController.remove',
        'scoped PurchaseReturnsController.replace',
        'scoped PurchaseRequestsController.approve',
        'scoped PurchaseRequestsController.cancel',
        'scoped PurchaseRequestsController.create',
        'scoped PurchaseRequestsController.list',
        'scoped PurchaseRequestsController.one',
        'scoped PurchaseRequestsController.order',
        'scoped PurchaseRequestsController.quote',
        'scoped PurchaseRequestsController.reject',
        'scoped PurchaseRequestsController.replace',
        'scoped PurchaseRequestsController.submit',
        'scoped PaymentsController.allocate',
        'scoped PaymentsController.create',
        'scoped PaymentsController.list',
        'scoped PaymentsController.one',
        'scoped PaymentsController.open',
        'scoped PaymentsController.options',
        'scoped PaymentsController.pending',
        'scoped PaymentsController.reverse',
        'scoped PosController.devices',
        'scoped PosController.moveCash',
        'scoped PosController.openShifts',
        'scoped PosController.options',
        'scoped PosController.postDifference',
        'scoped PosController.refused',
        'scoped PosController.register',
        'scoped PosController.retry',
        'scoped PosController.revoke',
        'scoped PosController.sales',
        'scoped PosController.shifts',
        'scoped PosController.unsent',
        'scoped SetupController.addArea',
        'scoped SetupController.addTable',
        'scoped SetupController.branches',
        'scoped SetupController.orderAreas',
        'scoped SetupController.removeArea',
        'scoped SetupController.removeTable',
        'scoped SetupController.renameArea',
        'scoped SetupController.updateTable',
        'scoped MenuController.menu',
        'scoped MenuController.soldOut',
        'scoped KitchenController.mark',
        'scoped KitchenController.tickets',
        'scoped OrdersController.addLines',
        'scoped OrdersController.cancel',
        'scoped OrdersController.create',
        'scoped OrdersController.detail',
        'scoped OrdersController.floor',
        'scoped OrdersController.list',
        'scoped OrdersController.merge',
        'scoped QrController.accept',
        'scoped QrController.link',
        'scoped QrController.pending',
        'scoped QrController.reject',
        'scoped ReservationsController.create',
        'scoped ReservationsController.list',
        'scoped ReservationsController.update',
        'scoped OrdersController.removeLine',
        'scoped OrdersController.fire',
        'scoped OrdersController.send',
        'scoped OrdersController.served',
        'scoped OrdersController.update',
        'scoped OrdersController.updateLine',
        'scoped OrdersController.voidLine',
        'shared InventoryController.settings',
        'shared InventoryController.units',
        'shared MenuController.candidates',
        'shared MenuController.groups',
        'shared PosSettingsController.members',
        'shared PosSettingsController.methods',
        'shared PosSettingsController.settings',
        'shared ReservationsController.settings',
        'shared SetupController.sections',
        'shared SetupController.stations',
        'shared SuppliersController.suppliers',
        'shared SuppliersController.taxCodes',
        'scoped DeliveryController.addDriver',
        'scoped DeliveryController.addZone',
        'scoped DeliveryController.board',
        'scoped DeliveryController.drivers',
        'scoped DeliveryController.move',
        'scoped DeliveryController.updateDriver',
        'scoped DeliveryController.updateZone',
        'scoped DeliveryController.zones',
        'scoped WasteController.list',
        'scoped WasteController.options',
        'scoped WasteController.record',
      ].sort(),
    );
  });
});

describe('the owner role', () => {
  it('is for the whole company only', async () => {
    const c = await company();
    const invite = await send(c.o.s, 'post', '/v1/invitations', {
      email: `boss${seq}@branch.test`,
      roleId: c.o.roles.owner,
      scopeType: 'branch',
      scopeId: c.branch,
    }).expect(400);
    expect(invite.body.code).toBe('OWNER_ROLE_COMPANY_ONLY');

    const me = (await get(c.o.s, '/v1/members').expect(200)).body as { id: string }[];
    const set = await send(c.o.s, 'put', `/v1/members/${me[0]!.id}/roles`, {
      roles: [
        { roleId: c.o.roles.owner, scopeType: 'tenant' },
        { roleId: c.o.roles.owner, scopeType: 'branch', scopeId: c.branch },
      ],
    }).expect(400);
    expect(set.body.code).toBe('OWNER_ROLE_COMPANY_ONLY');
  });
});

describe('what a branch user is not told', () => {
  it('names the original of a debit note only within reach', async () => {
    const c = await twoBranches();
    const b = await posted(c, c.inB('1'));
    const note = await c.draft(c.note(b));
    expect(await read(c.userA, note)).toMatchObject({
      isDebitNote: true,
      correctsInvoiceId: null,
      correctsNumber: null,
    });
    expect(await read(c.s, note)).toMatchObject({ isDebitNote: true, correctsInvoiceId: b });
  });

  it('hides the project and the lead without the right to them, and keeps both', async () => {
    const c = await twoBranches();
    await send(c.s, 'put', '/v1/subscription/modules', {
      modules: ['accounting', 'sales', 'inventory', 'crm', 'projects'],
    }).expect(200);
    const project = await made(c.s, '/v1/projects', { name: 'P' });
    const lead = await made(c.s, '/v1/crm/leads', { title: 'L', customerId: c.customer });
    const body = { ...c.invoice('1'), projectId: project };
    const quote = await made(c.s, '/v1/sales/quotes', { ...body, leadId: lead });
    const order = await made(c.s, '/v1/sales/orders', body);
    const invoice = await c.draft(body);
    const paths = [
      `/v1/sales/quotes/${quote}`,
      `/v1/sales/orders/${order}`,
      `/v1/sales/invoices/${invoice}`,
    ];
    const docOf = async (s: Sess, path: string) => (await get(s, path).expect(200)).body;
    expect(await docOf(c.userA, paths[0]!)).toMatchObject({ leadId: null });
    expect(await docOf(c.s, paths[0]!)).toMatchObject({ leadId: lead });
    for (const path of paths) {
      expect(await docOf(c.userA, path)).toMatchObject({ projectId: null, project: null });
      // What was read is saved back without taking the project off.
      await send(c.userA, 'put', path, { ...c.invoice('2'), projectId: null }).expect(200);
      expect(await docOf(c.s, path)).toMatchObject({ projectId: project });
    }
  });

  it('keeps the email and identity of customers from a branch reader', async () => {
    const c = await twoBranches();
    await send(c.s, 'patch', `/v1/sales/customers/${c.customer}`, {
      email: 'x@y.co',
      idScheme: 'NAT',
      idNumber: '1234567890',
    }).expect(200);
    const one = async (s: Sess) =>
      (await get(s, '/v1/sales/customers').expect(200)).body[0] as object;
    expect(await one(c.userA)).toMatchObject({ email: null, idScheme: null, idNumber: null });
    expect(await one(c.s)).toMatchObject({ email: 'x@y.co', idNumber: '1234567890' });
  });
});
