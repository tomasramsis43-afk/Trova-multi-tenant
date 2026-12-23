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
  const o = await ownerOf(`sale${seq}@pay.example.com`, `Pay Co ${seq}`);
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

describe('supplier payments', () => {
  it('pays invoices in part, keeps the rest as an advance, and reverses', async () => {
    const c = await setup();
    const inv = await c.draft(c.invoice('P-1'));
    await send(c.s, 'post', `/v1/purchases/invoices/${inv}/post`).expect(200);
    const body = {
      requestId: '0d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f',
      supplierId: c.supplier,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-11',
      amount: '100',
      allocations: [{ invoiceId: inv, amount: '40' }],
    };
    const paid = await send(c.s, 'post', '/v1/purchases/payments', body).expect(201);
    expect(paid.body.number).toMatch(/^PAY-/);
    const again = await send(c.s, 'post', '/v1/purchases/payments', body).expect(201);
    expect(again.body.id).toBe(paid.body.id);

    const open = () =>
      get(c.s, `/v1/purchases/payments/open-invoices?supplierId=${c.supplier}`).expect(200);
    expect((await open()).body).toMatchObject([{ id: inv, open: '17.5' }]);
    const over = await send(c.s, 'post', `/v1/purchases/payments/${paid.body.id}/allocations`, {
      allocations: [{ invoiceId: inv, amount: '17.5' }],
    });
    expect(over.body.code).toBe('ALREADY_ALLOCATED');

    await send(c.s, 'post', `/v1/purchases/payments/${paid.body.id}/reverse`, {
      date: '2027-01-12',
      reason: 'wrong account',
    }).expect(200);
    expect((await open()).body).toMatchObject([{ id: inv, open: '57.5' }]);
    expect(Number(await closing(c, '1101'))).toBe(0);

    // The bounced payment leaves the debt its own age: 10 January, not 12.
    const aging = (
      await get(c.s, '/v1/accounting/reports/aging?party=supplier&asOf=2027-02-11').expect(200)
    ).body;
    expect(aging.rows).toMatchObject([{ buckets: ['0.00', '57.50', '0.00', '0.00'] }]);
  });

  it('books nothing until an approval policy lets the payment through', async () => {
    const c = await setup();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'payer_approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const email = `approver${seq}@pay.example.com`;
    await send(c.s, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
    const token = tokenFromLastMail(email);
    const approver = await signUpAndIn(email);
    await send(approver, 'post', '/v1/invitations/accept', { token }).expect(200);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'payments.payment',
      name: 'payments',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);

    const inv = await c.draft(c.invoice('P-2'));
    await send(c.s, 'post', `/v1/purchases/invoices/${inv}/post`).expect(200);
    const body = (requestId: string) => ({
      requestId,
      supplierId: c.supplier,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-11',
      amount: '57.5',
      allocations: [{ invoiceId: inv, amount: '57.5' }],
    });
    const open = async () =>
      (await get(c.s, `/v1/purchases/payments/open-invoices?supplierId=${c.supplier}`).expect(200))
        .body as { open: string }[];
    const pending = async () =>
      (await get(c.s, '/v1/purchases/payments/pending').expect(200)).body as { id: string }[];
    const inbox = async () =>
      (await get(approver, '/v1/approvals/inbox').expect(200)).body as { id: string }[];

    const first = body('1d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f');
    const sent = await send(c.s, 'post', '/v1/purchases/payments', first).expect(201);
    expect(sent.body).toMatchObject({ status: 'pending_approval', number: null });
    const again = await send(c.s, 'post', '/v1/purchases/payments', first).expect(201);
    expect(again.body.id).toBe(sent.body.id);
    expect(await pending()).toHaveLength(1);
    expect(await open()).toMatchObject([{ open: '57.5' }]);
    expect(Number(await closing(c, '1101'))).toBe(0);

    // The approver holds no purchases permission, yet sees what they are letting through.
    const seen = await get(approver, `/v1/purchases/payments/pending/${sent.body.id}`).expect(200);
    expect(seen.body).toMatchObject({ supplierName: 'مورد', amount: '57.5' });
    expect(seen.body.allocations).toHaveLength(1);
    await get(approver, '/v1/purchases/payments/pending').expect(403);
    // A closed or unopened period is refused at once, not to the approver.
    const early = { ...body('3d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f'), date: '2026-01-01' };
    const refused = await send(c.s, 'post', '/v1/purchases/payments', {
      ...early,
      allocations: [],
    }).expect(409);
    expect(refused.body.code).toBe('NO_FISCAL_PERIOD');

    const request = (await inbox())[0]!.id;
    await send(approver, 'post', `/v1/approvals/requests/${request}/reject`, {
      comment: 'not yet',
    }).expect(200);
    expect(await pending()).toHaveLength(0);
    expect(await open()).toMatchObject([{ open: '57.5' }]);
    const reused = await send(c.s, 'post', '/v1/purchases/payments', first).expect(409);
    expect(reused.body.code).toBe('PAYMENT_REQUEST_CLOSED');

    // Who asked can take it back.
    const dropped = body('4d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f');
    await send(c.s, 'post', '/v1/purchases/payments', dropped).expect(201);
    const [row] = (await get(c.s, '/v1/purchases/payments/pending').expect(200)).body;
    expect(row.mine).toBe(true);
    await send(c.s, 'post', `/v1/approvals/requests/${row.approvalRequestId}/cancel`, {}).expect(
      204,
    );
    expect(await pending()).toHaveLength(0);

    const second = body('2d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f');
    await send(c.s, 'post', '/v1/purchases/payments', second).expect(201);
    const next = (await inbox())[0]!.id;
    await send(approver, 'post', `/v1/approvals/requests/${next}/approve`, {}).expect(200);
    expect(await pending()).toHaveLength(0);
    expect(await open()).toEqual([]);
    expect(Number(await closing(c, '1101'))).toBe(-57.5);
    const list = (await get(c.s, '/v1/purchases/payments').expect(200)).body;
    expect(list).toHaveLength(1);
  });
});
