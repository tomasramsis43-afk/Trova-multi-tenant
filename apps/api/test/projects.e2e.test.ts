import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { JobWorker } from '../src/jobs/worker.service.js';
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

const P = '/v1/projects';
const missing = '00000000-0000-7000-8000-000000000000';
const names = { nameAr: 'اسم', nameEn: 'Name' };

const code = async (r: request.Test, status: number) => (await r.expect(status)).body.code;
const idOf = async (s: Sess) => (await get(s, '/v1/me').expect(200)).body.user.id as string;
const make = async (s: Sess, path: string, body: object) =>
  (await send(s, 'post', path, body).expect(201)).body.id as string;
const project = (s: Sess, body: object = {}) => make(s, P, { name: 'فيلا', ...body });
const one = async (s: Sess, id: string) => (await get(s, `${P}/${id}`).expect(200)).body;
const notices = async (s: Sess, kind: string) =>
  (
    (await get(s, '/v1/notifications?limit=50').expect(200)).body.items as {
      kind: string;
      link: string;
    }[]
  ).filter((n) => n.kind === kind);

/** A role holding exactly these permissions, and a member who has it. */
async function member(o: Sess, email: string, permissions: string[]): Promise<Sess> {
  const role = await send(o, 'post', '/v1/roles', {
    key: `r_${email.split('@')[0]!.replace(/\W/g, '_')}`,
    nameAr: 'دور',
    nameEn: 'Role',
    permissions,
  }).expect(201);
  return join(o, email, role.body.id);
}

let seq = 0;
const owner = async () => {
  seq += 1;
  return (await ownerOf(`owner${seq}@projects.example.com`, `Projects Co ${seq}`)).s;
};

/** A company that sells and buys: stock of item A (10 at 5), a service item, both parties. */
async function trading() {
  const s = await owner();
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const plain = (type: string) =>
    accounts.find((a) => a.type === type && a.isPostable && !a.controlKind)!.id;
  const revenue = plain('revenue');
  const expense = plain('expense');
  const asset = plain('asset');
  const equity = accounts.find((a) => a.code === '3101')!.id;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: revenue,
    returnsAccountId: revenue,
    cogsAccountId: expense,
  }).expect(200);
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: expense }).expect(200);
  const branchId = (await get(s, '/v1/branches').expect(200)).body[0].id as string;
  const warehouseId = await make(s, '/v1/inventory/warehouses', {
    branchId,
    code: 'MAIN',
    ...names,
  });
  const item = (sku: string, extra: object = {}) =>
    make(s, '/v1/inventory/items', { sku, baseUnit: 'pcs', ...names, ...extra });
  const goods = await item('A');
  const service = await item('S', { isStocked: false });
  const taxCodeId = await make(s, '/v1/sales/tax-codes', {
    code: 'S15',
    rate: '15',
    category: 'S',
    ...names,
  });
  const customer = await make(s, '/v1/sales/customers', { code: 'C1', ...names });
  const other = await make(s, '/v1/sales/customers', { code: 'C2', ...names });
  const supplier = await make(s, '/v1/purchases/suppliers', { code: 'S1', ...names });
  const post = (path: string, id: string) => send(s, 'post', `${path}/${id}/post`).expect(200);
  const adjustment = (extra: object = {}) => ({
    kind: 'adjustment',
    warehouseId,
    date: '2027-01-15',
    offsetAccountId: expense,
    lines: [{ itemId: goods, qty: '-2' }],
    ...extra,
  });
  const opening = await make(
    s,
    '/v1/inventory/adjustments',
    adjustment({
      kind: 'opening',
      date: '2027-01-02',
      offsetAccountId: equity,
      lines: [{ itemId: goods, qty: '10', unitCost: '5' }],
    }),
  );
  await post('/v1/inventory/adjustments', opening);
  const line = (itemId: string, qty: string, unitPrice: string) => ({
    itemId,
    qty,
    unitPrice,
    taxCodeId,
  });
  const sale = (extra: object = {}) => ({
    customerId: customer,
    warehouseId,
    date: '2027-01-10',
    lines: [line(goods, '2', '50')],
    ...extra,
  });
  const order = (extra: object = {}) => ({
    supplierId: supplier,
    warehouseId,
    date: '2027-01-05',
    lines: [line(service, '1', '40')],
    ...extra,
  });
  const bill = (supplierRef: string, extra: object = {}) => ({
    ...order({ date: '2027-01-11', lines: [line(service, '3', '20')] }),
    supplierRef,
    ...extra,
  });
  const confirmed = async (path: string, body: object) => {
    const id = await make(s, path, body);
    await send(s, 'post', `${path}/${id}/confirm`).expect(200);
    return id;
  };
  const figures = async (id: string) => {
    const f = (await one(s, id)).finance;
    return { revenue: f.revenue, cost: f.cost, profit: f.profit };
  };
  return {
    s,
    revenue,
    expense,
    asset,
    equity,
    branchId,
    goods,
    service,
    customer,
    other,
    supplier,
    line,
    sale,
    order,
    bill,
    adjustment,
    confirmed,
    post,
    figures,
  };
}

