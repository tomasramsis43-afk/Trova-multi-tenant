import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { JobWorker } from '../src/jobs/worker.service.js';
import { RecurringService } from '../src/recurring/recurring.service.js';
import { RecurringScheduler } from '../src/recurring/scheduler.js';
import { dueDate, firstIndex, MAX_STEPS } from '../src/recurring/schedule.js';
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

const FUTURE = '2099-01-31';
let seq = 0;

const scheduler = () => app.get(RecurringService);

async function company() {
  seq += 1;
  const o = await ownerOf(`owner${seq}@rec.example.com`, `Rec Co ${seq}`);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2026-01-01' }).expect(201);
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
  const lines = (amount = '100') => [
    { accountId: pick('expense'), debit: amount },
    { accountId: acc['1101']!, credit: amount },
  ];
  const journal = (startDate: string, extra: object = {}) => ({
    name: 'إيجار',
    frequency: 'monthly',
    startDate,
    payload: { branchId: branch, memo: 'إيجار', lines: lines() },
    ...extra,
  });
  const expense = (startDate: string, extra: object = {}) => ({
    name: 'كهرباء',
    frequency: 'monthly',
    startDate,
    payload: {
      branchId: branch,
      payee: 'شركة الكهرباء',
      cashAccountId: acc['1101'],
      expenseAccountId: pick('expense'),
      total: '75.10',
    },
    ...extra,
  });
  const template = async (kind: string, id: string, who: Sess = s) =>
    (await get(who, `/v1/recurring/${kind}/${id}`).expect(200)).body as {
      nextDue: string | null;
      paused: boolean;
      lastError: string | null;
      occurrences: { id: string; dueDate: string; status: string; docId: string | null }[];
    };
  const entries = async () =>
    (await get(s, '/v1/accounting/journal?limit=200').expect(200)).body as {
      id: string;
      status: string;
      date: string;
    }[];
  const run = () => scheduler().runDue(o.companyId);
  const control = accounts.find((a) => a.controlKind)!.id;
  return {
    o,
    s,
    acc,
    control,
    pick,
    branch,
    made,
    lines,
    journal,
    expense,
    template,
    entries,
    run,
  };
}
type Co = Awaited<ReturnType<typeof company>>;

