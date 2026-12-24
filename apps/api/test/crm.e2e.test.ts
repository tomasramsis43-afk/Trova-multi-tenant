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

const LEADS = '/v1/crm/leads';
const missing = '00000000-0000-7000-8000-000000000000';

async function lead(s: Sess, body: object = {}): Promise<string> {
  return (await send(s, 'post', LEADS, { title: 'توريد أثاث', ...body }).expect(201)).body.id;
}
const one = async (s: Sess, id: string) => (await get(s, `${LEADS}/${id}`).expect(200)).body;
const code = async (r: request.Test, status: number) => (await r.expect(status)).body.code;
const stagesOf = async (s: Sess) =>
  (await get(s, '/v1/crm/stages').expect(200)).body as { id: string; name: string }[];
const idOf = async (s: Sess) => (await get(s, '/v1/me').expect(200)).body.user.id as string;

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

/** What a quote needs: a warehouse, a service item and a tax code. */
async function selling(s: Sess) {
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const branchId = (await get(s, '/v1/branches').expect(200)).body[0].id as string;
  const mk = async (path: string, body: object) =>
    (await send(s, 'post', path, body).expect(201)).body.id as string;
  const names = { nameAr: 'اسم', nameEn: 'Name' };
  const warehouseId = await mk('/v1/inventory/warehouses', { branchId, code: 'MAIN', ...names });
  const itemId = await mk('/v1/inventory/items', { sku: 'A', baseUnit: 'pcs', ...names });
  const tax = { code: 'S15', rate: '15', category: 'S', ...names };
  const taxCodeId = await mk('/v1/sales/tax-codes', tax);
  return (customerId: string, extra: object = {}) => ({
    customerId,
    warehouseId,
    date: '2027-01-10',
    lines: [{ itemId, qty: '2', unitPrice: '50', taxCodeId }],
    ...extra,
  });
}

describe('stages', () => {
  it('starts with the usual ones, once, and lets the company change them', async () => {
    const { s } = await ownerOf('stage@example.com', 'Stage Co');
    const [a, b] = await Promise.all([stagesOf(s), stagesOf(s)]);
    expect(a.map((x) => x.name)).toEqual(['جديد', 'تم التواصل', 'مؤهل', 'عرض سعر', 'تفاوض']);
    expect(b).toEqual(a);

    const added = (await send(s, 'post', '/v1/crm/stages', { name: 'زيارة' }).expect(201)).body.id;
    await send(s, 'patch', `/v1/crm/stages/${added}`, { name: 'معاينة' }).expect(200);
    const ids = [added, ...a.map((x) => x.id)];
    await send(s, 'put', '/v1/crm/stages/order', { ids }).expect(200);
    expect((await stagesOf(s)).map((x) => x.id)).toEqual(ids);
    const short = send(s, 'put', '/v1/crm/stages/order', { ids: ids.slice(1) });
    expect(await code(short, 409)).toBe('STAGES_CHANGED');
  });

  it('is only removed once what it holds, open or closed, has somewhere to go', async () => {
    const { s } = await ownerOf('stage2@example.com', 'Stage Two');
    const [first, second, ...rest] = await stagesOf(s);
    const id = await lead(s);
    await send(s, 'post', `${LEADS}/${id}/close`, { status: 'won' }).expect(200);
    const path = `/v1/crm/stages/${first!.id}`;
    expect(await code(send(s, 'delete', path), 409)).toBe('STAGE_IN_USE');
    await send(s, 'delete', `${path}?moveTo=${first!.id}`).expect(400);
    await send(s, 'delete', `${path}?moveTo=${second!.id}`).expect(204);
    expect((await one(s, id)).stageId).toBe(second!.id);
    for (const r of rest) await send(s, 'delete', `/v1/crm/stages/${r.id}`).expect(204);
    expect(await code(send(s, 'delete', `/v1/crm/stages/${second!.id}`), 409)).toBe('LAST_STAGE');
  });
});