describe('projects', () => {
  it('get a code and a cost centre of their own, and follow its renaming', async () => {
    const s = await owner();
    const centre = { code: 'PRJ-0001', ...names };
    await send(s, 'post', '/v1/accounting/cost-centers', centre).expect(201);
    const [a, b] = await Promise.all([project(s), project(s)]);
    const codes = [(await one(s, a)).code, (await one(s, b)).code].sort();
    expect(codes).toEqual(['PRJ-0002', 'PRJ-0003']);
    for (const taken of ['PRJ-0001', 'PRJ-0002']) {
      const res = send(s, 'post', P, { name: 'x', code: taken });
      expect(await code(res, 409)).toBe('PROJECT_CODE_TAKEN');
    }
    const clash = send(s, 'patch', `${P}/${a}`, { code: 'PRJ-0001' });
    expect(await code(clash, 409)).toBe('PROJECT_CODE_TAKEN');
    await send(s, 'patch', `${P}/${a}`, { code: 'VILLA-7', name: 'فيلا الياسمين' }).expect(200);
    expect((await get(s, '/v1/accounting/cost-centers').expect(200)).body).toContainEqual(
      expect.objectContaining({ code: 'VILLA-7', nameAr: 'فيلا الياسمين' }),
    );
    expect(await one(s, a)).toMatchObject({
      code: 'VILLA-7',
      managerId: await idOf(s),
      status: 'active',
      tasks: { total: 0, done: 0, overdue: 0 },
      minutes: 0,
    });

    const list = async (q = '') =>
      ((await get(s, `${P}${q}`).expect(200)).body as { id: string }[]).map((p) => p.id);
    expect(await list('?q=villa')).toEqual([a]);
    await send(s, 'post', `${P}/${b}/status`, { status: 'done' }).expect(200);
    expect(await list()).toEqual([a]);
    expect(await list('?status=done')).toEqual([b]);
    expect((await one(s, b)).closedAt).not.toBeNull();
    expect((await get(s, `${P}/options`).expect(200)).body).toMatchObject([{ id: a }]);
    await send(s, 'post', `${P}/${b}/status`, { status: 'on_hold' }).expect(200);
    expect((await one(s, b)).closedAt).toBeNull();
  });

  it('refuse bad input', async () => {
    const s = await owner();
    for (const body of [
      {},
      { name: ' ' },
      { name: 'x', budget: '-1' },
      { name: 'x', code: 'a b' },
    ]) {
      await send(s, 'post', P, body).expect(400);
    }
    const dates = { name: 'x', startDate: '2027-02-02', dueDate: '2027-02-01' };
    expect(await code(send(s, 'post', P, dates), 400)).toBe('PROJECT_DATES_INVALID');
    const id = await project(s, { startDate: '2027-02-02' });
    const early = send(s, 'patch', `${P}/${id}`, { dueDate: '2027-02-01' });
    expect(await code(early, 400)).toBe('PROJECT_DATES_INVALID');
    await send(s, 'patch', `${P}/${id}`, {}).expect(400);
    await send(s, 'patch', `${P}/${id}`, { status: 'done' }).expect(400);
    const manager = send(s, 'patch', `${P}/${id}`, { managerId: missing });
    expect(await code(manager, 400)).toBe('PERSON_NOT_FOUND');
    const customer = send(s, 'post', P, { name: 'x', customerId: missing });
    expect(await code(customer, 400)).toBe('CUSTOMER_NOT_FOUND');
  });

  it('follow permissions, hide money without finance.view, and obey the module switch', async () => {
    const s = await owner();
    const id = await project(s, { contractValue: '1000', budget: '800', hourlyCost: '30' });
    const stage = await make(s, `${P}/${id}/milestones`, { name: 'أساسات', amount: '250' });
    const viewer = await member(s, 'pviewer@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
    ]);
    const manager = await member(s, 'pmanager@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
      'projects.projects.manage',
    ]);
    const outsider = await member(s, 'poutsider@example.com', ['crm.leads.view']);
    await get(outsider, P).expect(403);
    await send(viewer, 'post', P, { name: 'x' }).expect(403);
    await send(viewer, 'patch', `${P}/${id}`, { name: 'x' }).expect(403);
    await send(viewer, 'delete', `${P}/${id}`).expect(403);

    const hidden = { contractValue: null, budget: null, hourlyCost: null, finance: null };
    expect(await one(manager, id)).toMatchObject({ ...hidden, milestones: [{ amount: null }] });
    expect((await get(manager, P).expect(200)).body[0]).toMatchObject({
      contractValue: null,
      budget: null,
      finance: null,
    });
    for (const body of [{ contractValue: '1' }, { budget: null }, { hourlyCost: '1' }]) {
      const res = send(manager, 'patch', `${P}/${id}`, body);
      expect((await res.expect(403)).body.permission).toBe('projects.finance.view');
    }
    await send(manager, 'post', P, { name: 'x', budget: '1' }).expect(403);
    await send(manager, 'patch', `${P}/milestones/${stage}`, { amount: '1' }).expect(403);
    await send(manager, 'patch', `${P}/${id}`, { name: 'اسم جديد', notes: 'x' }).expect(200);
    await send(manager, 'patch', `${P}/milestones/${stage}`, { reached: true }).expect(200);
    expect(await one(s, id)).toMatchObject({
      name: 'اسم جديد',
      contractValue: '1000',
      budget: '800',
      hourlyCost: '30',
      milestones: [{ amount: '250' }],
      finance: { revenue: '0', cost: '0', profit: '0', timeCost: '0.00', accounts: [] },
    });
    // A customer is a sales record: naming one takes sales rights.
    const customerId = await make(s, '/v1/sales/customers', { code: 'C1', ...names });
    await send(manager, 'patch', `${P}/${id}`, { customerId }).expect(403);

    await send(s, 'put', '/v1/subscription/modules', { modules: ['projects'] }).expect(200);
    expect((await one(s, id)).finance).toBeNull();
    const off = send(s, 'patch', `${P}/${id}`, { customerId });
    expect(await code(off, 403)).toBe('MODULE_DISABLED');
    await send(s, 'put', '/v1/subscription/modules', { modules: ['sales'] }).expect(200);
    expect(await code(get(s, P), 403)).toBe('MODULE_DISABLED');
  });
});