async function member(c: Co, permissions: string[], branchId?: string) {
  seq += 1;
  const roleId = await c.made('/v1/roles', {
    key: `r${seq}`,
    nameAr: 'دور',
    nameEn: 'Role',
    permissions,
  });
  const email = `member${seq}@rec.example.com`;
  await send(c.s, 'post', '/v1/invitations', {
    email,
    roleId,
    ...(branchId ? { scopeType: 'branch', scopeId: branchId } : { scopeType: 'tenant' }),
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  await send(s, 'post', '/v1/session/company', { companyId: c.o.companyId }).expect(200);
  const members = (await get(c.s, '/v1/members').expect(200)).body as {
    id: string;
    email: string;
  }[];
  return { s, roleId, memberId: members.find((m) => m.email === email)!.id };
}

/** A warehouse, an item sold without stock, a customer and a zero tax code. */
async function selling(c: Co, branchId = c.branch, code = 'MAIN') {
  seq += 1;
  const warehouseId = await c.made('/v1/inventory/warehouses', {
    branchId,
    code,
    nameAr: code,
    nameEn: code,
  });
  const itemId = await c.made('/v1/inventory/items', {
    sku: `S${seq}`,
    nameAr: 'خدمة',
    nameEn: 'Service',
    baseUnit: 'pcs',
    isStocked: false,
  });
  const taxCodeId = await c.made('/v1/sales/tax-codes', {
    code: `Z${seq}`,
    nameAr: 'صفرية',
    nameEn: 'Zero',
    rate: '0',
    category: 'Z',
  });
  const customerId = await c.made('/v1/sales/customers', {
    code: `C${seq}`,
    nameAr: 'عميل',
    nameEn: 'Customer',
    paymentTermsDays: 30,
  });
  const template = (startDate: string) => ({
    name: 'اشتراك',
    frequency: 'monthly',
    startDate,
    payload: { customerId, warehouseId, lines: [{ itemId, qty: '2', unitPrice: '50', taxCodeId }] },
  });
  return { warehouseId, itemId, taxCodeId, customerId, template };
}

describe('due dates', () => {
  it('clamps a month end without drifting', () => {
    const at = (s: string, f: Parameters<typeof dueDate>[1], n: number) =>
      Array.from({ length: n }, (_, k) => dueDate(s, f, k));
    expect(at('2027-01-31', 'monthly', 4)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
    expect(at('2027-11-30', 'quarterly', 3)).toEqual(['2027-11-30', '2028-02-29', '2028-05-30']);
    expect(at('2028-02-29', 'yearly', 2)).toEqual(['2028-02-29', '2029-02-28']);
    expect(at('2027-12-27', 'weekly', 2)).toEqual(['2027-12-27', '2028-01-03']);
  });

  it('gives up rather than walking forever', () => {
    expect(() => firstIndex('2027-01-01', 'weekly', () => false)).toThrow(RangeError);
  });
});

describe('recurring documents', () => {
  it('catches up a few at a time, each date once, as drafts only', async () => {
    const c = await company();
    const { s } = c;
    const id = await c.made(
      '/v1/recurring/journal-entries',
      c.journal('2026-01-31', { endDate: '2026-05-31' }),
    );
    // Two servers looking at the same moment.
    await Promise.all([c.run(), c.run()]);
    let t = await c.template('journal-entries', id);
    expect(t.occurrences.length).toBeGreaterThanOrEqual(3);
    await c.run();
    await c.run();
    t = await c.template('journal-entries', id);
    expect(t.occurrences.map((o) => o.dueDate).sort()).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
      '2026-05-31',
    ]);
    expect(t.nextDue).toBeNull();
    const all = await c.entries();
    expect(all).toHaveLength(5);
    expect(new Set(all.map((e) => e.status))).toEqual(new Set(['draft']));
    const notices = (await get(s, '/v1/notifications').expect(200)).body;
    expect(JSON.stringify(notices)).toContain('recurring.due');
    // A draft posts by the normal route.
    await send(s, 'post', `/v1/accounting/journal/${all[0]!.id}/post`).expect(200);
  });

  it('queues the look through the job worker', async () => {
    const c = await company();
    await c.made('/v1/recurring/journal-entries', c.journal('2026-12-01'));
    expect(await app.get(RecurringScheduler).sweep()).toBeGreaterThan(0);
    while ((await app.get(JobWorker).runOnce(50)) > 0);
    expect(await c.entries()).toHaveLength(1);
  });

  it('does nothing while paused and does not make up the paused dates', async () => {
    const c = await company();
    const id = await c.made('/v1/recurring/journal-entries', c.journal('2026-01-15'));
    await send(c.s, 'post', `/v1/recurring/journal-entries/${id}/pause`).expect(200);
    await c.run();
    expect(await c.entries()).toHaveLength(0);
    await send(c.s, 'post', `/v1/recurring/journal-entries/${id}/resume`).expect(200);
    const t = await c.template('journal-entries', id);
    expect(t.paused).toBe(false);
    expect(t.nextDue! >= new Date().toISOString().slice(0, 10)).toBe(true);
    expect(t.nextDue!.slice(8)).toBe('15');
  });

  it('generates or skips the date on screen once', async () => {
    const c = await company();
    const id = await c.made('/v1/recurring/journal-entries', c.journal(FUTURE));
    const url = `/v1/recurring/journal-entries/${id}`;
    await send(c.s, 'post', `${url}/generate`, { dueDate: FUTURE }).expect(200);
    const again = await send(c.s, 'post', `${url}/generate`, { dueDate: FUTURE }).expect(409);
    expect(again.body.code).toBe('OCCURRENCE_ALREADY_HANDLED');
    await send(c.s, 'post', `${url}/skip`, { dueDate: '2099-02-28' }).expect(200);
    const t = await c.template('journal-entries', id);
    expect(t.nextDue).toBe('2099-03-31');
    expect(t.occurrences.map((o) => o.status)).toEqual(['skipped', 'created']);
    // A new calendar starts after what was handled.
    await send(c.s, 'put', url, c.journal('2099-01-01')).expect(200);
    expect((await c.template('journal-entries', id)).nextDue).toBe('2099-03-01');
  });

  it('keeps an expense waiting until it is confirmed, and shows it in the cash timeline', async () => {
    const c = await company();
    const today = new Date().toISOString().slice(0, 10);
    const id = await c.made('/v1/recurring/expenses', c.expense(today));
    const timeline = async () =>
      (
        await get(c.s, `/v1/accounting/reports/cash-timeline?date=${today}`).expect(200)
      ).body.upcoming.filter((e: { kind: string }) => e.kind === 'recurring_due') as {
        date: string;
        amount: string;
        count: number;
      }[];
    expect((await timeline())[0]).toMatchObject({ date: today, amount: '-75.10', count: 1 });
    await c.run();
    expect(await c.entries()).toHaveLength(0);
    const [o] = (await c.template('expenses', id)).occurrences;
    expect(o).toMatchObject({ status: 'pending', docId: null });
    // Still expected: nothing has been paid.
    expect((await timeline())[0]).toMatchObject({ date: today, amount: '-75.10' });
    const url = `/v1/recurring/expenses/${id}/occurrences/${o!.id}/confirm`;
    const [listed] = (await get(c.s, '/v1/recurring/expenses').expect(200)).body;
    const version = listed.version as number;
    // The normal path refuses what it would refuse by hand.
    const early = await send(c.s, 'post', url, { version, date: '2020-01-01' });
    expect(early.status).toBeGreaterThanOrEqual(400);
    const done = await send(c.s, 'post', url, { version }).expect(200);
    expect(done.body.number).toBeTruthy();
    await send(c.s, 'post', url, { version }).expect(409);
    expect(await c.entries()).toHaveLength(1);
    expect((await timeline()).map((e) => e.date)).not.toContain(today);
    const source = await get(c.s, `/v1/recurring/expenses/source/${done.body.entryId}`).expect(200);
    expect(source.body.payload).toMatchObject({ payee: 'شركة الكهرباء', total: '75.1' });
  });

  it('makes an invoice draft, and keeps the failure of one on the template', async () => {
    const c = await company();
    const sale = await selling(c);
    const id = await c.made('/v1/recurring/sales-invoices', sale.template('2026-12-01'));
    const change = (isActive: boolean) =>
      send(c.s, 'patch', `/v1/sales/customers/${sale.customerId}`, { isActive }).expect(200);
    await change(false);
    await c.run();
    let t = await c.template('sales-invoices', id);
    expect(t).toMatchObject({ lastError: 'CUSTOMER_NOT_FOUND', nextDue: '2026-12-01' });
    expect(t.occurrences).toHaveLength(0);
    await change(true);
    await c.run();
    t = await c.template('sales-invoices', id);
    expect(t.lastError).toBeNull();
    const doc = await get(c.s, `/v1/sales/invoices/${t.occurrences[0]!.docId}`).expect(200);
    expect(doc.body).toMatchObject({ status: 'draft', total: '100', date: '2026-12-01' });
    const source = await get(c.s, `/v1/recurring/sales-invoices/source/${doc.body.id}`).expect(200);
    await send(c.s, 'post', '/v1/recurring/sales-invoices', {
      ...sale.template(FUTURE),
      payload: source.body.payload,
    }).expect(201);
  });

  it('repeats a price with the tax inside as it was typed', async () => {
    const c = await company();
    const sale = await selling(c);
    const taxCodeId = await c.made('/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    });
    const line = {
      itemId: sale.itemId,
      taxCodeId,
      qty: '3',
      unitPrice: '10',
      discount: '0.99',
      priceIncludesTax: true,
    };
    const base = sale.template(FUTURE);
    const doc = await c.made('/v1/sales/invoices', {
      customerId: sale.customerId,
      warehouseId: sale.warehouseId,
      date: '2026-12-01',
      lines: [line],
    });
    const source = await get(c.s, `/v1/recurring/sales-invoices/source/${doc}`).expect(200);
    expect(source.body.payload.lines[0]).toMatchObject({
      unitPrice: '10',
      discount: '0.99',
      priceIncludesTax: true,
    });
    const id = await c.made('/v1/recurring/sales-invoices', {
      ...base,
      startDate: '2026-12-01',
      payload: source.body.payload,
    });
    await c.run();
    const t = await c.template('sales-invoices', id);
    const made = await get(c.s, `/v1/sales/invoices/${t.occurrences[0]!.docId}`).expect(200);
    expect(made.body.total).toBe('29.01');
  });

  it('refuses a template that could not become a document', async () => {
    const c = await company();
    const refused = async (payload: object, code: string, status = 400) => {
      const res = await send(c.s, 'post', '/v1/recurring/journal-entries', {
        ...c.journal(FUTURE),
        payload: { branchId: c.branch, ...payload },
      });
      expect([res.status, res.body.code]).toEqual([status, code]);
    };
    const [dr, cr] = c.lines();
    await refused({ lines: [dr, { ...cr, credit: '99' }] }, 'ENTRY_UNBALANCED');
    await refused({ lines: [{ ...dr, accountId: randomUUID() }, cr] }, 'ACCOUNT_NOT_FOUND');
    await refused({ lines: [{ ...dr, accountId: c.control }, cr] }, 'CONTROL_ACCOUNT', 403);
    await refused({ lines: [dr] }, 'RECURRING_TEMPLATE_INVALID');
    const ended = await send(c.s, 'post', '/v1/recurring/journal-entries', {
      ...c.journal(FUTURE),
      endDate: '2098-01-01',
    }).expect(400);
    expect(ended.body.code).toBe('RECURRING_END_BEFORE_START');
  });

  it('asks for the permissions of the document, when saved and when generated', async () => {
    const c = await company();
    const clerk = await member(c, ['accounting.journal.view', 'accounting.journal.create']);
    await send(clerk.s, 'post', '/v1/recurring/expenses', c.expense(FUTURE)).expect(403);
    await send(clerk.s, 'post', '/v1/recurring/sales-invoices', {
      ...c.journal(FUTURE),
    }).expect(403);
    const made = await send(
      clerk.s,
      'post',
      '/v1/recurring/journal-entries',
      c.journal('2026-12-01'),
    );
    expect(made.status).toBe(201);
    // Their role goes before the date comes.
    const viewer = await c.made('/v1/roles', {
      key: 'viewer_only',
      nameAr: 'مطالع',
      nameEn: 'Viewer',
      permissions: ['accounting.journal.view'],
    });
    await send(c.s, 'put', `/v1/members/${clerk.memberId}/roles`, {
      roles: [{ roleId: viewer, scopeType: 'tenant' }],
    }).expect(200);
    await c.run();
    const t = await c.template('journal-entries', made.body.id);
    expect(t.lastError).toBe('RECURRING_OWNER_NOT_ALLOWED');
    const told = (await get(c.s, '/v1/notifications').expect(200)).body;
    expect(JSON.stringify(told)).toContain('recurring.failed');
    expect(await c.entries()).toHaveLength(0);
  });

  it('keeps a branch user inside their branch', async () => {
    const c = await company();
    const other = await c.made('/v1/branches', { code: 'B2', nameAr: 'ثان', nameEn: 'Second' });
    const here = await selling(c);
    const there = await selling(c, other, 'TWO');
    const seller = await member(c, ['sales.invoices.view', 'sales.invoices.create'], c.branch);
    const url = '/v1/recurring/sales-invoices';
    const out = await send(seller.s, 'post', url, there.template(FUTURE)).expect(400);
    expect(out.body.code).toBe('WAREHOUSE_NOT_FOUND');
    await send(seller.s, 'post', url, here.template(FUTURE)).expect(201);
    const theirs = await c.made(url, there.template(FUTURE));
    expect((await get(seller.s, url).expect(200)).body).toHaveLength(1);
    await get(seller.s, `${url}/${theirs}`).expect(404);
    await send(seller.s, 'post', `${url}/${theirs}/generate`, { dueDate: FUTURE }).expect(404);
    await send(seller.s, 'put', `${url}/${theirs}`, here.template(FUTURE)).expect(404);
    await send(seller.s, 'post', `${url}/${theirs}/skip`, { dueDate: FUTURE }).expect(404);
    await send(seller.s, 'post', `${url}/${theirs}/pause`).expect(404);
    await send(seller.s, 'post', `${url}/${theirs}/resume`).expect(404);
    await send(seller.s, 'delete', `${url}/${theirs}`).expect(404);
    const invoice = await c.made('/v1/sales/invoices', {
      ...there.template(FUTURE).payload,
      date: '2026-12-01',
    });
    await get(seller.s, `${url}/source/${invoice}`).expect(404);
  });

  it('keeps companies apart', async () => {
    const a = await company();
    const b = await company();
    const id = await a.made('/v1/recurring/journal-entries', a.journal(FUTURE));
    await get(b.s, `/v1/recurring/journal-entries/${id}`).expect(404);
    await send(b.s, 'delete', `/v1/recurring/journal-entries/${id}`).expect(404);
    expect((await get(b.s, '/v1/recurring/journal-entries').expect(200)).body).toEqual([]);
    const theirs = await send(b.s, 'post', '/v1/recurring/journal-entries', a.journal(FUTURE));
    expect(theirs.status).toBe(400);
  });

  it('does not make a template from a foreign-currency entry', async () => {
    const c = await company();
    const [dr, cr] = c.lines();
    const usd = { currency: 'USD', fxRate: '3.75' };
    const id = await c.made('/v1/accounting/journal', {
      date: '2026-12-01',
      branchId: c.branch,
      lines: [
        { ...dr, ...usd },
        { ...cr, ...usd },
      ],
    });
    const res = await get(c.s, `/v1/recurring/journal-entries/source/${id}`).expect(409);
    expect(res.body.code).toBe('RECURRING_SOURCE_UNSUPPORTED');
  });

  it('refuses to confirm a template saved since it was read, or to delete it while pending', async () => {
    const c = await company();
    const today = new Date().toISOString().slice(0, 10);
    const id = await c.made('/v1/recurring/expenses', c.expense(today));
    await c.run();
    const url = `/v1/recurring/expenses/${id}`;
    const version = async () =>
      (await get(c.s, '/v1/recurring/expenses').expect(200)).body[0].version as number;
    const seen = await version();
    const changed = c.expense(today);
    changed.payload.total = '900';
    await send(c.s, 'put', url, changed).expect(200);
    expect(await version()).toBe(seen + 1);
    const [o] = (await c.template('expenses', id)).occurrences;
    const confirm = `${url}/occurrences/${o!.id}/confirm`;
    const stale = await send(c.s, 'post', confirm, { version: seen }).expect(409);
    expect(stale.body.code).toBe('RECURRING_TEMPLATE_CHANGED');
    await send(c.s, 'post', confirm, {}).expect(400);
    expect(await c.entries()).toHaveLength(0);
    const kept = await send(c.s, 'delete', url).expect(409);
    expect(kept.body.code).toBe('RECURRING_HAS_PENDING');
    await send(c.s, 'post', confirm, { version: seen + 1 }).expect(200);
    await send(c.s, 'delete', url).expect(204);
  });

  it('bounds the dates of a template and the walk over them', async () => {
    const c = await company();
    const url = '/v1/recurring/journal-entries';
    for (const body of [
      c.journal('2020-01-01'),
      c.journal('2101-01-01'),
      c.journal(FUTURE, { endDate: '9999-12-31' }),
    ]) {
      const res = await send(c.s, 'post', url, body).expect(400);
      expect(res.body.code).toBe('RECURRING_DATE_OUT_OF_RANGE');
    }
    const id = await c.made(url, c.journal(FUTURE));
    await send(c.s, 'put', `${url}/${id}`, c.journal('2020-01-01')).expect(400);
    await c.made('/v1/recurring/expenses', c.expense(FUTURE, { frequency: 'weekly' }));
    const timeline = await get(c.s, '/v1/accounting/reports/cash-timeline?date=9000-01-01').expect(
      200,
    );
    const due = (timeline.body.upcoming as { kind: string; count: number }[]).filter(
      (e) => e.kind === 'recurring_due',
    );
    expect(due.reduce((n, e) => n + e.count, 0)).toBe(MAX_STEPS);
  });

  it('never makes paused dates, even after the frequency changes', async () => {
    const c = await company();
    const url = '/v1/recurring/journal-entries';
    const id = await c.made(url, c.journal('2026-01-15'));
    await send(c.s, 'post', `${url}/${id}/pause`).expect(200);
    await send(c.s, 'post', `${url}/${id}/resume`).expect(200);
    await send(c.s, 'put', `${url}/${id}`, c.journal('2026-01-15', { frequency: 'weekly' })).expect(
      200,
    );
    const t = await c.template('journal-entries', id);
    expect(t.nextDue! >= new Date().toISOString().slice(0, 10)).toBe(true);
    await c.run();
    expect((await c.entries()).every((e) => e.date >= new Date().toISOString().slice(0, 10))).toBe(
      true,
    );
  });
});