describe('opportunities', () => {
  it('move through stages, are totalled, closed and reopened', async () => {
    const { s } = await ownerOf('lead@example.com', 'Lead Co');
    const [first, second] = await stagesOf(s);
    const id = await lead(s, { expectedValue: '1500.50', phone: '0500000001' });
    await lead(s, { title: 'صيانة', expectedValue: '100' });
    await lead(s, { title: 'بدون قيمة' });
    await send(s, 'patch', `${LEADS}/${id}`, { stageId: second!.id }).expect(200);
    const list = (await get(s, LEADS).expect(200)).body;
    expect(list.rows).toHaveLength(3);
    expect(list.totals).toContainEqual({ stageId: second!.id, count: 1, value: '1500.5' });
    expect(list.totals).toContainEqual({ stageId: first!.id, count: 2, value: '100' });
    const capped = (await get(s, `${LEADS}?limit=1`).expect(200)).body;
    expect(capped.rows).toHaveLength(1);
    expect(capped.totals).toEqual(expect.arrayContaining(list.totals));
    expect((await get(s, `${LEADS}?q=0500000001`).expect(200)).body.rows).toHaveLength(1);

    const close = `${LEADS}/${id}/close`;
    await send(s, 'post', close, { status: 'lost' }).expect(400);
    await send(s, 'post', close, { status: 'lost', reason: 'السعر' }).expect(200);
    expect(await code(send(s, 'post', close, { status: 'won' }), 409)).toBe('LEAD_CLOSED');
    expect(await code(send(s, 'patch', `${LEADS}/${id}`, { title: 'x' }), 409)).toBe('LEAD_CLOSED');
    expect((await get(s, `${LEADS}?status=lost`).expect(200)).body.rows).toMatchObject([
      { id, lostReason: 'السعر' },
    ]);
    await send(s, 'post', `${LEADS}/${id}/reopen`).expect(200);
    expect(await one(s, id)).toMatchObject({ status: 'open', lostReason: null, closedAt: null });
    await send(s, 'delete', `${LEADS}/${id}`).expect(204);
    await get(s, `${LEADS}/${id}`).expect(404);
  });

  it('refuses bad input', async () => {
    const { s } = await ownerOf('bad@example.com', 'Bad Co');
    const id = await lead(s);
    for (const body of [{}, { title: ' ' }, { title: 'x', expectedValue: '-1' }]) {
      await send(s, 'post', LEADS, body).expect(400);
    }
    await send(s, 'patch', `${LEADS}/${id}`, {}).expect(400);
    await send(s, 'patch', `${LEADS}/${id}`, { status: 'won' }).expect(400);
    const owner = send(s, 'patch', `${LEADS}/${id}`, { ownerId: missing });
    expect(await code(owner, 400)).toBe('LEAD_OWNER_NOT_FOUND');
    const stage = send(s, 'patch', `${LEADS}/${id}`, { stageId: missing });
    expect(await code(stage, 400)).toBe('STAGE_NOT_FOUND');
  });

  it('stay inside the company', async () => {
    const a = (await ownerOf('iso-a@example.com', 'Iso A')).s;
    const b = (await ownerOf('iso-b@example.com', 'Iso B')).s;
    const id = await lead(a);
    const call = { kind: 'call', summary: 'اتصال', dueDate: '2027-02-01' };
    const act = (await send(a, 'post', `${LEADS}/${id}/activities`, call).expect(201)).body.id;
    const [stageA] = await stagesOf(a);

    expect((await get(b, LEADS).expect(200)).body).toEqual({ rows: [], totals: [] });
    expect((await get(b, '/v1/crm/activities').expect(200)).body).toEqual([]);
    await get(b, `${LEADS}/${id}`).expect(404);
    await send(b, 'patch', `${LEADS}/${id}`, { title: 'x' }).expect(404);
    await send(b, 'post', `${LEADS}/${id}/close`, { status: 'won' }).expect(404);
    await send(b, 'delete', `${LEADS}/${id}`).expect(404);
    await send(b, 'post', `${LEADS}/${id}/activities`, call).expect(404);
    await send(b, 'patch', `/v1/crm/activities/${act}`, { done: true }).expect(404);
    await send(b, 'delete', `/v1/crm/activities/${act}`).expect(404);
    await send(b, 'patch', `/v1/crm/stages/${stageA!.id}`, { name: 'x' }).expect(404);
    await send(b, 'post', LEADS, { title: 'x', stageId: stageA!.id }).expect(400);
    const mine = await lead(b);
    await send(b, 'patch', `${LEADS}/${mine}`, { stageId: stageA!.id }).expect(400);
    await send(b, 'patch', `${LEADS}/${mine}`, { ownerId: await idOf(a) }).expect(400);
    const customer = { code: 'C1', nameAr: 'عميل', nameEn: 'Customer' };
    const theirs = (await send(a, 'post', '/v1/sales/customers', customer).expect(201)).body.id;
    await send(b, 'put', `${LEADS}/${mine}/customer`, { customerId: theirs }).expect(400);
    await send(b, 'post', LEADS, { title: 'x', customerId: theirs }).expect(400);
  });

  it('follow permissions and the module switch', async () => {
    const { s } = await ownerOf('perm@example.com', 'Perm Co');
    const id = await lead(s);
    const all = ['crm.leads.view', 'crm.leads.view_all'];
    const viewer = await member(s, 'viewer@example.com', all);
    const rep = await member(s, 'rep@example.com', [...all, 'crm.leads.manage']);
    const outsider = await member(s, 'outsider@example.com', ['sales.customers.view']);
    await get(outsider, LEADS).expect(403);
    await get(viewer, `${LEADS}/${id}`).expect(200);
    await send(viewer, 'post', LEADS, { title: 'x' }).expect(403);
    await send(viewer, 'patch', `${LEADS}/${id}`, { title: 'x' }).expect(403);
    await send(rep, 'patch', `${LEADS}/${id}`, { title: 'x' }).expect(200);
    await send(rep, 'post', '/v1/crm/stages', { name: 'x' }).expect(403);

    // Making or picking a customer takes the sales permissions too.
    const body = { code: 'C1', nameAr: 'عميل', nameEn: 'Customer' };
    await send(rep, 'post', `${LEADS}/${id}/customer`, body).expect(403);
    const customerId = (await send(s, 'post', '/v1/sales/customers', body).expect(201)).body.id;
    await send(rep, 'put', `${LEADS}/${id}/customer`, { customerId }).expect(403);
    await send(rep, 'post', LEADS, { title: 'x', customerId }).expect(403);

    await send(s, 'put', '/v1/subscription/modules', { modules: ['crm'] }).expect(200);
    const off = send(s, 'post', `${LEADS}/${id}/customer`, { ...body, code: 'C2' });
    expect(await code(off, 403)).toBe('MODULE_DISABLED');
    await get(s, LEADS).expect(200);
    await send(s, 'put', '/v1/subscription/modules', { modules: ['sales'] }).expect(200);
    expect(await code(get(s, LEADS), 403)).toBe('MODULE_DISABLED');
  });
});

