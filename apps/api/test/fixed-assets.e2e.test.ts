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
  const o = await ownerOf(`sale${seq}@fa.example.com`, `Asset Co ${seq}`);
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

async function closing(c: { o: Co['o'] }, code: string): Promise<number> {
  const res = await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return Number(row?.closing ?? 0);
}

async function setup() {
  const c = await company();
  const s = c.o.s;
  const category = async (method: string) =>
    (
      await send(s, 'post', '/v1/fixed-assets/categories', {
        code: method,
        nameAr: 'أجهزة',
        nameEn: 'Equipment',
        method,
        usefulLifeMonths: 3,
        assetAccountId: c.acc['1201'],
        accumulatedAccountId: c.acc['1202'],
        expenseAccountId: c.expense,
      }).expect(201)
    ).body.id as string;
  const asset = async (categoryId: string, over: object = {}) =>
    (
      await send(s, 'post', '/v1/fixed-assets/assets', {
        categoryId,
        branchId: c.branch,
        code: 'FA-1',
        name: 'Laptop',
        acquisitionDate: '2027-01-15',
        cost: '1000',
        salvageValue: '100',
        sourceAccountId: c.acc['1101'],
        ...over,
      }).expect(201)
    ).body.id as string;
  const run = (month: string) => send(s, 'post', '/v1/fixed-assets/depreciation', { month });
  return { ...c, s, category, asset, run };
}

describe('fixed assets', () => {
  it('books the purchase, depreciates month by month without gaps, and disposes', async () => {
    const c = await setup();
    const id = await c.asset(await c.category('straight_line'));
    expect(await closing(c, '1201')).toBe(1000);

    expect((await c.run('2027-03').expect(409)).body.code).toBe('DEPRECIATION_GAP');
    await c.run('2027-02').expect(200);
    expect((await c.run('2027-02').expect(409)).body.code).toBe('NOTHING_TO_DEPRECIATE');
    expect(Math.abs(await closing(c, '1202'))).toBe(300);

    const sell = {
      date: '2027-04-10',
      proceeds: '800',
      proceedsAccountId: c.acc['1101'],
      gainLossAccountId: c.expense,
      reason: 'sold',
    };
    const url = `/v1/fixed-assets/assets/${id}/dispose`;
    expect((await send(c.s, 'post', url, sell).expect(409)).body.code).toBe('DEPRECIATION_BEHIND');
    await c.run('2027-03').expect(200);
    expect((await send(c.s, 'post', url, sell).expect(200)).body.status).toBe('posted');
    await send(c.s, 'post', url, sell).expect(409);
    expect(await closing(c, '1201')).toBe(0);
    expect(await closing(c, '1202')).toBe(0);
    // Paid 1000, got 800 back.
    expect(await closing(c, '1101')).toBe(-200);
  });

  it('declines faster early, ends exactly at salvage, and stays inside the company', async () => {
    const c = await setup();
    const other = await setup();
    const id = await c.asset(await c.category('declining_balance'));
    for (const month of ['2027-02', '2027-03', '2027-04']) await c.run(month).expect(200);
    const doc = await get(c.s, `/v1/fixed-assets/assets/${id}`).expect(200);
    expect(doc.body.accumulated).toBe('900');
    expect(doc.body.depreciation[0].amount).toBe('666.67');
    await get(other.s, `/v1/fixed-assets/assets/${id}`).expect(404);
    expect((await other.run('2027-02').expect(409)).body.code).toBe('NOTHING_TO_DEPRECIATE');
  });

  it('holds a disposal for approval', async () => {
    const c = await setup();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const approver = await join(c.s, 'fa-approver@example.com', roleId);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'fixed_assets.disposal',
      name: 'All disposals',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);
    const id = await c.asset(await c.category('straight_line'));
    const sent = await send(c.s, 'post', `/v1/fixed-assets/assets/${id}/dispose`, {
      date: '2027-01-20',
      gainLossAccountId: c.expense,
      reason: 'scrapped',
    }).expect(200);
    expect(sent.body.status).toBe('pending_approval');
    expect(await closing(c, '1201')).toBe(1000);
    await send(
      approver,
      'post',
      `/v1/approvals/requests/${sent.body.requestId}/approve`,
      {},
    ).expect(200);
    expect(await closing(c, '1201')).toBe(0);
  });
});
