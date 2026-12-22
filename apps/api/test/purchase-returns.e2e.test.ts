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
  const o = await ownerOf(`sale${seq}@ret.example.com`, `Return Co ${seq}`);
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
  const invoice = (supplierRef: string, qty = '10', unitPrice = '5') => ({
    supplierId: supplier,
    supplierRef,
    warehouseId: c.wh,
    date: '2027-01-10',
    lines: [{ itemId: c.itemA, qty, unitPrice, taxCodeId: tax }],
  });
  const draft = async (body: object) =>
    (await send(s, 'post', '/v1/purchases/invoices', body).expect(201)).body.id as string;
  return { ...c, s, supplier, tax, invoice, draft };
}

async function closing(c: { o: Co['o'] }, code: string): Promise<string> {
  const res = await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return row?.closing ?? '0.00';
}

describe('purchase returns', () => {
  it('takes stock back, reduces what is owed, and cannot exceed what was bought', async () => {
    const c = await setup();
    const inv = await c.draft(c.invoice('T-1', '10', '5'));
    await send(c.s, 'post', `/v1/purchases/invoices/${inv}/post`).expect(200);
    // A dearer second purchase moves the average cost to 7.5.
    const second = await c.draft(c.invoice('T-2', '10', '10'));
    await send(c.s, 'post', `/v1/purchases/invoices/${second}/post`).expect(200);

    const body = (qty: string) => ({
      invoiceId: inv,
      date: '2027-01-12',
      reason: 'damaged',
      lines: [{ invoiceLineNo: 1, qty }],
    });
    const over = await send(c.s, 'post', '/v1/purchases/returns', body('11')).expect(409);
    expect(over.body.code).toBe('RETURN_EXCEEDS_PURCHASED');
    const id = (await send(c.s, 'post', '/v1/purchases/returns', body('4')).expect(201)).body.id;
    const posted = await send(c.s, 'post', `/v1/purchases/returns/${id}/post`).expect(200);
    expect(posted.body.number).toMatch(/^PRET-/);

    const stock = await get(c.s, `/v1/inventory/stock?itemId=${c.itemA}`).expect(200);
    expect(Number(stock.body[0].qty)).toBe(16);
    // 150 bought, 4 left at the average of 7.5.
    expect(Number(await closing(c, '1104'))).toBe(120);
    const open = await get(
      c.s,
      `/v1/purchases/payments/open-invoices?supplierId=${c.supplier}`,
    ).expect(200);
    expect(open.body.find((r: { id: string }) => r.id === inv).open).toBe('34.5');
    await send(c.s, 'delete', `/v1/purchases/returns/${id}`).expect(409);
  });

  it('waits for approval: approved posts, rejected and withdrawn move nothing', async () => {
    const c = await setup();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const approver = await join(c.s, 'pret-approver@example.com', roleId);
    const inv = await c.draft(c.invoice('T-9', '10', '5'));
    await send(c.s, 'post', `/v1/purchases/invoices/${inv}/post`).expect(200);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'purchases.return',
      name: 'All returns',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);

    const body = {
      invoiceId: inv,
      date: '2027-01-12',
      reason: 'damaged',
      lines: [{ invoiceLineNo: 1, qty: '4' }],
    };
    const submit = async () => {
      const id = (await send(c.s, 'post', '/v1/purchases/returns', body).expect(201)).body
        .id as string;
      const res = await send(c.s, 'post', `/v1/purchases/returns/${id}/post`).expect(200);
      expect(res.body.status).toBe('pending_approval');
      return { id, requestId: res.body.requestId as string };
    };
    const status = async (id: string) =>
      (await get(c.s, `/v1/purchases/returns/${id}`).expect(200)).body.status;
    const decide = (s: Sess, requestId: string, action: string, note = {}, code = 200) =>
      send(s, 'post', `/v1/approvals/requests/${requestId}/${action}`, note).expect(code);

    const withdrawn = await submit();
    await send(c.s, 'put', `/v1/purchases/returns/${withdrawn.id}`, body).expect(409);
    await decide(c.s, withdrawn.requestId, 'cancel', {}, 204);
    expect(await status(withdrawn.id)).toBe('draft');

    const refused = await submit();
    await decide(approver, refused.requestId, 'reject', { comment: 'no' });
    expect(await status(refused.id)).toBe('rejected');
    expect(Number(await closing(c, '1104'))).toBe(50);

    const good = await submit();
    await decide(approver, good.requestId, 'approve');
    expect(await status(good.id)).toBe('posted');
    expect(Number(await closing(c, '1104'))).toBe(30);
  });
});