describe('from opportunity to sale', () => {
  it('becomes a customer, gets a quote, and is won when the quote is accepted', async () => {
    const { s } = await ownerOf('win@example.com', 'Win Co');
    const quote = await selling(s);
    const id = await lead(s);
    const other = (
      await send(s, 'post', '/v1/sales/customers', {
        code: 'C0',
        nameAr: 'آخر',
        nameEn: 'Other',
      }).expect(201)
    ).body.id as string;
    const early = send(s, 'post', '/v1/sales/quotes', quote(other, { leadId: id }));
    expect(await code(early, 400)).toBe('LEAD_NEEDS_CUSTOMER');

    const body = { code: 'C1', nameAr: 'عميل', nameEn: 'Customer' };
    const customer = (await send(s, 'post', `${LEADS}/${id}/customer`, body).expect(201)).body.id;
    const taken = send(s, 'post', `${LEADS}/${id}/customer`, body);
    expect(await code(taken, 409)).toBe('CUSTOMER_CODE_TAKEN');
    const wrong = send(s, 'post', '/v1/sales/quotes', quote(other, { leadId: id }));
    expect(await code(wrong, 409)).toBe('LEAD_CUSTOMER_MISMATCH');
    const order = send(s, 'post', '/v1/sales/orders', quote(customer, { leadId: id }));
    expect(await code(order, 400)).toBe('LEAD_NEEDS_A_QUOTE');

    const seller = await member(s, 'seller@example.com', ['sales.invoices.create']);
    const blind = send(seller, 'post', '/v1/sales/quotes', quote(customer, { leadId: id }));
    expect((await blind.expect(403)).body.permission).toBe('crm.leads.view');
    const q = (
      await send(s, 'post', '/v1/sales/quotes', quote(customer, { leadId: id })).expect(201)
    ).body.id as string;
    expect(await one(s, id)).toMatchObject({
      customer: { id: customer, code: 'C1' },
      quotes: [{ id: q, status: 'draft', total: '115' }],
    });
    // The link holds: the draft keeps it, and neither side can change customer or vanish.
    await send(s, 'put', `/v1/sales/quotes/${q}`, quote(customer)).expect(200);
    expect((await get(s, `/v1/sales/quotes/${q}`).expect(200)).body.leadId).toBe(id);
    const swap = send(s, 'put', `/v1/sales/quotes/${q}`, quote(other));
    expect(await code(swap, 409)).toBe('LEAD_CUSTOMER_MISMATCH');
    const relink = send(s, 'put', `${LEADS}/${id}/customer`, { customerId: other });
    expect(await code(relink, 409)).toBe('LEAD_HAS_QUOTES');
    expect(await code(send(s, 'delete', `${LEADS}/${id}`), 409)).toBe('LEAD_HAS_QUOTES');

    await send(s, 'post', `/v1/sales/quotes/${q}/confirm`).expect(200);
    expect((await one(s, id)).status).toBe('open');
    await send(s, 'post', `/v1/sales/quotes/${q}/convert`, { date: '2027-01-11' }).expect(201);
    const won = await one(s, id);
    expect(won).toMatchObject({ status: 'won', quotes: [{ status: 'converted' }] });
    const late = send(s, 'post', '/v1/sales/quotes', quote(customer, { leadId: id }));
    expect(await code(late, 409)).toBe('LEAD_CLOSED');
  });

  it('leaves a lost opportunity lost when an old quote is accepted', async () => {
    const { s } = await ownerOf('lost@example.com', 'Lost Co');
    const quote = await selling(s);
    const body = { code: 'C1', nameAr: 'عميل', nameEn: 'Customer' };
    const customerId = (await send(s, 'post', '/v1/sales/customers', body).expect(201)).body.id;
    const id = await lead(s, { customerId });
    const q = (
      await send(s, 'post', '/v1/sales/quotes', quote(customerId, { leadId: id })).expect(201)
    ).body.id;
    await send(s, 'post', `/v1/sales/quotes/${q}/confirm`).expect(200);
    await send(s, 'post', `${LEADS}/${id}/close`, { status: 'lost', reason: 'x' }).expect(200);
    await send(s, 'post', `/v1/sales/quotes/${q}/convert`, { date: '2027-01-11' }).expect(201);
    expect((await one(s, id)).status).toBe('lost');
  });
});

