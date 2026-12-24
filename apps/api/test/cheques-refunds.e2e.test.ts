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

async function join(
  o: Sess,
  email: string,
  roleId: string,
  scope: object = { scopeType: 'tenant' },
): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, ...scope }).expect(201);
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
  const o = await ownerOf(`sale${seq}@cheques.example.com`, `Cheque Co ${seq}`);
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

async function closing(c: { o: Co['o'] }, code: string): Promise<string> {
  const res = await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return row?.closing ?? '0.00';
}

const chq = { number: 'CH-1', bankName: 'Bank', dueDate: '2027-03-01' };

async function posted(c: Awaited<ReturnType<typeof setup>>, qty = '4') {
  const id = await c.draft(c.invoice(qty));
  await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
  return id;
}

const openOf = async (c: Awaited<ReturnType<typeof setup>>) =>
  (await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200)).body;

const receipt = (c: Awaited<ReturnType<typeof setup>>, amount: string, more: object) => ({
  requestId: randomUUID(),
  customerId: c.customer,
  branchId: c.branch,
  date: '2027-01-11',
  amount,
  ...more,
});

describe('cheques', () => {
  it('holds a customer cheque off the cash until it clears, and bounces it', async () => {
    const c = await setup();
    const inv = await posted(c);
    const allocations = [{ invoiceId: inv, amount: '92' }];
    const one = (
      await send(
        c.s,
        'post',
        '/v1/sales/receipts',
        receipt(c, '92', { cheque: chq, allocations }),
      ).expect(201)
    ).body.id;
    expect(await openOf(c)).toEqual([]);
    expect(await closing(c, '1110')).toBe('92.00');
    const timeline = (
      await get(c.s, '/v1/accounting/reports/cash-timeline?date=2027-02-20').expect(200)
    ).body;
    expect(timeline.balance).toBe('0.00');
    expect(timeline.upcoming).toMatchObject([{ kind: 'cheque_in', amount: '92.00' }]);

    await send(c.s, 'post', `/v1/sales/receipts/${one}/clear`, {
      date: '2027-03-02',
      accountId: c.acc['1102'],
    }).expect(200);
    expect(await closing(c, '1110')).toBe('0.00');
    expect(await closing(c, '1102')).toBe('92.00');
    const bounce = { date: '2027-03-03', reason: 'Bounced' };
    const refused = await send(c.s, 'post', `/v1/sales/receipts/${one}/reverse`, bounce);
    expect(refused.body.code).toBe('CHEQUE_CLEARED');

    const second = await posted(c, '2');
    const two = (
      await send(
        c.s,
        'post',
        '/v1/sales/receipts',
        receipt(c, '46', { cheque: chq, allocations: [{ invoiceId: second, amount: '46' }] }),
      ).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/sales/receipts/${two}/reverse`, bounce).expect(200);
    expect(await openOf(c)).toMatchObject([{ id: second, open: '46' }]);
    const register = (await get(c.s, '/v1/sales/receipts/cheques').expect(200)).body;
    expect(register.map((r: { status: string }) => r.status).sort()).toEqual([
      'bounced',
      'cleared',
    ]);
  });

  it('gives a supplier a cheque and clears it from the bank', async () => {
    const c = await setup();
    const supplier = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Vendor',
        paymentTermsDays: 30,
      }).expect(201)
    ).body.id as string;
    const paid = (
      await send(c.s, 'post', '/v1/purchases/payments', {
        requestId: randomUUID(),
        supplierId: supplier,
        branchId: c.branch,
        date: '2027-01-11',
        amount: '50',
        cheque: chq,
      }).expect(201)
    ).body.id;
    expect(await closing(c, '2110')).toBe('-50.00');
    await send(c.s, 'post', `/v1/purchases/payments/${paid}/clear`, {
      date: '2027-03-01',
      accountId: c.acc['1102'],
    }).expect(200);
    expect(await closing(c, '2110')).toBe('0.00');
    expect(await closing(c, '1102')).toBe('-50.00');
    // The advance it left can be received back.
    const credit = await get(c.s, `/v1/purchases/payments/credit?supplierId=${supplier}`);
    expect(credit.body).toEqual({ available: '50.00' });
  });
});

describe('cheques and branch roles', () => {
  it('shows a branch user the cheques of their branch only, and no company-wide credit', async () => {
    const c = await setup();
    await send(c.s, 'post', '/v1/sales/receipts', receipt(c, '50', { cheque: chq })).expect(201);
    const other = (
      await send(c.s, 'post', '/v1/branches', {
        code: 'B2',
        nameAr: 'الثاني',
        nameEn: 'Second',
      }).expect(201)
    ).body.id as string;
    const role = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'till',
        nameAr: 'دور',
        nameEn: 'Role',
        permissions: ['sales.receipts.view'],
      }).expect(201)
    ).body.id as string;
    const here = await join(c.s, `here${seq}@cheques.example.com`, role, {
      scopeType: 'branch',
      scopeId: c.branch,
    });
    const there = await join(c.s, `there${seq}@cheques.example.com`, role, {
      scopeType: 'branch',
      scopeId: other,
    });
    expect((await get(here, '/v1/sales/receipts/cheques').expect(200)).body).toHaveLength(1);
    expect((await get(there, '/v1/sales/receipts/cheques').expect(200)).body).toEqual([]);
    const credit = await get(here, `/v1/sales/receipts/credit?customerId=${c.customer}`);
    expect(credit.body).toEqual({ available: null });
  });
});

describe('refunds of excess credit', () => {
  it('pays back no more than the credit, and reverses', async () => {
    const c = await setup();
    const held = (
      await send(
        c.s,
        'post',
        '/v1/sales/receipts',
        receipt(c, '100', { accountId: c.acc['1101'] }),
      ).expect(201)
    ).body.id;
    const refund = (amount: string) => ({
      requestId: randomUUID(),
      partyId: c.customer,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-12',
      amount,
    });
    const over = await send(c.s, 'post', '/v1/sales/receipts/refunds', refund('101'));
    expect(over.body).toMatchObject({ code: 'CREDIT_EXCEEDED', available: '100.00' });
    const id = (await send(c.s, 'post', '/v1/sales/receipts/refunds', refund('70')).expect(201))
      .body.id;
    expect(await closing(c, '1101')).toBe('30.00');

    // What was given back cannot also be set against an invoice.
    const inv = await posted(c);
    const path = `/v1/sales/receipts/${held}/allocations`;
    const spent = await send(c.s, 'post', path, {
      allocations: [{ invoiceId: inv, amount: '40' }],
    });
    expect(spent.body).toMatchObject({ code: 'ALLOCATED_MORE_THAN_RECEIVED', unallocated: '30' });

    await send(c.s, 'post', `/v1/sales/receipts/refunds/${id}/reverse`, {
      date: '2027-01-13',
      reason: 'Mistake',
    }).expect(200);
    expect(await closing(c, '1101')).toBe('100.00');
    await send(c.s, 'post', path, { allocations: [{ invoiceId: inv, amount: '40' }] }).expect(200);
  });

  it('does not give back the money of a cheque that has not cleared', async () => {
    const c = await setup();
    await send(c.s, 'post', '/v1/sales/receipts', receipt(c, '100', { cheque: chq })).expect(201);
    const credit = await get(c.s, `/v1/sales/receipts/credit?customerId=${c.customer}`);
    expect(credit.body).toEqual({ available: '0.00' });
  });

  it('counts the whole of a pending cheque against the credit, also what it paid', async () => {
    const c = await setup();
    await send(
      c.s,
      'post',
      '/v1/sales/receipts',
      receipt(c, '100', { accountId: c.acc['1101'] }),
    ).expect(201);
    const inv = await posted(c);
    await send(
      c.s,
      'post',
      '/v1/sales/receipts',
      receipt(c, '92', { cheque: chq, allocations: [{ invoiceId: inv, amount: '92' }] }),
    ).expect(201);
    const credit = await get(c.s, `/v1/sales/receipts/credit?customerId=${c.customer}`);
    expect(credit.body).toEqual({ available: '8.00' });
  });

  it('refuses to reverse a receipt or payment whose money was refunded', async () => {
    const c = await setup();
    const supplier = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Vendor',
      }).expect(201)
    ).body.id as string;
    const held = (
      await send(
        c.s,
        'post',
        '/v1/sales/receipts',
        receipt(c, '100', { accountId: c.acc['1101'] }),
      ).expect(201)
    ).body.id;
    const paid = (
      await send(c.s, 'post', '/v1/purchases/payments', {
        requestId: randomUUID(),
        supplierId: supplier,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: '2027-01-11',
        amount: '50',
      }).expect(201)
    ).body.id;
    for (const [side, partyId] of [
      ['sales/receipts', c.customer],
      ['purchases/payments', supplier],
    ]) {
      await send(c.s, 'post', `/v1/${side}/refunds`, {
        requestId: randomUUID(),
        partyId,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: '2027-01-12',
        amount: '10',
      }).expect(201);
    }
    const body = { date: '2027-01-13', reason: 'Mistake' };
    const receipts = await send(c.s, 'post', `/v1/sales/receipts/${held}/reverse`, body);
    expect(receipts.status).toBe(409);
    expect(receipts.body.code).toBe('RECEIPT_REFUNDED');
    const payments = await send(c.s, 'post', `/v1/purchases/payments/${paid}/reverse`, body);
    expect(payments.status).toBe(409);
    expect(payments.body.code).toBe('PAYMENT_REFUNDED');
  });

  it('pays back credit that is no advance first, leaving the advance whole', async () => {
    const c = await setup();
    const inv = await posted(c);
    await send(
      c.s,
      'post',
      '/v1/sales/receipts',
      receipt(c, '92', {
        accountId: c.acc['1101'],
        allocations: [{ invoiceId: inv, amount: '92' }],
      }),
    ).expect(201);
    const note = (
      await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId: inv,
        date: '2027-01-11',
        reason: 'Returned',
        lines: [{ invoiceLineNo: 1, qty: '2' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    const held = (
      await send(
        c.s,
        'post',
        '/v1/sales/receipts',
        receipt(c, '50', { accountId: c.acc['1101'] }),
      ).expect(201)
    ).body.id;
    await send(c.s, 'post', '/v1/sales/receipts/refunds', {
      requestId: randomUUID(),
      partyId: c.customer,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-12',
      amount: '60',
    }).expect(201);
    // 46 came from the credit note and only 14 from the advance, so 36 of it is left.
    const next = await posted(c, '2');
    const path = `/v1/sales/receipts/${held}/allocations`;
    const over = await send(c.s, 'post', path, {
      allocations: [{ invoiceId: next, amount: '46' }],
    });
    expect(over.body).toMatchObject({ code: 'ALLOCATED_MORE_THAN_RECEIVED', unallocated: '36' });
  });

  it('takes a pending cheque that pays no invoice off what the customer has due', async () => {
    const c = await setup();
    await posted(c);
    await posted(c, '2');
    await send(c.s, 'post', '/v1/sales/receipts', receipt(c, '100', { cheque: chq })).expect(201);
    const timeline = (
      await get(c.s, '/v1/accounting/reports/cash-timeline?date=2027-02-01').expect(200)
    ).body;
    // 92 (the older) and 46 due, less the 100 of the cheque: 38 of the newer remains.
    const due = timeline.upcoming.filter((e: { kind: string }) => e.kind === 'sales_due');
    expect(due).toMatchObject([{ amount: '38.00' }]);
  });
});

describe('item categories and salespeople', () => {
  it('groups sales by category, branch and salesperson', async () => {
    const c = await setup();
    const category = (
      await send(c.s, 'post', '/v1/inventory/item-categories', { nameAr: 'مشروبات' }).expect(201)
    ).body.id;
    await send(c.s, 'patch', `/v1/inventory/items/${c.itemA}`, { categoryId: category }).expect(
      200,
    );
    const seller = (await send(c.s, 'post', '/v1/sales/salespeople', { name: 'سالم' }).expect(201))
      .body.id;
    const id = await c.draft({ ...c.invoice('4'), salespersonId: seller });
    await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    const doc = await get(c.s, `/v1/sales/invoices/${id}`).expect(200);
    expect(doc.body.salesperson).toEqual({ id: seller, name: 'سالم' });
    const report = async (by: string) =>
      (
        await get(
          c.s,
          `/v1/accounting/reports/trade?side=sales&by=${by}&from=2027-01-01&to=2027-12-31`,
        ).expect(200)
      ).body.rows;
    expect(await report('category')).toMatchObject([{ name: 'مشروبات', net: '80.00' }]);
    expect(await report('salesperson')).toMatchObject([
      { name: 'سالم', net: '80.00', cost: '20.00' },
    ]);
    expect(await report('branch')).toMatchObject([{ net: '80.00' }]);
    await get(
      c.s,
      '/v1/accounting/reports/trade?side=purchases&by=branch&from=2027-01-01&to=2027-12-31',
    ).expect(400);
  });
});
