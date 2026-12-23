import 'reflect-metadata';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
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

describe('everything that did not opt in', () => {
  it('stays closed to a member who holds every permission on one branch', async () => {
    const c = await twoBranches();
    const id = randomUUID();
    const closed: ['get' | 'post' | 'put' | 'patch' | 'delete', string][] = [
      ['post', '/v1/sales/tax-codes'],
      ['get', '/v1/inventory/stock'],
      ['post', '/v1/inventory/warehouses'],
      ['patch', `/v1/inventory/warehouses/${id}`],
      ['get', '/v1/inventory/adjustments'],
      ['get', '/v1/purchases/invoices'],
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
        'scoped CreditNotesController.list',
        'scoped CreditNotesController.one',
        'scoped CreditNotesController.post',
        'scoped CreditNotesController.remove',
        'scoped CreditNotesController.replace',
        'scoped InventoryController.warehouses',
        ...['quotes', 'orders'].flatMap(() =>
          ['cancel', 'confirm', 'convert', 'create', 'list', 'one', 'replace'].map(
            (n) => `scoped OrdersController.${n}`,
          ),
        ),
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
        'scoped SalesInvoicesController.create',
        'scoped SalesInvoicesController.journey',
        'scoped SalesInvoicesController.list',
        'scoped SalesInvoicesController.one',
        'scoped SalesInvoicesController.post',
        'scoped SalesInvoicesController.remove',
        'scoped SalesInvoicesController.replace',
        'scoped SalesInvoicesController.summary',
        'shared InventoryController.items',
        'shared PriceListsController.forCustomer',
        'shared PriceListsController.items',
        'shared PriceListsController.lists',
        'shared SalesMasterController.customers',
        'shared SalesMasterController.printHeader',
        'shared SalesMasterController.taxCodes',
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