describe('follow-ups', () => {
  const notices = async (s: Sess, kind: string) =>
    (
      (await get(s, '/v1/notifications?limit=50').expect(200)).body.items as {
        kind: string;
        link: string;
      }[]
    ).filter((n) => n.kind === kind);

  it('are listed by day until done, and only for open opportunities', async () => {
    const { s } = await ownerOf('todo@example.com', 'Todo Co');
    const id = await lead(s);
    const path = `${LEADS}/${id}/activities`;
    const add = async (body: object) =>
      (await send(s, 'post', path, { summary: 'x', ...body }).expect(201)).body.id as string;
    const later = await add({ kind: 'meeting', dueDate: '2027-03-01' });
    const sooner = await add({ kind: 'call', dueDate: '2027-02-01' });
    const note = await add({ kind: 'note' });
    await send(s, 'post', path, { kind: 'call', summary: 'x' }).expect(400);
    await send(s, 'post', path, { kind: 'call', summary: 'x', dueDate: '2027-02-31' }).expect(400);
    await send(s, 'patch', `/v1/crm/activities/${note}`, { done: false }).expect(400);

    const open = async (q = '') =>
      ((await get(s, `/v1/crm/activities${q}`).expect(200)).body as { id: string }[]).map(
        (a) => a.id,
      );
    expect(await open()).toEqual([sooner, later]);
    expect((await get(s, LEADS).expect(200)).body.rows[0].next).toEqual({
      kind: 'call',
      dueDate: '2027-02-01',
    });
    await send(s, 'patch', `/v1/crm/activities/${sooner}`, { done: true }).expect(200);
    expect(await open('?mine=true')).toEqual([later]);
    await send(s, 'patch', `${LEADS}/${id}`, { ownerId: null }).expect(200);
    expect(await open('?mine=true')).toEqual([later]);
    await send(s, 'post', `${LEADS}/${id}/close`, { status: 'won' }).expect(200);
    expect(await open()).toEqual([]);
    await send(s, 'post', path, { kind: 'call', summary: 'x', dueDate: '2027-02-01' }).expect(409);
    await send(s, 'post', path, { kind: 'note', summary: 'شكر' }).expect(201);
  });

  it('remind whoever is in charge that morning, unless it was moved or done', async () => {
    const { s, companyId } = await ownerOf('remind@example.com', 'Remind Co');
    const rep = await member(s, 'rep2@example.com', ['crm.leads.view', 'crm.leads.manage']);
    const id = await lead(s, { ownerId: await idOf(rep) });
    expect(await notices(rep, 'crm.assigned')).toMatchObject([{ link: `/crm/${id}` }]);
    const path = `${LEADS}/${id}/activities`;
    const add = async (dueDate: string) =>
      (await send(s, 'post', path, { kind: 'call', summary: 'x', dueDate }).expect(201)).body
        .id as string;
    const kept = await add('2030-02-01');
    const moved = await add('2030-02-01');
    const done = await add('2030-02-01');
    await add('2020-01-01');
    await send(s, 'patch', `/v1/crm/activities/${moved}`, { dueDate: '2030-02-05' }).expect(200);
    await send(s, 'patch', `/v1/crm/activities/${done}`, { done: true }).expect(200);

    const admin = new pg.Client({ connectionString: ADMIN_URL.replace(/\/[^/]*$/, `/${db.name}`) });
    await admin.connect();
    try {
      const jobs = await admin.query(
        `SELECT run_at, payload FROM jobs WHERE queue = 'crm.follow_up' AND tenant_id = $1 ORDER BY run_at`,
        [companyId],
      );
      // Eight in Riyadh is five in UTC. The one already overdue has no reminder.
      expect(jobs.rows.map((r) => r.run_at.toISOString())).toEqual([
        '2030-02-01T05:00:00.000Z',
        '2030-02-01T05:00:00.000Z',
        '2030-02-01T05:00:00.000Z',
        '2030-02-05T05:00:00.000Z',
      ]);
      expect(jobs.rows.map((r) => r.payload.activityId)).toContain(kept);
      await admin.query(
        `UPDATE jobs SET run_at = now() WHERE queue = 'crm.follow_up' AND payload->>'dueDate' = '2030-02-01'`,
      );
    } finally {
      await admin.end();
    }
    await app.get(JobWorker).runOnce(50);
    expect(await notices(rep, 'crm.follow_up')).toMatchObject([{ link: `/crm/${id}` }]);
    expect(await notices(s, 'crm.follow_up')).toEqual([]);
  });
});
