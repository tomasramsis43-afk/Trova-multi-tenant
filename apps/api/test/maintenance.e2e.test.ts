import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { JobWorker } from '../src/jobs/worker.service.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { nextDue } from '../src/maintenance/plan-dates.js';
import { MaintenanceScheduler } from '../src/maintenance/scheduler.js';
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

/** Someone in the company whose role holds only these permissions. */
async function member(o: Company['o'], email: string, permissions: string[]): Promise<Sess> {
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

type Company = Awaited<ReturnType<typeof company>>;

// Steps may not be dated in the future, so the tests work in the company's real today.
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const TODAY = day();
const YEAR = TODAY.slice(0, 4);
const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();

/**
 * SQL as the owner of the tables: what app_user may not do, such as letting time pass. Tables
 * with forced row level security still need the company.
 */
async function asOwner(q: string, params: unknown[] = [], tenantId?: string) {
  const c = new pg.Client({ connectionString: db.migratorUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    if (tenantId) await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const res = await c.query(q, params);
    await c.query('COMMIT');
    return res.rows;
  } finally {
    await c.end();
  }
}

let seq = 0;
/** A workshop with a branch and one pump to look after. */
async function company() {
  seq += 1;
  const email = `owner${seq}@maint.example.com`;
  const o = await ownerOf(email, `Workshop ${seq}`);
  const s = o.s;
  const branch = ((await get(s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const api = '/v1/maintenance';
  /** A member's id, as the pickers give it. */
  const idOf = async (who: string) =>
    (
      (await get(s, `${api}/options`).expect(200)).body.people as {
        userId: string;
        email: string;
      }[]
    ).find((p) => p.email === who)!.userId;
  const userId = await idOf(email);

  const add = async (path: string, body: object) =>
    (await send(s, 'post', `${api}/${path}`, body).expect(201)).body.id as string;
  const equipment = (more: object = {}) =>
    add('equipment', { name: 'Pump', branchId: branch, ...more });
  const pump = await equipment();
  const report = (more: object = {}, equipmentId = pump) =>
    add('orders', { equipmentId, title: 'Leak', ...more });
  const plan = (more: object = {}, equipmentId = pump) =>
    add('plans', {
      equipmentId,
      title: 'Grease',
      every: 1,
      unit: 'month',
      startsOn: TODAY,
      ...more,
    });
  const act = (id: string, step: string, body: object = {}) =>
    send(s, 'post', `${api}/orders/${id}/${step}`, body);
  const order = async (id: string) => (await get(s, `${api}/orders/${id}`).expect(200)).body;
  const plans = async () =>
    (await get(s, `${api}/plans`).expect(200)).body as {
      id: string;
      nextDue: string;
      lastDoneOn: string | null;
      openOrderId: string | null;
    }[];
  const planOf = async (id: string) => (await plans()).find((p) => p.id === id)!;
  const orders = async (query = '') =>
    (await get(s, `${api}/orders${query}`).expect(200)).body as {
      id: string;
      kind: string;
      status: string;
    }[];

  /** Accounting, the suggested account and a warehouse holding stock. */
  const books = async () => {
    await send(s, 'post', '/v1/accounting/setup', { firstYearStart: `${YEAR}-01-01` }).expect(201);
    await send(s, 'post', `${api}/settings/suggested`).expect(200);
    const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
      code: string;
      id: string;
    }[];
    const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
    await send(s, 'put', '/v1/sales/settings', {
      revenueAccountId: acc['4101'],
      returnsAccountId: acc['4102'],
      cogsAccountId: acc['5101'],
    }).expect(200);
    const warehouse = (
      await send(s, 'post', '/v1/inventory/warehouses', {
        branchId: branch,
        code: 'MAIN',
        nameAr: 'MAIN',
        nameEn: 'MAIN',
      }).expect(201)
    ).body.id as string;
    const item = async (sku: string, more: object = {}) =>
      (
        await send(s, 'post', '/v1/inventory/items', {
          sku,
          nameAr: sku,
          nameEn: sku,
          baseUnit: 'pcs',
          ...more,
        }).expect(201)
      ).body.id as string;
    const stockIn = async (
      lines: { itemId: string; qty: string; unitCost: string; lotCode?: string }[],
    ) => {
      const id = (
        await send(s, 'post', '/v1/inventory/adjustments', {
          kind: 'adjustment',
          warehouseId: warehouse,
          date: TODAY,
          offsetAccountId: acc['3101'],
          lines,
        }).expect(201)
      ).body.id as string;
      await send(s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    };
    const balance = async (code: string) => {
      const res = await get(s, `/v1/accounting/reports/trial-balance?to=${YEAR}-12-31`).expect(200);
      const row = (res.body.rows as { code: string; closing: string }[]).find(
        (r) => r.code === code,
      );
      return Number(row?.closing ?? 0);
    };
    /** The inventory account stays equal to the stock value. */
    const matches = async () => {
      const v = (await get(s, '/v1/inventory/valuation').expect(200)).body as { total: string };
      expect((await balance('1104')).toFixed(2)).toBe(Number(v.total).toFixed(2));
    };
    const onHand = async (itemId: string) =>
      (
        (await get(s, `/v1/inventory/stock?itemId=${itemId}`).expect(200)).body as {
          qty: string;
        }[]
      )[0]?.qty ?? '0';
    const issue = (orderId: string, lines: object[], more: object = {}) =>
      send(s, 'post', `${api}/orders/${orderId}/parts`, {
        warehouseId: warehouse,
        date: TODAY,
        lines,
        ...more,
      });
    const back = (orderId: string, issueId: string, body: object = { date: TODAY }) =>
      send(s, 'post', `${api}/orders/${orderId}/parts/${issueId}/return`, body);
    return { acc, warehouse, item, stockIn, balance, matches, onHand, issue, back };
  };

  return {
    o,
    s,
    email,
    userId,
    idOf,
    branch,
    api,
    pump,
    equipment,
    report,
    plan,
    act,
    order,
    plans,
    planOf,
    orders,
    books,
  };
}

/** Lets the scheduler do its round for one company, the way the job worker would. */
async function daily(): Promise<void> {
  await asOwner("DELETE FROM jobs WHERE queue = 'maintenance.plans'");
  await app.get(MaintenanceScheduler).sweep();
  while ((await app.get(JobWorker).runOnce()) > 0);
}

/** Moves a plan's date without anyone touching the plan, as the passing of days would. */
const comeDue = (planId: string, nextDue: string) =>
  asOwner('UPDATE maint_plans SET next_due = $2 WHERE id = $1', [planId, nextDue]);

const addMonth = (date: string) =>
  nextDue({ startsOn: date, every: 1, unit: 'month', fromCompletion: true }, date, date);

describe('maintenance: equipment and orders', () => {
  it('numbers equipment and orders and keeps codes unique', async () => {
    const c = await company();
    await c.equipment({ code: 'EQ-0003' });
    await c.equipment();
    await c.equipment();
    const list = (await get(c.s, `${c.api}/equipment`).expect(200)).body as { code: string }[];
    expect(list.map((e) => e.code)).toEqual(['EQ-0001', 'EQ-0002', 'EQ-0003', 'EQ-0004']);
    const taken = await send(c.s, 'post', `${c.api}/equipment`, {
      name: 'x',
      code: 'EQ-0003',
      branchId: c.branch,
    }).expect(409);
    expect(taken.body.code).toBe('EQUIPMENT_CODE_TAKEN');
    await send(c.s, 'patch', `${c.api}/equipment/${c.pump}`, { code: 'EQ-0002' }).expect(409);

    const first = await c.order(await c.report());
    const second = await c.order(await c.report());
    expect(first.number).toMatch(new RegExp(`^MNT-.+-${YEAR}-000001$`));
    expect(second.number.endsWith('000002')).toBe(true);
  });

  it('runs an order through its life and refuses the steps that do not follow', async () => {
    const c = await company();
    const id = await c.report({ urgent: true, downFrom: hoursAgo(3), dueDate: day(-1) });
    expect(await c.order(id)).toMatchObject({
      status: 'open',
      kind: 'corrective',
      isDown: true,
      overdue: true,
      downtimeHours: '3.0',
      reportedBy: { userId: c.userId },
      can: { work: true, manage: true },
    });
    const future = { equipmentId: c.pump, title: 't', downFrom: hoursAgo(-2) };
    expect((await send(c.s, 'post', `${c.api}/orders`, future)).body.code).toBe('FUTURE_DATE');

    expect((await c.act(id, 'reopen')).body.code).toBe('ORDER_NOT_DONE');
    expect((await c.act(id, 'start', { date: day(1) })).body.code).toBe('FUTURE_DATE');
    await c.act(id, 'start', { date: TODAY }).expect(200);
    expect((await c.act(id, 'start', { date: TODAY })).body.code).toBe('ORDER_NOT_OPEN');
    expect((await c.act(id, 'finish', { date: day(-1) })).body.code).toBe('DATE_BEFORE_START');
    expect((await c.act(id, 'finish', { date: TODAY, downTo: hoursAgo(5) })).body.code).toBe(
      'DOWNTIME_INVALID',
    );
    await c
      .act(id, 'finish', { date: TODAY, workDone: 'Seal', labourCost: '50', downTo: hoursAgo(1) })
      .expect(200);
    expect(await c.order(id)).toMatchObject({
      status: 'done',
      isDown: false,
      overdue: false,
      downtimeHours: '2.0',
      finishedOn: TODAY,
      labourCost: '50',
      totalCost: '50',
    });
    for (const step of ['start', 'finish']) {
      expect((await c.act(id, step, { date: TODAY })).body.code).toBe('ORDER_NOT_OPEN');
    }
    expect((await c.act(id, 'cancel')).body.code).toBe('ORDER_NOT_OPEN');
    const patch = await send(c.s, 'patch', `${c.api}/orders/${id}`, { title: 'x' }).expect(409);
    expect(patch.body.code).toBe('ORDER_NOT_OPEN');

    await c.act(id, 'reopen').expect(200);
    expect(await c.order(id)).toMatchObject({ status: 'in_progress', finishedOn: null });

    // Finishing without a start date starts it then, and ends the breakdown now.
    const other = await c.report({ downFrom: hoursAgo(1) });
    await c.act(other, 'finish', { date: TODAY }).expect(200);
    expect(await c.order(other)).toMatchObject({ startedOn: TODAY, isDown: false });

    const third = await c.report({ downFrom: hoursAgo(1) });
    await c.act(third, 'cancel', { reason: 'false alarm' }).expect(200);
    expect(await c.order(third)).toMatchObject({
      status: 'cancelled',
      isDown: false,
      closeReason: 'false alarm',
    });
    expect((await c.act(third, 'reopen')).body.code).toBe('ORDER_NOT_DONE');

    const detail = (await get(c.s, `${c.api}/equipment/${c.pump}`).expect(200)).body;
    expect(detail.totals).toMatchObject({
      orders: 1,
      breakdowns: 2,
      labourCost: '50',
      totalCost: '50',
    });
    expect((await c.orders('?status=active')).map((o) => o.id)).toEqual([id]);
    expect((await c.orders()).map((o) => o.status)).toEqual(['in_progress', 'cancelled', 'done']);
  });

  it('keeps equipment with orders and refuses work on retired equipment', async () => {
    const c = await company();
    const path = `${c.api}/equipment/${c.pump}`;
    const id = await c.report();
    expect((await send(c.s, 'patch', path, { isActive: false })).body.code).toBe(
      'EQUIPMENT_HAS_OPEN_ORDERS',
    );
    expect((await send(c.s, 'delete', path)).body.code).toBe('EQUIPMENT_IN_USE');
    await c.act(id, 'finish', { date: TODAY }).expect(200);
    await send(c.s, 'patch', path, { isActive: false }).expect(200);
    expect(
      (await send(c.s, 'post', `${c.api}/orders`, { equipmentId: c.pump, title: 't' })).body.code,
    ).toBe('EQUIPMENT_INACTIVE');
    expect((await c.act(id, 'reopen')).body.code).toBe('EQUIPMENT_INACTIVE');

    const unused = await c.equipment();
    await c.plan({ startsOn: day(30) }, unused);
    await send(c.s, 'delete', `${c.api}/equipment/${unused}`).expect(204);
    expect(await c.plans()).toEqual([]);
  });
});

describe('maintenance: taking a device in', () => {
  const customerOf = async (c: Company) =>
    (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Client',
      }).expect(201)
    ).body.id as string;
  const intake = async (c: Company, requestId = randomUUID()) => ({
    requestId,
    customerId: await customerOf(c),
    branchId: c.branch,
    name: 'Washer',
    serialNo: 'SN-1',
    title: 'Does not spin',
  });
  const devices = async (c: Company) =>
    ((await get(c.s, `${c.api}/equipment?q=Washer`).expect(200)).body as unknown[]).length;

  it('writes the device and its order once however often the same request is sent', async () => {
    const c = await company();
    const body = await intake(c);
    // The two presses of someone who never saw the first answer, one still on its way.
    const [a, b] = await Promise.all([
      send(c.s, 'post', `${c.api}/receive`, body),
      send(c.s, 'post', `${c.api}/receive`, body),
    ]);
    const again = await send(c.s, 'post', `${c.api}/receive`, body);
    expect([a.status, b.status, again.status]).toEqual([201, 201, 201]);
    expect([b.body.id, again.body.id]).toEqual([a.body.id, a.body.id]);
    expect(await devices(c)).toBe(1);
    expect(await c.orders()).toHaveLength(1);
    expect(await c.order(a.body.id)).toMatchObject({ title: 'Does not spin', status: 'open' });
  });

  it('refuses the same request with other details and writes nothing', async () => {
    const c = await company();
    const body = await intake(c);
    await send(c.s, 'post', `${c.api}/receive`, body).expect(201);
    for (const change of [{ name: 'Fridge' }, { title: 'Noise' }, { serialNo: undefined }]) {
      const res = await send(c.s, 'post', `${c.api}/receive`, { ...body, ...change }).expect(409);
      expect(res.body.code).toBe('REQUEST_ID_REUSED');
    }
    expect(await devices(c)).toBe(1);
    expect(await c.orders()).toHaveLength(1);
    // A new request is a new device, even with the same words.
    await send(c.s, 'post', `${c.api}/receive`, { ...body, requestId: randomUUID() }).expect(201);
    expect(await devices(c)).toBe(2);
  });

  it('takes back a device already on record without adding another', async () => {
    const c = await company();
    const body = await intake(c);
    const first = await send(c.s, 'post', `${c.api}/receive`, body).expect(201);
    const { body: options } = await get(c.s, `${c.api}/options`).expect(200);
    const device = options.equipment.find(
      (e: { customerId: string | null }) => e.customerId === body.customerId,
    );
    expect(device).toMatchObject({ name: 'Washer', serialNo: 'SN-1' });
    const { name, serialNo, ...rest } = body;
    const back = { ...rest, requestId: randomUUID(), equipmentId: device.id, title: 'Leaks' };
    const second = await send(c.s, 'post', `${c.api}/receive`, back).expect(201);
    const again = await send(c.s, 'post', `${c.api}/receive`, back).expect(201);
    expect(again.body.id).toBe(second.body.id);
    expect(second.body.id).not.toBe(first.body.id);
    expect(await devices(c)).toBe(1);
    expect(await c.orders()).toHaveLength(2);
    // Either a device on record or a name for a new one, and only the customer's own.
    await send(c.s, 'post', `${c.api}/receive`, { ...back, name, serialNo }).expect(400);
    // Brought to another branch: the device and the order are that branch's now.
    const branch = (
      await send(c.s, 'post', '/v1/branches', {
        code: 'B2',
        nameAr: 'فرع',
        nameEn: 'Second',
      }).expect(201)
    ).body.id as string;
    const moved = { ...back, requestId: randomUUID(), branchId: branch };
    const third = await send(c.s, 'post', `${c.api}/receive`, moved).expect(201);
    await send(c.s, 'post', `${c.api}/receive`, moved).expect(201);
    const after = await get(c.s, `${c.api}/equipment/${device.id}`).expect(200);
    expect(after.body.branch.id).toBe(branch);
    expect((await c.order(third.body.id)).number).toContain('B2');
    const other = await send(c.s, 'post', '/v1/sales/customers', {
      code: 'C2',
      nameAr: 'آخر',
      nameEn: 'Other',
    }).expect(201);
    const { body: one } = await get(c.s, `/v1/sales/customers?id=${other.body.id}`).expect(200);
    expect(one).toMatchObject([{ code: 'C2' }]);
    await send(c.s, 'post', `${c.api}/receive`, {
      ...back,
      requestId: randomUUID(),
      customerId: other.body.id,
    }).expect(404);
    expect(await c.orders()).toHaveLength(3);
  });

  it('leaves no device behind when the order is refused, and needs both rights', async () => {
    const c = await company();
    const body = await intake(c);
    await send(c.s, 'post', `${c.api}/receive`, { ...body, dueDate: 'soon' }).expect(400);
    const clerk = await member(c.o, `clerk${seq}@maint.example.com`, ['maintenance.orders.report']);
    await send(clerk, 'post', `${c.api}/receive`, body).expect(403);
    const keeper = await member(c.o, `keeper${seq}@maint.example.com`, [
      'maintenance.equipment.manage',
    ]);
    await send(keeper, 'post', `${c.api}/receive`, body).expect(403);
    const counter = await member(c.o, `counter${seq}@maint.example.com`, [
      'maintenance.equipment.manage',
      'maintenance.orders.report',
    ]);
    await send(counter, 'post', `${c.api}/receive`, { ...body, dueDate: TODAY }).expect(403);
    expect(await devices(c)).toBe(0);
    await send(counter, 'post', `${c.api}/receive`, body).expect(201);
    // Another member does not get the answer to someone else's request.
    await send(c.s, 'post', `${c.api}/receive`, body).expect(409);
  });

  it("keeps one company's requests from another's", async () => {
    const a = await company();
    const b = await company();
    const body = await intake(a);
    await send(a.s, 'post', `${a.api}/receive`, body).expect(201);
    // Another company's branch and customer are not there for this one.
    await send(b.s, 'post', `${b.api}/receive`, body).expect(404);
    expect(await devices(b)).toBe(0);
  });
});

describe('maintenance: permissions', () => {
  it('shows reporters their own reports, lets the assignee work and hides costs', async () => {
    const c = await company();
    const reporter = await member(c.o, `reporter${seq}@maint.example.com`, [
      'maintenance.orders.report',
    ]);
    // An order can be given to a member whose role has nothing to do with maintenance.
    const tech = await member(c.o, `tech${seq}@maint.example.com`, []);
    const viewer = await member(c.o, `viewer${seq}@maint.example.com`, ['maintenance.orders.view']);
    const techId = await c.idOf(`tech${seq}@maint.example.com`);

    const theirs = await c.report({ assigneeId: techId });
    const own = (
      await send(reporter, 'post', `${c.api}/orders`, {
        equipmentId: c.pump,
        title: 'Noise',
      }).expect(201)
    ).body.id as string;

    const listed = async (s: Sess) =>
      ((await get(s, `${c.api}/orders`).expect(200)).body as { id: string }[]).map((o) => o.id);
    expect(await listed(reporter)).toEqual([own]);
    expect(await listed(tech)).toEqual([theirs]);
    expect((await get(reporter, `${c.api}/orders?mine=true`).expect(200)).body).toEqual([]);
    expect((await get(tech, `${c.api}/orders?mine=true`).expect(200)).body).toHaveLength(1);
    await send(tech, 'post', `${c.api}/orders`, { equipmentId: c.pump, title: 't' }).expect(403);
    expect((await listed(viewer)).sort()).toEqual([own, theirs].sort());
    expect((await get(reporter, `${c.api}/orders/${theirs}`).expect(404)).body.code).toBe(
      'ORDER_NOT_FOUND',
    );
    await send(reporter, 'post', `${c.api}/orders/${theirs}/start`, { date: TODAY }).expect(404);
    await send(viewer, 'post', `${c.api}/orders/${theirs}/start`, { date: TODAY }).expect(403);
    await send(reporter, 'post', `${c.api}/orders/${own}/start`, { date: TODAY }).expect(403);
    await send(reporter, 'post', `${c.api}/orders`, {
      equipmentId: c.pump,
      title: 't',
      assigneeId: techId,
    }).expect(403);
    await get(reporter, `${c.api}/equipment`).expect(403);
    const options = (await get(reporter, `${c.api}/options`).expect(200)).body;
    expect(options).toMatchObject({ people: [], warehouses: [], canUseParts: false });
    expect(options.equipment).toHaveLength(1);

    // The assignee records the work; the rest is the manager's.
    const path = `${c.api}/orders/${theirs}`;
    await send(tech, 'patch', path, { workDone: 'Tightened', vendor: 'Us' }).expect(200);
    for (const [body, permission] of [
      [{ title: 'x' }, 'maintenance.orders.manage'],
      [{ labourCost: '1' }, 'maintenance.costs.view'],
    ] as const) {
      const res = await send(tech, 'patch', path, body).expect(403);
      expect(res.body).toMatchObject({ code: 'PERMISSION_DENIED', permission });
    }
    await send(tech, 'post', `${path}/finish`, { date: TODAY, externalCost: '9' }).expect(403);
    await send(tech, 'post', `${path}/start`, { date: TODAY }).expect(200);
    await send(tech, 'post', `${path}/cancel`, {}).expect(403);
    await send(tech, 'post', `${path}/finish`, { date: TODAY }).expect(200);
    await send(tech, 'post', `${path}/reopen`, {}).expect(403);

    await c.act(theirs, 'reopen').expect(200);
    await send(c.s, 'patch', path, { labourCost: '75' }).expect(200);
    const seen = (await get(tech, path).expect(200)).body;
    expect(seen).toMatchObject({
      labourCost: null,
      externalCost: null,
      partsCost: null,
      totalCost: null,
      workDone: 'Tightened',
      can: { work: true, manage: false, parts: false },
    });
    expect((await c.order(theirs)).totalCost).toBe('75');
  });

  it('defaults the assignee to the responsible person and tells whoever is concerned', async () => {
    const c = await company();
    const tech = await member(c.o, `resp${seq}@maint.example.com`, ['maintenance.orders.report']);
    const techId = await c.idOf(`resp${seq}@maint.example.com`);
    const kinds = async (who: Sess) =>
      ((await get(who, '/v1/notifications').expect(200)).body.items as { kind: string }[])
        .map((n) => n.kind)
        .filter((k) => k.startsWith('maintenance.'));

    await send(tech, 'post', `${c.api}/orders`, { equipmentId: c.pump, title: 't' }).expect(201);
    expect(await kinds(c.s)).toEqual(['maintenance.reported']);
    await send(c.s, 'patch', `${c.api}/equipment/${c.pump}`, { responsibleId: techId }).expect(200);
    const id = await c.report();
    expect((await c.order(id)).assignee).toMatchObject({ userId: techId });
    expect(await kinds(tech)).toEqual(['maintenance.assigned']);
  });
});

describe('maintenance: spare parts', () => {
  it('issues and returns parts with entries that keep the books equal to the stock', async () => {
    const c = await company();
    const b = await c.books();
    const bolt = await b.item('BOLT');
    const oil = await b.item('OIL', { tracking: 'batch' });
    await b.stockIn([
      { itemId: bolt, qty: '10', unitCost: '3.333333' },
      { itemId: oil, qty: '5', unitCost: '4', lotCode: 'L1' },
    ]);
    const id = await c.report();

    const items = (
      await get(c.s, `${c.api}/parts-items?warehouseId=${b.warehouse}&q=oil`).expect(200)
    ).body;
    expect(items).toMatchObject([
      { sku: 'OIL', tracking: 'batch', onHand: '5', lots: [{ code: 'L1', qty: '5' }] },
    ]);

    const lines = [
      { itemId: bolt, qty: '3' },
      { itemId: oil, qty: '2', lotCode: 'L1' },
    ];
    expect((await b.issue(id, [lines[0]!, lines[0]!]).expect(400)).body.code).toBe(
      'DUPLICATE_ITEM',
    );
    expect((await b.issue(id, lines, { date: day(1) })).body.code).toBe('FUTURE_DATE');
    expect((await b.issue(id, [{ itemId: oil, qty: '1' }])).body.code).toBe('LOT_REQUIRED');
    // All or nothing: the first line is taken back with the second.
    expect((await b.issue(id, [lines[0]!, { ...lines[1]!, qty: '50' }])).body.code).toBe(
      'LOT_INSUFFICIENT',
    );
    expect((await b.issue(id, [{ itemId: bolt, qty: '99' }])).body.code).toBe('INSUFFICIENT_STOCK');
    expect(await b.onHand(bolt)).toBe('10');

    const issueId = (await b.issue(id, lines).expect(201)).body.id as string;
    expect(await b.balance('5112')).toBe(18);
    await b.matches();
    let o = await c.order(id);
    expect(o).toMatchObject({ partsCost: '18', totalCost: '18' });
    expect(o.parts).toMatchObject([{ id: issueId, cost: '18', returnedOn: null }]);
    expect(o.parts[0].lines).toHaveLength(2);
    expect(o.parts[0].entries).toHaveLength(1);
    expect((await c.act(id, 'cancel')).body.code).toBe('ORDER_HAS_PARTS');
    expect((await b.back(id, issueId, { date: day(-1) })).body.code).toBe('DATE_BEFORE_START');

    // The account changes in between: the return still empties the one that was debited.
    await send(c.s, 'put', `${c.api}/settings`, { partsAccountId: b.acc['5108'] }).expect(200);
    // Parts go back only on an open order.
    await c.act(id, 'finish', { date: TODAY }).expect(200);
    expect((await b.back(id, issueId)).body.code).toBe('ORDER_NOT_OPEN');
    await c.act(id, 'reopen').expect(200);
    await b.back(id, issueId, { date: TODAY, reason: 'unused' }).expect(200);
    expect(await b.balance('5112')).toBe(0);
    expect(await b.balance('5108')).toBe(0);
    await b.matches();
    expect(await b.onHand(bolt)).toBe('10');
    expect(await b.onHand(oil)).toBe('5');
    expect((await b.back(id, issueId)).body.code).toBe('PARTS_ALREADY_RETURNED');
    o = await c.order(id);
    expect(o).toMatchObject({ partsCost: '0', totalCost: '0' });
    expect(o.parts[0]).toMatchObject({ returnedOn: TODAY, returnReason: 'unused' });
    expect(o.parts[0].entries).toHaveLength(2);
    const [sums] = await asOwner(
      `SELECT bool_and(d = c) AS balanced, count(*)::int AS n FROM (
         SELECT sum(l.debit_base) AS d, sum(l.credit_base) AS c
           FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
          WHERE e.source_type = 'maintenance.parts'
            AND e.source_id::text IN (SELECT $1::text UNION ALL
                SELECT id::text FROM maint_part_returns WHERE issue_id::text = $1::text)
          GROUP BY e.id) x`,
      [issueId],
      c.o.companyId,
    );
    expect(sums).toEqual({ balanced: true, n: 2 });
    await c.act(id, 'cancel').expect(200);
    expect((await b.issue(id, lines)).body.code).toBe('ORDER_NOT_OPEN');
  });

  it('issues the parts once however often the same request is sent', async () => {
    const c = await company();
    const books = await c.books();
    const bolt = await books.item('BOLT');
    await books.stockIn([{ itemId: bolt, qty: '10', unitCost: '5' }]);
    const orderId = await c.report();
    const body = {
      requestId: randomUUID(),
      warehouseId: books.warehouse,
      date: TODAY,
      lines: [{ itemId: bolt, qty: '3' }],
    };
    const path = `${c.api}/orders/${orderId}/parts`;
    const [a, b] = await Promise.all([
      send(c.s, 'post', path, body),
      send(c.s, 'post', path, body),
    ]);
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    const other = await send(c.s, 'post', path, {
      ...body,
      lines: [{ itemId: bolt, qty: '4' }],
    }).expect(409);
    expect(other.body.code).toBe('PARTS_REQUEST_REUSED');
    await send(c.s, 'post', `${c.api}/orders/${await c.report()}/parts`, body).expect(409);
    // Closed since: the answer of the first send still stands.
    await c.act(orderId, 'start', { date: TODAY }).expect(200);
    await c.act(orderId, 'finish', { date: TODAY }).expect(200);
    await send(c.s, 'post', path, body).expect(201);
    expect((await c.order(orderId)).parts).toHaveLength(1);
    const stock = (await get(c.s, `/v1/inventory/stock?itemId=${bolt}`).expect(200)).body as {
      qty: string;
    }[];
    expect(stock.map((s) => s.qty)).toEqual(['7']);
  });

  it('adds a new part once however often the same request is sent', async () => {
    const c = await company();
    const body = { requestId: randomUUID(), nameAr: 'فلتر', nameEn: 'Filter', baseUnit: 'pcs' };
    const post = (more: object) =>
      send(c.s, 'post', '/v1/inventory/items', { ...body, sku: 'P-0001', ...more });
    const [a, b] = await Promise.all([post({}), post({})]);
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    // The retry takes the next free code, and still gets the item it made.
    expect((await post({ sku: 'P-0002' }).expect(201)).body).toMatchObject({
      id: a.body.id,
      sku: 'P-0001',
      replayed: true,
    });
    await post({ nameAr: 'سير' }).expect(409);
    const items = (await get(c.s, '/v1/inventory/items?q=P-').expect(200)).body as unknown[];
    expect(items).toHaveLength(1);
  });

  it('needs the account, both apps, the permission and sight of the order', async () => {
    const c = await company();
    const b = await c.books();
    const bolt = await b.item('BOLT');
    await b.stockIn([{ itemId: bolt, qty: '1', unitCost: '1' }]);
    const id = await c.report();
    const line = [{ itemId: bolt, qty: '1' }];
    const keeper = await member(c.o, `keeper${seq}@maint.example.com`, [
      'maintenance.orders.report',
      'maintenance.parts.issue',
    ]);
    await send(keeper, 'post', `${c.api}/orders/${id}/parts`, {
      warehouseId: b.warehouse,
      date: TODAY,
      lines: line,
    }).expect(404);

    await send(c.s, 'put', `${c.api}/settings`, { partsAccountId: null }).expect(200);
    expect((await b.issue(id, line)).body.code).toBe('MAINT_ACCOUNT_MISSING');
    expect(
      (await send(c.s, 'put', `${c.api}/settings`, { partsAccountId: b.acc['1102'] })).body.code,
    ).toBe('ACCOUNT_INVALID');

    await send(c.s, 'put', '/v1/subscription/modules', {
      modules: ['maintenance', 'accounting'],
    }).expect(200);
    const res = await b.issue(id, line).expect(409);
    expect(res.body).toMatchObject({ code: 'MODULE_REQUIRED', module: 'inventory' });
    expect((await c.order(id)).can.parts).toBe(false);
    expect((await get(c.s, `${c.api}/options`).expect(200)).body.canUseParts).toBe(false);
    // The rest of maintenance works on its own.
    await c.act(id, 'finish', { date: TODAY }).expect(200);
  });
});

describe('maintenance: periodic plans', () => {
  it('raises an order as soon as one is due, with its lead time, and never two', async () => {
    const c = await company();
    const notYet = await c.plan({ startsOn: day(6), leadDays: 5 });
    expect(await c.orders()).toEqual([]);
    await send(c.s, 'patch', `${c.api}/plans/${notYet}`, { leadDays: 6 }).expect(200);
    const id = (await c.planOf(notYet)).openOrderId!;
    expect(await c.order(id)).toMatchObject({
      kind: 'preventive',
      title: 'Grease',
      planDue: day(6),
      dueDate: day(6),
      plan: { id: notYet },
      reportedBy: { userId: c.userId },
    });
    await send(c.s, 'patch', `${c.api}/plans/${notYet}`, { title: 'Oil' }).expect(200);
    await daily();
    expect(await c.orders()).toHaveLength(1);
    expect((await send(c.s, 'post', `${c.api}/plans/${notYet}/order`)).body.code).toBe(
      'PLAN_HAS_OPEN_ORDER',
    );
    expect((await send(c.s, 'delete', `${c.api}/plans/${notYet}`)).body.code).toBe('PLAN_IN_USE');
  });

  it('raises what comes due from the daily job', async () => {
    const c = await company();
    const id = await c.plan({ startsOn: day(40) });
    await daily();
    expect(await c.orders()).toEqual([]);
    await comeDue(id, TODAY);
    await daily();
    await daily();
    expect(await c.orders()).toMatchObject([{ kind: 'preventive', status: 'open' }]);
  });

  it('moves a plan on from the day it was done, or along its own calendar', async () => {
    const c = await company();
    const sliding = await c.plan({ startsOn: day(-10) });
    const fixed = await c.plan({ startsOn: day(-10), fromCompletion: false });
    for (const id of [sliding, fixed]) {
      const orderId = (await c.planOf(id)).openOrderId!;
      await c.act(orderId, 'finish', { date: TODAY }).expect(200);
    }
    expect(await c.planOf(sliding)).toMatchObject({
      nextDue: addMonth(TODAY),
      lastDoneOn: TODAY,
    });
    expect(await c.planOf(fixed)).toMatchObject({ nextDue: addMonth(day(-10)), lastDoneOn: TODAY });

    // A new spacing counts from the last time it was done.
    await send(c.s, 'patch', `${c.api}/plans/${sliding}`, { every: 10, unit: 'day' }).expect(200);
    expect((await c.planOf(sliding)).nextDue).toBe(day(10));
    // Sending the same start again moves nothing.
    await send(c.s, 'patch', `${c.api}/plans/${sliding}`, { startsOn: day(-10) }).expect(200);
    expect((await c.planOf(sliding)).nextDue).toBe(day(10));
    await send(c.s, 'patch', `${c.api}/plans/${sliding}`, { startsOn: day(20) }).expect(200);
    expect((await c.planOf(sliding)).nextDue).toBe(day(20));
  });

  it('skips the occurrence of a cancelled order without calling it done', async () => {
    const c = await company();
    const sliding = await c.plan({ startsOn: day(-70) });
    const fixed = await c.plan({ startsOn: day(3), leadDays: 3, fromCompletion: false });
    for (const id of [sliding, fixed]) {
      await c.act((await c.planOf(id)).openOrderId!, 'cancel').expect(200);
    }
    expect(await c.planOf(sliding)).toMatchObject({ nextDue: addMonth(TODAY), lastDoneOn: null });
    expect(await c.planOf(fixed)).toMatchObject({ nextDue: addMonth(day(3)), lastDoneOn: null });
  });

  it('refuses to reopen beside a newer order, and leaves the calendar alone after one', async () => {
    const c = await company();
    const id = await c.plan();
    const first = (await c.planOf(id)).openOrderId!;
    await c.act(first, 'finish', { date: TODAY }).expect(200);
    const second = (await send(c.s, 'post', `${c.api}/plans/${id}/order`).expect(201)).body.id;
    expect((await c.act(first, 'reopen')).body.code).toBe('PLAN_HAS_OPEN_ORDER');
    await c.act(second, 'finish', { date: TODAY }).expect(200);
    const after = await c.planOf(id);
    await c.act(first, 'reopen').expect(200);
    await comeDue(id, day(50));
    await c.act(first, 'finish', { date: TODAY }).expect(200);
    expect(await c.planOf(id)).toMatchObject({ nextDue: day(50), lastDoneOn: after.lastDoneOn });
  });

  it('raises nothing for retired equipment, and catches up when it returns', async () => {
    const c = await company();
    const path = `${c.api}/equipment/${c.pump}`;
    await send(c.s, 'patch', path, { isActive: false }).expect(200);
    const id = await c.plan();
    await daily();
    expect(await c.orders()).toEqual([]);
    expect((await send(c.s, 'post', `${c.api}/plans/${id}/order`)).body.code).toBe(
      'EQUIPMENT_INACTIVE',
    );
    await send(c.s, 'patch', path, { isActive: true }).expect(200);
    expect(await c.orders()).toHaveLength(1);

    const off = await c.plan({ startsOn: day(40) });
    await send(c.s, 'patch', `${c.api}/plans/${off}`, { isActive: false }).expect(200);
    expect((await send(c.s, 'post', `${c.api}/plans/${off}/order`)).body.code).toBe(
      'PLAN_INACTIVE',
    );
  });

  it('raises nothing once the subscription ends or the app is off', async () => {
    const lapsed = await company();
    const switched = await company();
    const a = await lapsed.plan({ startsOn: day(40) });
    const b = await switched.plan({ startsOn: day(40) });
    await asOwner(
      "UPDATE subscriptions SET trial_ends_at = now() - interval '30 days' WHERE tenant_id = $1",
      [lapsed.o.companyId],
    );
    await send(switched.s, 'put', '/v1/subscription/modules', {
      modules: ['accounting'],
    }).expect(200);
    await comeDue(a, TODAY);
    await comeDue(b, TODAY);
    await daily();
    const [row] = await asOwner(
      `SELECT count(*)::int AS n FROM maint_plans p
        WHERE p.tenant_id = ANY($1) AND EXISTS (
          SELECT 1 FROM jobs j WHERE j.tenant_id = p.tenant_id AND j.queue = 'maintenance.plans')`,
      [[lapsed.o.companyId, switched.o.companyId]],
    );
    // Both were looked at, and both left alone.
    expect(row).toEqual({ n: 2 });
    expect(await lapsed.orders()).toEqual([]);
    await get(switched.s, `${switched.api}/orders`).expect(403);
    await send(switched.s, 'put', '/v1/subscription/modules', {
      modules: ['maintenance'],
    }).expect(200);
    expect(await switched.orders()).toEqual([]);
  });
});

describe('maintenance: tenant isolation', () => {
  it("never lets one company reach another's records by id", async () => {
    const a = await company();
    const b = await company();
    const books = await a.books();
    const other = await b.books();
    const bolt = await books.item('BOLT');
    await books.stockIn([{ itemId: bolt, qty: '2', unitCost: '1' }]);
    const orderId = await a.report();
    const issueId = (await books.issue(orderId, [{ itemId: bolt, qty: '1' }]).expect(201)).body.id;
    const planId = await a.plan({ startsOn: day(40) });

    const cases: ['get' | 'post' | 'patch' | 'delete', string, object?][] = [
      ['get', `equipment/${a.pump}`],
      ['patch', `equipment/${a.pump}`, { name: 'x' }],
      ['delete', `equipment/${a.pump}`],
      ['patch', `plans/${planId}`, { title: 'x' }],
      ['delete', `plans/${planId}`],
      ['post', `plans/${planId}/order`],
      [
        'post',
        'plans',
        { equipmentId: a.pump, title: 't', every: 1, unit: 'day', startsOn: TODAY },
      ],
      ['post', 'orders', { equipmentId: a.pump, title: 't' }],
      ['get', `orders/${orderId}`],
      ['patch', `orders/${orderId}`, { title: 'x' }],
      ['post', `orders/${orderId}/start`, { date: TODAY }],
      ['post', `orders/${orderId}/finish`, { date: TODAY }],
      ['post', `orders/${orderId}/cancel`, {}],
      ['post', `orders/${orderId}/reopen`, {}],
      [
        'post',
        `orders/${orderId}/parts`,
        { warehouseId: other.warehouse, date: TODAY, lines: [{ itemId: bolt, qty: '1' }] },
      ],
      ['post', `orders/${orderId}/parts/${issueId}/return`, { date: TODAY }],
      ['get', `parts-items?warehouseId=${books.warehouse}`],
    ];
    for (const [method, path, body] of cases) {
      const res =
        method === 'get'
          ? await get(b.s, `${b.api}/${path}`)
          : await send(b.s, method, `${b.api}/${path}`, body);
      expect([path, res.status]).toEqual([path, 404]);
    }
    // Nor borrow them for its own records.
    const own = await b.report();
    await send(b.s, 'post', `${b.api}/orders/${own}/parts/${issueId}/return`, {
      date: TODAY,
    }).expect(404);
    await send(b.s, 'patch', `${b.api}/orders/${own}`, { assigneeId: a.userId }).expect(400);
    await send(b.s, 'post', `${b.api}/equipment`, { name: 'x', branchId: a.branch }).expect(404);
    expect(await b.orders()).toHaveLength(1);
    expect((await get(b.s, `${b.api}/equipment`).expect(200)).body).toHaveLength(1);
    expect((await get(b.s, `${b.api}/plans`).expect(200)).body).toEqual([]);
    expect((await a.order(orderId)).status).toBe('open');
  });
});

describe("customers' equipment", () => {
  it('takes part of the parts back and bills the customer without issuing stock again', async () => {
    const c = await company();
    const books = await c.books();
    const bolt = await books.item('BOLT', { salePrice: '30' });
    const work = await books.item('WORK', { isStocked: false });
    await books.stockIn([{ itemId: bolt, qty: '10', unitCost: '10' }]);
    const customer = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Client',
      }).expect(201)
    ).body.id as string;
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const theirs = await c.equipment({ customerId: customer });
    const orderId = await c.report({}, theirs);
    await books.issue(orderId, [{ itemId: bolt, qty: '4' }]).expect(201);
    const issueId = (await c.order(orderId)).parts[0].id as string;

    const part = { date: TODAY, lines: [{ lineNo: 1, qty: '1' }] };
    await books.back(orderId, issueId, part).expect(200);
    const over = await books.back(orderId, issueId, {
      date: TODAY,
      lines: [{ lineNo: 1, qty: '4' }],
    });
    expect(over.body.code).toBe('RETURN_EXCEEDS_ISSUE');
    let order = await c.order(orderId);
    expect(order.parts[0]).toMatchObject({ returnedOn: null, lines: [{ returnedQty: '1' }] });
    expect(Number(order.partsCost)).toBe(30);
    expect(await books.balance('5112')).toBe(30);
    await books.matches();

    const bill = {
      date: TODAY,
      warehouseId: books.warehouse,
      itemId: work,
      taxCodeId: tax,
      charges: [{ description: 'أجور', amount: '100' }],
    };
    const early = await c.act(orderId, 'invoice', bill).expect(409);
    expect(early.body.code).toBe('ORDER_NOT_DONE');
    await c.act(orderId, 'finish', { date: TODAY }).expect(200);
    const made = await c.act(orderId, 'invoice', bill).expect(201);
    expect((await c.act(orderId, 'invoice', bill).expect(409)).body.code).toBe('ORDER_INVOICED');
    expect((await c.act(orderId, 'reopen').expect(409)).body.code).toBe('ORDER_INVOICED');
    await send(c.s, 'post', `/v1/sales/invoices/${made.body.id}/post`).expect(200);
    // 3 bolts at 30 and 100 of labour, plus tax; the stock left only once.
    const doc = (await get(c.s, `/v1/sales/invoices/${made.body.id}`).expect(200)).body;
    expect(Number(doc.total)).toBe(218.5);
    expect(Number(await books.onHand(bolt))).toBe(7);
    await books.matches();

    // The rest comes back on a second order; the whole issue then reads as returned.
    const second = await c.report({}, theirs);
    await books.issue(second, [{ itemId: bolt, qty: '2' }]).expect(201);
    const other = (await c.order(second)).parts[0].id as string;
    await books.back(second, other, part).expect(200);
    await books.back(second, other).expect(200);
    order = await c.order(second);
    expect(order.parts[0].returnedOn).toBe(TODAY);
    expect(Number(order.partsCost)).toBe(0);
    await books.matches();
  });

  it('bills a part at its price with the tax inside', async () => {
    const c = await company();
    const books = await c.books();
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const bolt = await books.item('BOLT', { salePriceGross: '10', saleTaxCodeId: tax });
    const nut = await books.item('NUT', { salePrice: '1' });
    const work = await books.item('WORK', { isStocked: false });
    await books.stockIn([
      { itemId: bolt, qty: '5', unitCost: '1' },
      { itemId: nut, qty: '5', unitCost: '1' },
    ]);
    const customer = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Client',
      }).expect(201)
    ).body.id as string;
    const theirs = await c.equipment({ customerId: customer });
    const orderId = await c.report({}, theirs);
    await books
      .issue(orderId, [
        { itemId: bolt, qty: '3' },
        { itemId: nut, qty: '1' },
      ])
      .expect(201);
    expect((await c.order(orderId)).parts[0].lines).toMatchObject([
      { salePriceGross: '10' },
      { salePriceGross: null },
    ]);
    await c.act(orderId, 'finish', { date: TODAY }).expect(200);
    const made = await c
      .act(orderId, 'invoice', {
        date: TODAY,
        warehouseId: books.warehouse,
        itemId: work,
        taxCodeId: tax,
        parts: [{ itemId: nut, unitPrice: '2', priceIncludesTax: true }],
        charges: [
          { description: 'أجور', amount: '100' },
          { description: 'كشف', amount: '23', priceIncludesTax: true },
        ],
      })
      .expect(201);
    const doc = (await get(c.s, `/v1/sales/invoices/${made.body.id}`).expect(200)).body;
    // 3 x 10.00 and 1 x 2.00 with the tax inside, 100 of labour before it and 23 with it inside.
    expect(doc.total).toBe('170');
  });

  it('lists finished orders still to be billed and works out what each one earned', async () => {
    const c = await company();
    const books = await c.books();
    const work = await books.item('WORK', { isStocked: false });
    const customer = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Client',
      }).expect(201)
    ).body.id as string;
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const theirs = await c.equipment({ customerId: customer });
    const own = await c.report({});
    const billed = await c.report({}, theirs);
    const waiting = await c.report({}, theirs);
    await c.act(own, 'finish', { date: TODAY }).expect(200);
    await c.act(billed, 'finish', { date: TODAY, externalCost: '25' }).expect(200);
    await c.act(waiting, 'finish', { date: TODAY, labourCost: '10' }).expect(200);
    const unbilled = async () =>
      ((await c.orders('?status=done&unbilled=true')) as { id: string }[]).map((o) => o.id);
    const made = await c.act(billed, 'invoice', {
      date: TODAY,
      warehouseId: books.warehouse,
      itemId: work,
      taxCodeId: tax,
      charges: [{ description: 'أجور', amount: '100' }],
    });
    expect(made.status).toBe(201);
    // The company's own equipment is never billed; a draft already covers its order.
    expect(await unbilled()).toEqual([waiting]);
    const profit = async () => (await get(c.s, '/v1/maintenance/profit').expect(200)).body;
    // A draft is not income yet.
    expect((await profit()).notBilled).toBe(2);
    await send(c.s, 'post', `/v1/sales/invoices/${made.body.id}/post`).expect(200);
    const report = await profit();
    expect(report.notBilled).toBe(1);
    expect(Number(report.totals.revenue)).toBe(100);
    expect(Number(report.totals.cost)).toBe(25);
    expect(Number(report.totals.profit)).toBe(75);
    const row = report.rows.find((r: { id: string }) => r.id === billed);
    expect(Number(row.profit)).toBe(75);
    // A debit note adds to what the order earned.
    const note = await send(c.s, 'post', '/v1/sales/invoices', {
      customerId: customer,
      warehouseId: books.warehouse,
      date: TODAY,
      lines: [{ itemId: work, taxCodeId: tax, qty: '1', unitPrice: '20' }],
      correction: { invoiceId: made.body.id, reason: 'فرق سعر' },
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/invoices/${note.body.id}/post`).expect(200);
    expect(Number((await profit()).totals.profit)).toBe(95);
    // Costs are not for whoever may not see them.
    const clerk = await member(c.o, `clerk${billed.slice(-6)}@maint.example.com`, [
      'maintenance.orders.view',
    ]);
    await get(clerk, '/v1/maintenance/profit').expect(403);
  });
});