describe('tasks, milestones and time', () => {
  it('keep tasks in order and let a person move only their own', async () => {
    const s = await owner();
    const id = await project(s);
    const worker = await member(s, 'worker@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
      'projects.time.log',
    ]);
    const stage = await make(s, `${P}/${id}/milestones`, { name: 'أساسات' });
    const task = (body: object) => make(s, `${P}/${id}/tasks`, { title: 'صب', ...body });
    const mine = await task({
      assigneeId: await idOf(worker),
      dueDate: '2020-01-01',
      milestoneId: stage,
      estimatedMinutes: 90,
    });
    const urgent = await task({ highPriority: true });
    const later = await task({ dueDate: '2030-01-01' });
    expect(await notices(worker, 'projects.assigned')).toMatchObject([
      { link: `${P.slice(3)}/${id}?tab=tasks` },
    ]);
    const ids = async (path: string, who = s) =>
      ((await get(who, path).expect(200)).body as { id: string }[]).map((t) => t.id);
    expect(await ids(`${P}/${id}/tasks`)).toEqual([urgent, mine, later]);
    expect(await ids(`${P}/tasks/mine`, worker)).toEqual([mine]);
    expect(await ids(`${P}/tasks/mine?all=true`, worker)).toEqual([mine, later, urgent]);
    expect((await one(s, id)).tasks).toEqual({ total: 3, done: 0, overdue: 1 });
    expect((await get(worker, `${P}?mine=true`).expect(200)).body).toHaveLength(1);

    await send(worker, 'post', `${P}/${id}/tasks`, { title: 'x' }).expect(403);
    await send(worker, 'patch', `${P}/tasks/${urgent}`, { status: 'done' }).expect(403);
    await send(worker, 'patch', `${P}/tasks/${mine}`, { status: 'done', title: 'x' }).expect(403);
    await send(worker, 'delete', `${P}/tasks/${mine}`).expect(403);
    await send(worker, 'patch', `${P}/tasks/${mine}`, { status: 'done' }).expect(200);
    const after = await one(s, id);
    expect(after.tasks).toEqual({ total: 3, done: 1, overdue: 0 });
    expect(after.milestones).toMatchObject([{ tasks: { total: 1, done: 1 } }]);
    await send(worker, 'patch', `${P}/tasks/${mine}`, { status: 'review' }).expect(200);
    expect((await get(s, `${P}/${id}/tasks`).expect(200)).body[1].completedAt).toBeNull();

    const other = await project(s);
    const wrong = send(s, 'post', `${P}/${other}/tasks`, { title: 'x', milestoneId: stage });
    expect(await code(wrong, 400)).toBe('MILESTONE_NOT_FOUND');
    const nobody = send(s, 'patch', `${P}/tasks/${later}`, { assigneeId: missing });
    expect(await code(nobody, 400)).toBe('PERSON_NOT_FOUND');
    await send(s, 'delete', `${P}/milestones/${stage}`).expect(204);
    expect((await one(s, id)).milestones).toEqual([]);
    await send(s, 'delete', `${P}/tasks/${later}`).expect(204);
    expect((await one(s, id)).tasks.total).toBe(2);
  });

  it('log hours up to a full day, their own unless allowed the team', async () => {
    const s = await owner();
    const id = await project(s, { hourlyCost: '30' });
    const rights = ['projects.projects.view', 'projects.projects.view_all', 'projects.time.log'];
    const worker = await member(s, 'hours@example.com', rights);
    const second = await member(s, 'hours2@example.com', rights);
    const task = await make(s, `${P}/${id}/tasks`, { title: 'صب' });
    const path = `${P}/${id}/time`;
    const log = { date: '2026-12-01', minutes: 1000 };

    const first = await make(worker, path, { ...log, taskId: task, note: null });
    expect(await code(send(worker, 'post', path, { ...log, minutes: 441 }), 409)).toBe(
      'TIME_OVER_DAY',
    );
    const rest = await make(worker, path, { ...log, minutes: 440 });
    const grown = send(worker, 'patch', `${P}/time/${rest}`, { minutes: 441 });
    expect(await code(grown, 409)).toBe('TIME_OVER_DAY');
    await send(worker, 'patch', `${P}/time/${rest}`, { minutes: 200 }).expect(200);
    const future = send(worker, 'post', path, { date: '2030-01-01', minutes: 5 });
    expect(await code(future, 400)).toBe('TIME_IN_FUTURE');
    const elsewhere = await project(s);
    const foreign = send(worker, 'post', `${P}/${elsewhere}/time`, { ...log, taskId: task });
    expect(await code(foreign, 400)).toBe('TASK_NOT_FOUND');
    expect(await code(send(s, 'delete', `${P}/tasks/${task}`), 409)).toBe('TASK_HAS_TIME');

    const forOther = { ...log, minutes: 60, userId: await idOf(worker), date: '2026-12-02' };
    await send(second, 'post', path, forOther).expect(403);
    await send(second, 'patch', `${P}/time/${first}`, { minutes: 1 }).expect(403);
    await send(second, 'delete', `${P}/time/${first}`).expect(403);
    const byManager = await make(s, path, forOther);
    await send(s, 'patch', `${P}/time/${byManager}`, { minutes: 30 }).expect(200);

    const list = async (who: Sess, q = '') => (await get(who, `${P}/time${q}`).expect(200)).body;
    expect(await list(second)).toEqual({ rows: [], totalMinutes: 0 });
    expect(await list(second, `?userId=${await idOf(worker)}`)).toMatchObject({ rows: [] });
    expect((await list(worker)).totalMinutes).toBe(1230);
    const capped = await list(s, `?projectId=${id}&limit=1&from=2026-12-01&to=2026-12-01`);
    expect(capped.rows).toHaveLength(1);
    expect(capped.totalMinutes).toBe(1200);
    // 1230 minutes at 30 an hour, shown beside the profit and never inside it.
    await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
    expect((await one(s, id)).finance).toMatchObject({ timeCost: '615.00', profit: '0' });
    expect((await get(s, `${P}/${id}/tasks`).expect(200)).body[0].minutes).toBe(1000);
    await send(worker, 'delete', `${P}/time/${rest}`).expect(204);

    await send(s, 'post', `${P}/${id}/status`, { status: 'done' }).expect(200);
    for (const res of [
      send(s, 'post', path, { ...log, date: '2026-12-03', minutes: 5 }),
      send(worker, 'patch', `${P}/time/${first}`, { minutes: 5 }),
      send(worker, 'delete', `${P}/time/${first}`),
      send(s, 'post', `${P}/${id}/tasks`, { title: 'x' }),
      send(s, 'patch', `${P}/tasks/${task}`, { status: 'done' }),
      send(s, 'post', `${P}/${id}/milestones`, { name: 'x' }),
    ]) {
      expect(await code(res, 409)).toBe('PROJECT_CLOSED');
    }
  });

  it('remind the assignee that morning, unless it was moved or done', async () => {
    const { s, companyId } = await ownerOf('premind@example.com', 'Remind Projects');
    const worker = await member(s, 'reminded@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
    ]);
    const id = await project(s);
    const assigneeId = await idOf(worker);
    const task = (dueDate: string) =>
      make(s, `${P}/${id}/tasks`, { title: 'x', assigneeId, dueDate });
    const kept = await task('2030-02-01');
    const moved = await task('2030-02-01');
    const done = await task('2030-02-01');
    await task('2020-01-01');
    await send(s, 'patch', `${P}/tasks/${moved}`, { dueDate: '2030-02-05' }).expect(200);
    await send(s, 'patch', `${P}/tasks/${done}`, { status: 'done' }).expect(200);

    const admin = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/]*$/, `/${db.name}`) });
    await admin.connect();
    try {
      const jobs = await admin.query(
        `SELECT run_at, payload FROM jobs WHERE queue = 'projects.task_due' AND tenant_id = $1 ORDER BY run_at`,
        [companyId],
      );
      // Eight in Riyadh is five in UTC. The one already overdue has no reminder.
      expect(jobs.rows.map((r) => r.run_at.toISOString())).toEqual([
        '2030-02-01T05:00:00.000Z',
        '2030-02-01T05:00:00.000Z',
        '2030-02-01T05:00:00.000Z',
        '2030-02-05T05:00:00.000Z',
      ]);
      expect(jobs.rows.map((r) => r.payload.taskId)).toContain(kept);
      await admin.query(
        `UPDATE jobs SET run_at = now() WHERE queue = 'projects.task_due' AND payload->>'dueDate' = '2030-02-01'`,
      );
    } finally {
      await admin.end();
    }
    await app.get(JobWorker).runOnce(50);
    expect(await notices(worker, 'projects.task_due')).toMatchObject([
      { link: `/projects/${id}?tab=tasks` },
    ]);
    expect(await notices(s, 'projects.task_due')).toEqual([]);
  });
});

