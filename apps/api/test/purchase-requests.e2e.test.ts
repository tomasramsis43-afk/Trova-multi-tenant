import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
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
  const o = await ownerOf(`sale${seq}@rq.example.com`, `Sales Co ${seq}`);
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
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: c.expense }).expect(200);
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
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
  return { ...c, s, supplier, tax };
}

describe('purchase requests', () => {
  async function ready() {
    const c = await setup();
    const clerkRole = (
      await send(c.s, 'post', '/v1/roles', {
        key: `req_${seq}`,
        nameAr: 'طالب',
        nameEn: 'Requester',
        permissions: ['purchases.requests.view', 'purchases.requests.create'],
      }).expect(201)
    ).body.id as string;
    const clerk = await join(c.s, `clerk${seq}@rq.example.com`, clerkRole);
    const body = {
      warehouseId: c.wh,
      date: '2027-01-05',
      neededDate: '2027-01-20',
      lines: [
        { itemId: c.itemA, qty: '10' },
        { itemId: c.itemB, qty: '2', description: 'للمعرض' },
      ],
    };
    const id = (await send(clerk, 'post', '/v1/purchases/requests', body).expect(201)).body
      .id as string;
    const path = `/v1/purchases/requests/${id}`;
    const one = async (s: Sess = c.s) => (await get(s, path).expect(200)).body;
    return { ...c, clerk, body, id, path, one };
  }

  it('goes from a request through quotes to a draft purchase order', async () => {
    const t = await ready();
    await send(t.clerk, 'put', t.path, t.body).expect(200);
    const number = (await send(t.clerk, 'post', `${t.path}/submit`).expect(200)).body.number;
    expect(number).toMatch(/^RQ-/);
    await send(t.clerk, 'put', t.path, t.body).expect(409);
    await send(t.clerk, 'post', `${t.path}/approve`).expect(403);
    const lines = (await t.one()).lines as { id: string }[];
    const quote = (supplierId: string, a: string, b: string) => ({
      supplierId,
      date: '2027-01-06',
      prices: [
        { requestLineId: lines[0]!.id, unitPrice: a, taxCodeId: t.tax },
        { requestLineId: lines[1]!.id, unitPrice: b, taxCodeId: t.tax },
      ],
    });
    // Not before it is approved.
    await send(t.s, 'put', `${t.path}/quotes`, quote(t.supplier, '5', '7')).expect(409);
    await send(t.s, 'post', `${t.path}/approve`).expect(200);
    await send(t.s, 'put', `${t.path}/quotes`, {
      ...quote(t.supplier, '5', '7'),
      prices: quote(t.supplier, '5', '7').prices.slice(1),
    }).expect(400);
    await send(t.s, 'put', `${t.path}/quotes`, quote(t.supplier, '5', '7')).expect(200);
    await send(t.s, 'put', `${t.path}/quotes`, quote(t.supplier, '4', '7')).expect(200);
    const seen = await t.one();
    expect(seen.quotes).toHaveLength(1);
    expect(seen.quotes[0].netTotal).toBe('54.00');
    // Prices are not for the one who asks.
    expect((await t.one(t.clerk)).quotes).toBeNull();
    await send(t.clerk, 'post', `${t.path}/order`, {
      quoteId: seen.quotes[0].id,
      date: '2027-01-07',
    }).expect(403);

    const order = () =>
      send(t.s, 'post', `${t.path}/order`, { quoteId: seen.quotes[0].id, date: '2027-01-07' });
    const { orderId } = (await order().expect(201)).body;
    const po = (await get(t.s, `/v1/purchases/orders/${orderId}`).expect(200)).body;
    expect(po).toMatchObject({
      status: 'draft',
      supplierId: t.supplier,
      expectedDate: '2027-01-20',
      netTotal: '54',
      lines: [{ qty: '10', unitPrice: '4' }, { description: 'للمعرض' }],
    });
    expect(await t.one()).toMatchObject({ status: 'ordered', order: { id: orderId } });
    await order().expect(409);
    // Calling the order off frees the request: a new price, then another order.
    await send(t.s, 'put', `${t.path}/quotes`, quote(t.supplier, '3', '7')).expect(409);
    await send(t.s, 'post', `/v1/purchases/orders/${orderId}/cancel`).expect(200);
    await send(t.s, 'put', `${t.path}/quotes`, {
      ...quote(t.supplier, '3', '7'),
      validUntil: '2027-01-08',
    }).expect(200);
    const late = await send(t.s, 'post', `${t.path}/order`, {
      quoteId: seen.quotes[0].id,
      date: '2027-01-09',
    }).expect(409);
    expect(late.body.code).toBe('QUOTE_EXPIRED');
    await order().expect(201);
  });

  it('lets nobody but the owner approve their own request, or send another one', async () => {
    const t = await ready();
    const roleId = (
      await send(t.s, 'post', '/v1/roles', {
        key: `boss_${seq}`,
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [
          'purchases.requests.view',
          'purchases.requests.create',
          'purchases.requests.approve',
        ],
      }).expect(201)
    ).body.id as string;
    const boss = await join(t.s, `boss${seq}@rq.example.com`, roleId);
    await send(boss, 'put', t.path, t.body).expect(403);
    await send(boss, 'post', `${t.path}/submit`).expect(403);
    const own = (await send(boss, 'post', '/v1/purchases/requests', t.body).expect(201)).body.id;
    await send(boss, 'post', `/v1/purchases/requests/${own}/submit`).expect(200);
    const res = await send(boss, 'post', `/v1/purchases/requests/${own}/approve`).expect(403);
    expect(res.body.code).toBe('CANNOT_APPROVE_OWN');
    await send(t.s, 'post', `/v1/purchases/requests/${own}/approve`).expect(200);
  });

  it('is rejected with a reason, withdrawn by its owner, and stays inside its company', async () => {
    const t = await ready();
    const other = await ready();
    await get(other.s, t.path).expect(404);
    await send(other.s, 'post', `${t.path}/approve`).expect(404);
    await send(t.clerk, 'post', `${t.path}/submit`).expect(200);
    await send(t.s, 'post', `${t.path}/reject`, {}).expect(400);
    await send(t.s, 'post', `${t.path}/reject`, { reason: 'غير مطلوب' }).expect(200);
    expect(await t.one(t.clerk)).toMatchObject({ status: 'rejected', rejectReason: 'غير مطلوب' });
    await send(t.clerk, 'post', `${t.path}/cancel`).expect(409);

    const mine = (await send(t.s, 'post', '/v1/purchases/requests', t.body).expect(201)).body.id;
    await send(t.clerk, 'post', `/v1/purchases/requests/${mine}/cancel`).expect(403);
    await send(t.s, 'post', `/v1/purchases/requests/${mine}/cancel`).expect(200);
    const rows = (await get(t.clerk, '/v1/purchases/requests?status=cancelled').expect(200)).body;
    expect(rows).toMatchObject([{ id: mine, lineCount: 2, quoteCount: 0 }]);
  });
});
