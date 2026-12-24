import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { DepreciationScheduler } from '../src/fixed-assets/depreciation-scheduler.js';
import { JobWorker } from '../src/jobs/worker.service.js';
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

const undoDisposal = (s: Sess, id: string) =>
  send(s, 'post', `/v1/fixed-assets/assets/${id}/reverse-disposal`, { reason: 'by mistake' });

/** Closes the first `n` periods of the year. */
async function closePeriods(s: Sess, n: number): Promise<void> {
  const years = (await get(s, '/v1/accounting/fiscal-years').expect(200)).body;
  for (const p of years[0].periods.slice(0, n)) {
    await send(s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
  }
}

/** As the superuser, past row security. */
async function admin(sql: string): Promise<void> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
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

  it('reverses the latest depreciation run and lets the month run again', async () => {
    const c = await setup();
    const id = await c.asset(await c.category('straight_line'));
    const feb = (await c.run('2027-02').expect(200)).body.runs[0].id as string;
    const mar = (await c.run('2027-03').expect(200)).body.runs[0].id as string;
    const undo = (run: string, s = c.s) =>
      send(s, 'post', `/v1/fixed-assets/depreciation/${run}/reverse`, { reason: 'wrong life' });

    expect((await undo(feb).expect(409)).body.code).toBe('LATER_DEPRECIATION');
    const other = await setup();
    await undo(mar, other.s).expect(404);
    await undo(mar).expect(200);
    expect((await undo(mar).expect(409)).body.code).toBe('RUN_REVERSED');
    expect(await closing(c, '1202')).toBe(-300);
    const doc = (await get(c.s, `/v1/fixed-assets/assets/${id}`).expect(200)).body;
    expect(doc).toMatchObject({ accumulated: '300', monthsDepreciated: 1 });
    expect(doc.depreciation).toEqual([{ month: '2027-02', amount: '300' }]);

    await c.run('2027-03').expect(200);
    expect(await closing(c, '1202')).toBe(-600);
    const list = (await get(c.s, '/v1/fixed-assets/depreciation').expect(200)).body;
    expect(
      list.map((r: { month: string; reversedAt: string | null }) => [r.month, !!r.reversedAt]),
    ).toEqual([
      ['2027-03', false],
      ['2027-03', true],
      ['2027-02', false],
    ]);
    expect(list[1]).toMatchObject({ total: '300', reversalReason: 'wrong life', scheduled: false });
    expect(list[1].journalNumber).toMatch(/^JV-/);
    expect(list[1].reversalNumber).toMatch(/^JV-/);
  });

  it('refuses to reverse depreciation in a closed period or of a disposed asset', async () => {
    const c = await setup();
    const id = await c.asset(await c.category('straight_line'));
    const run = (await c.run('2027-02').expect(200)).body.runs[0].id as string;
    const url = `/v1/fixed-assets/depreciation/${run}/reverse`;
    await send(c.s, 'post', `/v1/fixed-assets/assets/${id}/dispose`, {
      date: '2027-03-10',
      gainLossAccountId: c.expense,
      reason: 'scrapped',
    }).expect(200);
    expect((await send(c.s, 'post', url, { reason: 'x' }).expect(409)).body.code).toBe(
      'RUN_ASSET_DISPOSED',
    );
    await undoDisposal(c.s, id).expect(200);
    await closePeriods(c.s, 2);
    expect((await send(c.s, 'post', url, { reason: 'x' }).expect(409)).body.code).toBe(
      'PERIOD_CLOSED',
    );
  });

  it('reverses a disposal: the asset is back, the books are level, and it can leave again', async () => {
    const c = await setup();
    const id = await c.asset(await c.category('straight_line'));
    await c.run('2027-02').expect(200);
    const sell = {
      date: '2027-03-10',
      proceeds: '800',
      vatAmount: '120',
      proceedsAccountId: c.acc['1101'],
      gainLossAccountId: c.expense,
      reason: 'sold',
    };
    const url = `/v1/fixed-assets/assets/${id}/dispose`;
    expect((await undoDisposal(c.s, id).expect(409)).body.code).toBe('NOT_DISPOSED');
    await send(c.s, 'post', url, sell).expect(200);
    const gone = (await get(c.s, `/v1/fixed-assets/assets/${id}`).expect(200)).body;
    expect(gone.disposal).toMatchObject({ status: 'posted', date: '2027-03-10', proceeds: '800' });
    const march = async () =>
      (await get(c.s, '/v1/accounting/reports/vat?from=2027-03-01&to=2027-03-31').expect(200)).body;
    expect((await march()).sales.assets).toEqual({ net: '800.00', tax: '120.00' });
    expect((await march()).due).toBe('120.00');
    await undoDisposal(c.s, id).expect(200);
    expect((await march()).sales.assets).toEqual({ net: '0.00', tax: '0.00' });
    await undoDisposal(c.s, id).expect(409);
    const back = (await get(c.s, `/v1/fixed-assets/assets/${id}`).expect(200)).body;
    expect(back).toMatchObject({ status: 'active', accumulated: '300', disposal: null });
    expect(await closing(c, '1201')).toBe(1000);
    expect(await closing(c, '1202')).toBe(-300);
    expect(await closing(c, '1101')).toBe(-1000);
    await c.run('2027-03').expect(200);
    await send(c.s, 'post', url, { ...sell, date: '2027-04-02' }).expect(200);
    expect(await closing(c, '1201')).toBe(0);
  });

  it('needs its own permissions to reverse', async () => {
    const c = await setup();
    const id = await c.asset(await c.category('straight_line'));
    const run = (await c.run('2027-02').expect(200)).body.runs[0].id as string;
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'clerk',
        nameAr: 'كاتب',
        nameEn: 'Clerk',
        permissions: ['fixed_assets.depreciation.run', 'fixed_assets.assets.dispose'],
      }).expect(201)
    ).body.id as string;
    const clerk = await join(c.s, `fa-clerk${seq}@example.com`, roleId);
    await send(clerk, 'post', `/v1/fixed-assets/depreciation/${run}/reverse`, {
      reason: 'x',
    }).expect(403);
    await undoDisposal(clerk, id).expect(403);
    const keeper = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'keeper',
        nameAr: 'أمين',
        nameEn: 'Keeper',
        permissions: ['fixed_assets.assets.view', 'fixed_assets.assets.manage'],
      }).expect(201)
    ).body.id as string;
    const manager = await join(c.s, `fa-keeper${seq}@example.com`, keeper);
    const undo = `/v1/fixed-assets/assets/${id}/reverse-purchase`;
    const refused = await send(manager, 'post', undo, { reason: 'x' }).expect(403);
    expect(refused.body.permission).toBe('fixed_assets.assets.reverse_purchase');
  });

  it('edits a category, but keeps the balance accounts once assets use it', async () => {
    const c = await setup();
    const categoryId = await c.category('straight_line');
    const url = `/v1/fixed-assets/categories/${categoryId}`;
    const body = {
      code: 'IT',
      nameAr: 'حاسبات',
      nameEn: 'Computers',
      method: 'declining_balance',
      usefulLifeMonths: 48,
      assetAccountId: c.acc['1202'],
      accumulatedAccountId: c.acc['1201'],
      expenseAccountId: c.expense,
    };
    await send(c.s, 'put', url, body).expect(200);
    const swap = {
      ...body,
      assetAccountId: c.acc['1201'],
      accumulatedAccountId: c.acc['1202'],
    };
    await send(c.s, 'put', url, swap).expect(200);
    const id = await c.asset(categoryId, { usefulLifeMonths: 3 });
    expect((await send(c.s, 'put', url, body).expect(409)).body.code).toBe('CATEGORY_IN_USE');
    await send(c.s, 'put', url, { ...swap, method: 'straight_line', nameAr: 'أجهزة' }).expect(200);
    const asset = (await get(c.s, `/v1/fixed-assets/assets/${id}`).expect(200)).body;
    expect(asset).toMatchObject({ method: 'declining_balance', usefulLifeMonths: 3 });

    const second = await c.category('straight_line');
    expect(
      (await send(c.s, 'put', `/v1/fixed-assets/categories/${second}`, swap).expect(409)).body.code,
    ).toBe('CATEGORY_CODE_TAKEN');
    const other = await setup();
    await send(other.s, 'put', url, swap).expect(404);
  });

  it('writes off an amount too small to spread instead of blocking the months after it', async () => {
    const c = await setup();
    await c.asset(await c.category('straight_line'), {
      cost: '0.10',
      salvageValue: '0',
      usefulLifeMonths: 60,
    });
    await c.run('2027-02').expect(200);
    expect(await closing(c, '1202')).toBe(-0.1);
  });
});