describe('documents of a project', () => {
  it('carry revenue and cost of sales from the order to the ledger and back', async () => {
    const c = await trading();
    const order = await c.confirmed('/v1/sales/orders', c.sale());
    const draft = await make(c.s, '/v1/sales/orders', c.sale());
    const early = send(c.s, 'post', P, { name: 'x', orderId: draft });
    expect(await code(early, 409)).toBe('ORDER_NOT_CONFIRMED');
    const stranger = send(c.s, 'post', P, { name: 'x', orderId: order, customerId: c.other });
    expect(await code(stranger, 409)).toBe('PROJECT_CUSTOMER_MISMATCH');
    // Without finance.view the value still comes from the order.
    const lead = await member(c.s, 'lead@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
      'projects.projects.manage',
      'sales.invoices.create',
    ]);
    const id = await project(lead, { orderId: order });
    expect(await one(c.s, id)).toMatchObject({
      contractValue: '100',
      customer: { id: c.customer, code: 'C1' },
    });
    const again = send(c.s, 'post', P, { name: 'x', orderId: order });
    expect(await code(again, 409)).toBe('ORDER_HAS_PROJECT');

    const invoice = (
      await send(c.s, 'post', `/v1/sales/orders/${order}/convert`, { date: '2027-01-12' }).expect(
        201,
      )
    ).body.id as string;
    expect((await get(c.s, `/v1/sales/invoices/${invoice}`).expect(200)).body).toMatchObject({
      projectId: id,
      project: { id, name: 'فيلا' },
    });
    await c.post('/v1/sales/invoices', invoice);
    expect(await c.figures(id)).toEqual({ revenue: '100', cost: '10', profit: '90' });
    expect((await one(c.s, id)).finance.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: c.revenue, type: 'revenue', amount: '100' }),
        expect.objectContaining({ id: c.expense, type: 'expense', amount: '10' }),
      ]),
    );

    const note = await make(c.s, '/v1/sales/credit-notes', {
      invoiceId: invoice,
      date: '2027-01-13',
      reason: 'x',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
    await c.post('/v1/sales/credit-notes', note);
    expect(await c.figures(id)).toEqual({ revenue: '50', cost: '5', profit: '45' });
    expect((await get(c.s, P).expect(200)).body[0].finance).toEqual(await c.figures(id));

    const docs = (await get(c.s, `${P}/${id}/documents`).expect(200)).body;
    expect(docs.sales.map((d: { kind: string }) => d.kind).sort()).toEqual([
      'credit_note',
      'invoice',
      'order',
    ]);
    expect(docs).toMatchObject({ purchases: [], stock: [] });
    const viewer = await member(c.s, 'docs@example.com', [
      'projects.projects.view',
      'projects.projects.view_all',
    ]);
    expect((await get(viewer, `${P}/${id}/documents`).expect(200)).body).toEqual({
      sales: null,
      purchases: null,
      stock: null,
    });

    const change = send(c.s, 'patch', `${P}/${id}`, { customerId: c.other });
    expect(await code(change, 409)).toBe('PROJECT_HAS_DOCUMENTS');
    // Taking the customer off, and naming the one its documents have, are both fine.
    await send(c.s, 'patch', `${P}/${id}`, { customerId: null }).expect(200);
    const swap = send(c.s, 'patch', `${P}/${id}`, { customerId: c.other });
    expect(await code(swap, 409)).toBe('PROJECT_HAS_DOCUMENTS');
    await send(c.s, 'patch', `${P}/${id}`, { customerId: c.customer }).expect(200);
    expect(await code(send(c.s, 'delete', `${P}/${id}`), 409)).toBe('PROJECT_IN_USE');
  });

  it('keep, clear and check the project a draft names', async () => {
    const c = await trading();
    const id = await project(c.s, { customerId: c.customer });
    for (const path of ['/v1/sales/quotes', '/v1/sales/orders', '/v1/sales/invoices']) {
      const wrong = send(c.s, 'post', path, c.sale({ customerId: c.other, projectId: id }));
      expect(await code(wrong, 409)).toBe('PROJECT_CUSTOMER_MISMATCH');
      const doc = await make(c.s, path, c.sale({ projectId: id }));
      const read = async () => (await get(c.s, `${path}/${doc}`).expect(200)).body;
      await send(c.s, 'put', `${path}/${doc}`, c.sale()).expect(200);
      expect(await read()).toMatchObject({ projectId: id, project: { id } });
      const moved = send(c.s, 'put', `${path}/${doc}`, c.sale({ customerId: c.other }));
      expect(await code(moved, 409)).toBe('PROJECT_CUSTOMER_MISMATCH');
      await send(c.s, 'put', `${path}/${doc}`, c.sale({ projectId: null })).expect(200);
      expect(await read()).toMatchObject({ projectId: null, project: null });
    }

    const buys: [string, object][] = [
      ['/v1/purchases/orders', c.order()],
      ['/v1/purchases/invoices', c.bill('K-1')],
      ['/v1/inventory/adjustments', c.adjustment()],
    ];
    for (const [path, body] of buys) {
      const doc = await make(c.s, path, { ...body, projectId: id });
      const read = async () => (await get(c.s, `${path}/${doc}`).expect(200)).body;
      await send(c.s, 'put', `${path}/${doc}`, body).expect(200);
      expect(await read()).toMatchObject({ projectId: id, project: { id } });
      await send(c.s, 'put', `${path}/${doc}`, { ...body, projectId: null }).expect(200);
      expect(await read()).toMatchObject({ projectId: null, project: null });
    }

    // A quote hands its project on to the order, closed by then or not.
    const quote = await c.confirmed('/v1/sales/quotes', c.sale({ projectId: id }));
    const kept = await make(c.s, '/v1/sales/invoices', c.sale({ projectId: id }));
    await send(c.s, 'post', `${P}/${id}/status`, { status: 'cancelled' }).expect(200);
    await send(c.s, 'put', `/v1/sales/invoices/${kept}`, c.sale()).expect(200);
    const late = send(c.s, 'post', '/v1/sales/invoices', c.sale({ projectId: id }));
    expect(await code(late, 409)).toBe('PROJECT_CLOSED');
    const order = (
      await send(c.s, 'post', `/v1/sales/quotes/${quote}/convert`, { date: '2027-01-12' }).expect(
        201,
      )
    ).body.id;
    expect((await get(c.s, `/v1/sales/orders/${order}`).expect(200)).body.projectId).toBe(id);

    const blind = await member(c.s, 'blind@example.com', ['sales.invoices.create']);
    const refused = send(blind, 'post', '/v1/sales/invoices', c.sale({ projectId: id }));
    expect((await refused.expect(403)).body.permission).toBe('projects.projects.view');
    await send(c.s, 'put', '/v1/subscription/modules', {
      modules: ['accounting', 'sales', 'inventory'],
    }).expect(200);
    const off = send(c.s, 'post', '/v1/sales/invoices', c.sale({ projectId: id }));
    expect(await code(off, 403)).toBe('MODULE_DISABLED');
  });

  it('show and take only the projects the person sees, keeping the others as they are', async () => {
    const c = await trading();
    const hidden = await project(c.s);
    const rep = await member(c.s, 'own@example.com', [
      'sales.invoices.view',
      'sales.invoices.create',
      'purchases.invoices.view',
      'purchases.invoices.create',
      'purchases.orders.view',
      'purchases.orders.create',
      'inventory.adjustments.view',
      'inventory.adjustments.create',
      'projects.projects.view',
    ]);
    const docs: [string, object][] = [
      ['/v1/sales/quotes', c.sale()],
      ['/v1/sales/orders', c.sale()],
      ['/v1/sales/invoices', c.sale()],
      ['/v1/purchases/orders', c.order()],
      ['/v1/purchases/invoices', c.bill('H-1')],
      ['/v1/inventory/adjustments', c.adjustment()],
    ];
    for (const [path, body] of docs) {
      const doc = await make(c.s, path, { ...body, projectId: hidden });
      const seen = (await get(rep, `${path}/${doc}`).expect(200)).body;
      expect(seen).toMatchObject({ projectId: null, project: null });
      const link = send(rep, 'put', `${path}/${doc}`, { ...body, projectId: hidden });
      // Sending the one it already names changes nothing.
      await link.expect(200);
      await send(rep, 'put', `${path}/${doc}`, { ...body, projectId: null }).expect(200);
      await send(rep, 'put', `${path}/${doc}`, body).expect(200);
      expect((await get(c.s, `${path}/${doc}`).expect(200)).body.projectId).toBe(hidden);
    }
    const fresh = send(rep, 'post', '/v1/sales/invoices', c.sale({ projectId: hidden }));
    expect(await code(fresh, 400)).toBe('PROJECT_NOT_FOUND');
    const plain = await make(c.s, '/v1/sales/quotes', c.sale());
    const added = send(rep, 'put', `/v1/sales/quotes/${plain}`, c.sale({ projectId: hidden }));
    expect(await code(added, 400)).toBe('PROJECT_NOT_FOUND');
  });

  it('charge purchases, returns, issued material and manual entries to the project', async () => {
    const c = await trading();
    const id = await project(c.s);
    const cost = async () => (await c.figures(id)).cost;

    const bill = await make(c.s, '/v1/purchases/invoices', c.bill('T-1', { projectId: id }));
    await c.post('/v1/purchases/invoices', bill);
    expect(await cost()).toBe('60');
    const back = await make(c.s, '/v1/purchases/returns', {
      invoiceId: bill,
      date: '2027-01-12',
      reason: 'x',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
    await c.post('/v1/purchases/returns', back);
    expect(await cost()).toBe('40');

    const po = await c.confirmed('/v1/purchases/orders', c.order({ projectId: id }));
    const billable = (await get(c.s, `/v1/purchases/orders/${po}/billable`).expect(200)).body;
    const inherited = await make(
      c.s,
      '/v1/purchases/invoices',
      c.bill('T-2', {
        orderId: po,
        lines: [{ ...c.line(c.service, '1', '40'), orderLineId: billable.lines[0].orderLineId }],
      }),
    );
    expect((await get(c.s, `/v1/purchases/invoices/${inherited}`).expect(200)).body.projectId).toBe(
      id,
    );
    await c.post('/v1/purchases/invoices', inherited);
    expect(await cost()).toBe('80');

    const opening = send(
      c.s,
      'post',
      '/v1/inventory/adjustments',
      c.adjustment({
        kind: 'opening',
        offsetAccountId: c.equity,
        projectId: id,
        lines: [{ itemId: c.goods, qty: '1', unitCost: '5' }],
      }),
    );
    expect(await code(opening, 400)).toBe('PROJECT_NOT_FOR_OPENING');
    const toAsset = send(
      c.s,
      'post',
      '/v1/inventory/adjustments',
      c.adjustment({ offsetAccountId: c.asset, projectId: id }),
    );
    expect(await code(toAsset, 400)).toBe('PROJECT_NEEDS_EXPENSE_ACCOUNT');
    const issue = await make(c.s, '/v1/inventory/adjustments', c.adjustment({ projectId: id }));
    await c.post('/v1/inventory/adjustments', issue);
    expect(await cost()).toBe('90');

    // Goods received at 11 lift the average from 5 to 6.2; reversing books the 9.6 difference.
    const goods = await c.confirmed(
      '/v1/purchases/orders',
      c.order({ projectId: id, lines: [c.line(c.goods, '2', '11')] }),
    );
    const lineId = (await get(c.s, `/v1/purchases/orders/${goods}`).expect(200)).body.lines[0].id;
    const receipt = await make(c.s, '/v1/purchases/receipts', {
      orderId: goods,
      date: '2027-01-16',
      lines: [{ orderLineId: lineId, qty: '2' }],
    });
    await c.post('/v1/purchases/receipts', receipt);
    await send(c.s, 'post', `/v1/purchases/receipts/${receipt}/reverse`, {
      date: '2027-01-17',
      reason: 'x',
    }).expect(200);
    expect(await cost()).toBe('80.4');

    const centres = (await get(c.s, '/v1/accounting/cost-centers').expect(200)).body as {
      id: string;
      code: string;
    }[];
    const costCenterId = centres.find((x) => x.code === 'PRJ-0001')!.id;
    const entry = await make(c.s, '/v1/accounting/journal', {
      date: '2027-01-20',
      lines: [
        { accountId: c.expense, debit: '19.6', costCenterId },
        { accountId: c.equity, credit: '19.6' },
      ],
    });
    await c.post('/v1/accounting/journal', entry);
    expect(await c.figures(id)).toEqual({ revenue: '0', cost: '100', profit: '-100' });

    const docs = (await get(c.s, `${P}/${id}/documents`).expect(200)).body;
    expect(docs.purchases.map((d: { kind: string }) => d.kind).sort()).toEqual([
      'invoice',
      'invoice',
      'order',
      'order',
      'return',
    ]);
    expect(docs.stock).toMatchObject([{ id: issue, status: 'posted', date: '2027-01-15' }]);
  });

  it('keep a used project and drop an unused one with its cost centre', async () => {
    const c = await trading();
    const used = await project(c.s);
    const timed = await project(c.s);
    const spare = await project(c.s, { code: 'SPARE' });
    await make(c.s, '/v1/purchases/orders', c.order({ projectId: used }));
    await make(c.s, `${P}/${timed}/time`, { date: '2026-12-01', minutes: 5 });
    for (const id of [used, timed]) {
      expect(await code(send(c.s, 'delete', `${P}/${id}`), 409)).toBe('PROJECT_IN_USE');
    }
    const stage = await make(c.s, `${P}/${spare}/milestones`, { name: 'x' });
    await make(c.s, `${P}/${spare}/tasks`, { title: 'x', milestoneId: stage });
    await send(c.s, 'delete', `${P}/${spare}`).expect(204);
    await get(c.s, `${P}/${spare}`).expect(404);
    const centres = (await get(c.s, '/v1/accounting/cost-centers').expect(200)).body as {
      code: string;
    }[];
    expect(centres.map((x) => x.code)).not.toContain('SPARE');
  });

  it('stay inside the company', async () => {
    const a = await trading();
    const b = await trading();
    const id = await project(a.s, { customerId: a.customer });
    const stage = await make(a.s, `${P}/${id}/milestones`, { name: 'x' });
    const task = await make(a.s, `${P}/${id}/tasks`, { title: 'x' });
    const log = { date: '2026-12-01', minutes: 5 };
    const time = await make(a.s, `${P}/${id}/time`, log);
    const order = await a.confirmed('/v1/sales/orders', a.sale());

    expect((await get(b.s, P).expect(200)).body).toEqual([]);
    expect((await get(b.s, `${P}/options`).expect(200)).body).toEqual([]);
    expect((await get(b.s, `${P}/people`).expect(200)).body).toHaveLength(1);
    expect((await get(b.s, `${P}/tasks/mine?all=true`).expect(200)).body).toEqual([]);
    expect((await get(b.s, `${P}/time?projectId=${id}`).expect(200)).body.rows).toEqual([]);
    for (const path of ['', '/tasks', '/documents']) {
      await get(b.s, `${P}/${id}${path}`).expect(404);
    }
    await send(b.s, 'patch', `${P}/${id}`, { name: 'x' }).expect(404);
    await send(b.s, 'post', `${P}/${id}/status`, { status: 'done' }).expect(404);
    await send(b.s, 'delete', `${P}/${id}`).expect(404);
    await send(b.s, 'post', `${P}/${id}/tasks`, { title: 'x' }).expect(404);
    await send(b.s, 'post', `${P}/${id}/milestones`, { name: 'x' }).expect(404);
    await send(b.s, 'post', `${P}/${id}/time`, log).expect(404);
    await send(b.s, 'patch', `${P}/tasks/${task}`, { status: 'done' }).expect(404);
    await send(b.s, 'delete', `${P}/tasks/${task}`).expect(404);
    await send(b.s, 'patch', `${P}/milestones/${stage}`, { name: 'x' }).expect(404);
    await send(b.s, 'delete', `${P}/milestones/${stage}`).expect(404);
    await send(b.s, 'patch', `${P}/time/${time}`, { minutes: 1 }).expect(404);
    await send(b.s, 'delete', `${P}/time/${time}`).expect(404);

    const mine = await project(b.s);
    await send(b.s, 'post', P, { name: 'x', customerId: a.customer }).expect(400);
    await send(b.s, 'post', P, { name: 'x', managerId: await idOf(a.s) }).expect(400);
    await send(b.s, 'post', P, { name: 'x', orderId: order }).expect(409);
    await send(b.s, 'post', `${P}/${mine}/tasks`, { title: 'x', milestoneId: stage }).expect(400);
    await send(b.s, 'post', `${P}/${mine}/time`, { ...log, taskId: task }).expect(400);
    await send(b.s, 'post', `${P}/${mine}/time`, { ...log, userId: await idOf(a.s) }).expect(400);
    const foreign: [string, object][] = [
      ['/v1/sales/quotes', b.sale()],
      ['/v1/sales/orders', b.sale()],
      ['/v1/sales/invoices', b.sale()],
      ['/v1/purchases/orders', b.order()],
      ['/v1/purchases/invoices', b.bill('X-1')],
      ['/v1/inventory/adjustments', b.adjustment()],
    ];
    for (const [path, body] of foreign) {
      const res = send(b.s, 'post', path, { ...body, projectId: id });
      expect(await code(res, 400)).toBe('PROJECT_NOT_FOUND');
    }
  });
});