describe('scheduled depreciation', () => {
  const at = (day: string) => new Date(`${day}T09:00:00Z`);
  const schedule = async (s: Sess) =>
    (await get(s, '/v1/fixed-assets/depreciation/schedule').expect(200)).body;
  const turn = (s: Sess, enabled: boolean) =>
    send(s, 'put', '/v1/fixed-assets/depreciation/schedule', { enabled });

  it('is off until switched on, then posts every finished month once', async () => {
    const c = await setup();
    const jobs = app.get(DepreciationScheduler);
    await c.asset(await c.category('straight_line'));
    expect(await schedule(c.s)).toMatchObject({ enabled: false });
    await jobs.runDue(c.o.companyId, at('2027-04-05'));
    expect(await closing(c, '1202')).toBe(0);

    await turn(c.s, true).expect(200);
    await jobs.runDue(c.o.companyId, at('2027-04-05'));
    expect(await closing(c, '1202')).toBe(-600);
    await jobs.runDue(c.o.companyId, at('2027-04-06'));
    expect(await closing(c, '1202')).toBe(-600);
    expect(await schedule(c.s)).toMatchObject({
      enabled: true,
      lastMonth: '2027-03',
      lastError: null,
    });
    const runs = (await get(c.s, '/v1/fixed-assets/depreciation').expect(200)).body;
    expect(runs.map((r: { scheduled: boolean }) => r.scheduled)).toEqual([true, true]);

    // 22:30 UTC on 30 April is already May in Riyadh.
    await jobs.runDue(c.o.companyId, new Date('2027-04-30T20:30:00Z'));
    expect((await schedule(c.s)).lastMonth).toBe('2027-03');
    await jobs.runDue(c.o.companyId, new Date('2027-04-30T22:30:00Z'));
    expect((await schedule(c.s)).lastMonth).toBe('2027-04');
    expect(await closing(c, '1202')).toBe(-900);
  });

  it('leaves a month the user reversed alone until the next month is due', async () => {
    const c = await setup();
    const jobs = app.get(DepreciationScheduler);
    await c.asset(await c.category('straight_line'));
    await turn(c.s, true).expect(200);
    await jobs.runDue(c.o.companyId, at('2027-03-05'));
    const run = (await get(c.s, '/v1/fixed-assets/depreciation').expect(200)).body[0].id as string;
    await send(c.s, 'post', `/v1/fixed-assets/depreciation/${run}/reverse`, {
      reason: 'x',
    }).expect(200);
    await jobs.runDue(c.o.companyId, at('2027-03-06'));
    expect(await closing(c, '1202')).toBe(0);
    await jobs.runDue(c.o.companyId, at('2027-04-01'));
    expect(await closing(c, '1202')).toBe(-600);
  });

  it('keeps what it posted, says why it stopped, and tells the owner once', async () => {
    const c = await setup();
    const jobs = app.get(DepreciationScheduler);
    const category = await c.category('straight_line');
    await c.asset(category);
    await turn(c.s, true).expect(200);
    await closePeriods(c.s, 3);
    // February is closed too, so nothing can be posted.
    await jobs.runDue(c.o.companyId, at('2027-04-05'));
    await jobs.runDue(c.o.companyId, at('2027-04-06'));
    expect(await schedule(c.s)).toMatchObject({ lastError: 'PERIOD_CLOSED', lastMonth: null });
    const notices = (await get(c.s, '/v1/notifications').expect(200)).body;
    const mine = (notices.items ?? notices).filter(
      (n: { kind: string }) => n.kind === 'fixed_assets.depreciation_failed',
    );
    expect(mine).toHaveLength(1);
    await turn(c.s, false).expect(200);
    expect(await schedule(c.s)).toMatchObject({ enabled: false, lastError: null });
  });

  it('queues a job when switched on, and one a day while a month is due', async () => {
    const c = await setup();
    const jobs = app.get(DepreciationScheduler);
    const worker = app.get(JobWorker);
    while ((await worker.runOnce()) > 0);
    await turn(c.s, true).expect(200);
    // Row security, not only the query, keeps the row to its company.
    const other = await setup();
    const seen = await app
      .get(PrismaService)
      .forTenant(other.o.companyId, (tx) => tx.depreciationSchedule.count());
    expect(seen).toBe(0);
    await jobs.sweep();
    expect(await jobs.sweep()).toBe(0);
    while ((await worker.runOnce()) > 0);
    expect((await schedule(c.s)).lastMonth).toMatch(/^20\d{2}-\d{2}$/);
    expect(await jobs.sweep()).toBe(0);
  });

  it('does nothing for a company whose subscription stopped or without the module', async () => {
    const c = await setup();
    const jobs = app.get(DepreciationScheduler);
    await c.asset(await c.category('straight_line'));
    await turn(c.s, true).expect(200);
    await admin(
      `DELETE FROM tenant_modules WHERE tenant_id = '${c.o.companyId}' AND module_key = 'fixed_assets'`,
    );
    await jobs.runDue(c.o.companyId, at('2027-04-05'));
    expect(await closing(c, '1202')).toBe(0);
    await admin(
      `INSERT INTO tenant_modules (tenant_id, module_key) VALUES ('${c.o.companyId}', 'fixed_assets')`,
    );
    await admin(
      `UPDATE subscriptions SET status = 'suspended', suspended_at = now() WHERE tenant_id = '${c.o.companyId}'`,
    );
    await jobs.runDue(c.o.companyId, at('2027-04-05'));
    expect(await closing(c, '1202')).toBe(0);
  });
});
