import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { add } from '@trova/money';
import pg from 'pg';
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
  const o = await ownerOf(`srx${seq}@example.com`, `Fx Receipts ${seq}`);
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

const RATE = '3.75';

/** A company ready to sell in dollars, unless `fxAccount` is false. */
async function fxSetup(fxAccount = true) {
  const c = await setup();
  if (fxAccount) await send(c.s, 'post', '/v1/accounting/fx-settings/suggested').expect(200);
  const service = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'SRV',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'pcs',
      isStocked: false,
    }).expect(201)
  ).body.id as string;
  const line = (itemId: string, qty: string, unitPrice: string, discount?: string) => ({
    itemId,
    qty,
    unitPrice,
    taxCodeId: c.tax,
    ...(discount ? { discount } : {}),
  });
  const base = (lines = [line(c.itemA, '10', '5')]) => ({ ...c.invoice('1'), lines });
  const usd = (lines = [line(c.itemA, '10', '5')], fxRate = RATE) => ({
    ...base(lines),
    currency: 'USD',
    fxRate,
  });
  const post = (id: string) => send(c.s, 'post', `/v1/sales/invoices/${id}/post`);
  const read = async (id: string) => (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;
  const refused = async (body: object, status = 400) =>
    (await send(c.s, 'post', '/v1/sales/invoices', body).expect(status)).body.code as string;
  return { ...c, service, line, base, usd, post, read, refused };
}
type Fx = Awaited<ReturnType<typeof fxSetup>>;

async function posted(c: Fx, body: object = c.usd()): Promise<string> {
  const id = await c.draft(body);
  await c.post(id).expect(200);
  return id;
}

/** A dollar invoice of 57.50, booked at 215.63 riyals. */
const invoiceOf = (c: Fx, rate = RATE, qty = '10', price = '5') =>
  posted(c, c.usd([c.line(c.service, qty, price)], rate));

/** A dollar receipt: `parts` are [invoice, dollars], `amount` the riyals that came in. */
function usdReceipt(c: Fx, amount: string, parts: [string, string][], extra: object = {}) {
  const fxAmount = parts.reduce((sum, [, v]) => add(sum, v), '0');
  return {
    requestId: randomUUID(),
    customerId: c.customer,
    branchId: c.branch,
    accountId: c.acc['1101'],
    date: '2027-01-11',
    amount,
    currency: 'USD',
    fxAmount,
    allocations: parts.map(([invoiceId, v]) => ({ invoiceId, fxAmount: v })),
    ...extra,
  };
}

const receive = (c: Fx, body: object) => send(c.s, 'post', '/v1/sales/receipts', body);
const reverse = (c: Fx, id: string) =>
  send(c.s, 'post', `/v1/sales/receipts/${id}/reverse`, { date: '2027-01-12', reason: 'bounced' });

const openInvoices = async (c: Fx) =>
  (await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200)).body;

const receipt = async (c: Fx, id: string) =>
  (await get(c.s, `/v1/sales/receipts/${id}`).expect(200)).body;

/** The journal lines of an entry, as [account code, debit, credit, base debit, base credit]. */
async function linesOf(c: Fx, entryId: string) {
  const codes = new Map(Object.entries(c.acc).map(([code, id]) => [id, code]));
  const entry = (await get(c.s, `/v1/accounting/journal/${entryId}`).expect(200)).body;
  return (entry.lines as Record<string, string>[]).map((l) => [
    codes.get(l.accountId!),
    Number(l.debit),
    Number(l.credit),
    Number(l.debitBase),
    Number(l.creditBase),
  ]);
}

/** What the customer owes, as the statement, the aging report and the invoice views show it. */
async function owed(c: Fx) {
  const statement = (
    await get(
      c.s,
      `/v1/accounting/reports/statement?party=customer&partyId=${c.customer}&from=2027-01-01&to=2027-12-31`,
    ).expect(200)
  ).body;
  const aging = (
    await get(c.s, '/v1/accounting/reports/aging?party=customer&asOf=2027-12-31').expect(200)
  ).body;
  const unpaid = (await get(c.s, '/v1/sales/invoices?view=unpaid&date=2027-12-31').expect(200))
    .body as { open: string }[];
  return {
    statement: statement.closing,
    aging: aging.rows[0]?.balance ?? '0.00',
    invoices: unpaid.reduce((sum, i) => add(sum, i.open), '0'),
  };
}

async function closeTheYear(c: Fx) {
  const year = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0];
  for (const p of year.periods.slice(0, 11) as { id: string }[]) {
    await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
  }
  await send(c.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, {
    retainedEarningsAccountId: c.acc['3102'],
  }).expect(200);
}

describe('receiving a foreign sales invoice in its currency', () => {
  it('books the gain or loss between the cash and the debt', async () => {
    const c = await fxSetup();
    const won = await invoiceOf(c);
    const lost = await invoiceOf(c);
    expect(await openInvoices(c)).toMatchObject([
      { id: won, currency: 'USD', open: '215.63', fxTotal: '57.5', fxOpen: '57.5' },
      { id: lost },
    ]);

    const gain = await receive(c, usdReceipt(c, '230', [[won, '57.50']])).expect(201);
    const gainDoc = await receipt(c, gain.body.id);
    expect(gainDoc).toMatchObject({
      amount: '230',
      currency: 'USD',
      fxAmount: '57.5',
      allocations: [{ invoiceId: won, amount: '215.63', fxAmount: '57.5' }],
    });
    expect(await linesOf(c, gainDoc.journalEntryId)).toEqual([
      ['1101', 230, 0, 230, 0],
      ['1103', 0, 57.5, 0, 215.63],
      ['4104', 0, 14.37, 0, 14.37],
    ]);
    expect(await owed(c)).toEqual({ statement: '215.63', aging: '215.63', invoices: '215.63' });

    const loss = await receive(c, usdReceipt(c, '200', [[lost, '57.5']])).expect(201);
    expect(await linesOf(c, (await receipt(c, loss.body.id)).journalEntryId)).toEqual([
      ['1101', 200, 0, 200, 0],
      ['1103', 0, 57.5, 0, 215.63],
      ['4104', 15.63, 0, 15.63, 0],
    ]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00', invoices: '0' });
    expect(await openInvoices(c)).toEqual([]);
    expect(Number(await closing(c, '1103'))).toBe(0);
    expect(Number(await closing(c, '1101'))).toBe(430);
    expect(Number(await closing(c, '4104'))).toBe(1.26);
    const list = (await get(c.s, '/v1/sales/receipts').expect(200)).body;
    expect(list[0]).toMatchObject({ currency: 'USD', fxAmount: '57.5' });
    // Both invoices are paid: nothing foreign is left to revalue.
    await closeTheYear(c);
  });

  it('takes the whole remainder with the last part, halala and all', async () => {
    const c = await fxSetup();
    const id = await invoiceOf(c);
    const settled: string[] = [];
    for (const part of ['19.17', '19.17', '19.16']) {
      const res = await receive(c, usdReceipt(c, '72', [[id, part]])).expect(201);
      settled.push((await receipt(c, res.body.id)).allocations[0].amount);
      if (settled.length === 2) {
        expect(await openInvoices(c)).toMatchObject([{ open: '71.85', fxOpen: '19.16' }]);
        expect((await owed(c)).invoices).toBe('71.85');
      }
    }
    expect(settled).toEqual(['71.89', '71.89', '71.85']);
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00', invoices: '0' });
    expect(Number(await closing(c, '1103'))).toBe(0);
    await closeTheYear(c);
  });

  it('settles each invoice at its own rate, and lets only what is open through', async () => {
    const c = await fxSetup();
    const first = await invoiceOf(c);
    const second = await invoiceOf(c, '4');
    const res = await receive(
      c,
      usdReceipt(c, '300', [
        [first, '57.5'],
        [second, '20'],
      ]),
    ).expect(201);
    expect(await linesOf(c, (await receipt(c, res.body.id)).journalEntryId)).toEqual([
      ['1101', 300, 0, 300, 0],
      ['1103', 0, 57.5, 0, 215.63],
      ['1103', 0, 20, 0, 80],
      ['4104', 0, 4.37, 0, 4.37],
    ]);
    const both = await Promise.all(
      [1, 2].map(() => receive(c, usdReceipt(c, '100', [[second, '30']]))),
    );
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body).toMatchObject({
      code: 'ALLOCATION_EXCEEDS_OPEN',
      open: '7.5',
    });
  });

  it('reverses with the original entry, and can be received again', async () => {
    const c = await fxSetup();
    const id = await invoiceOf(c);
    const first = await receive(c, usdReceipt(c, '80', [[id, '19.17']])).expect(201);
    await receive(c, usdReceipt(c, '150', [[id, '38.33']])).expect(201);

    // The difference account is changed afterwards; the reversal still undoes the original.
    const other = (
      await send(c.s, 'post', '/v1/accounting/accounts', {
        code: '4199',
        nameAr: 'فروق أخرى',
        nameEn: 'Other FX',
        type: 'revenue',
        parentId: (await get(c.s, '/v1/accounting/accounts').expect(200)).body.find(
          (a: { code: string }) => a.code === '41',
        )?.id,
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'put', '/v1/accounting/fx-settings', { realizedAccountId: other }).expect(200);

    const off = async (isActive: boolean) => {
      const all = (await get(c.s, '/v1/accounting/accounts').expect(200)).body;
      const { version } = all.find((a: { code: string }) => a.code === '4104');
      await send(c.s, 'patch', `/v1/accounting/accounts/${c.acc['4104']}`, {
        version,
        isActive,
      }).expect(200);
    };
    await off(false);
    expect((await reverse(c, first.body.id).expect(409)).body).toMatchObject({
      code: 'ACCOUNT_INACTIVE',
      account: '4104',
    });
    await off(true);
    await reverse(c, first.body.id).expect(200);

    const doc = await receipt(c, first.body.id);
    expect(await linesOf(c, doc.reversal.journalEntryId)).toEqual([
      ['1101', 0, 80, 0, 80],
      ['1103', 19.17, 0, 71.89, 0],
      ['4104', 8.11, 0, 8.11, 0],
    ]);
    expect(await openInvoices(c)).toMatchObject([{ open: '71.89', fxOpen: '19.17' }]);
    expect(await owed(c)).toEqual({ statement: '71.89', aging: '71.89', invoices: '71.89' });
    expect((await reverse(c, first.body.id).expect(409)).body.code).toBe('RECEIPT_REVERSED');

    await receive(c, usdReceipt(c, '70', [[id, '19.17']])).expect(201);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00', invoices: '0' });
    expect(Number(await closing(c, '1103'))).toBe(0);
    await closeTheYear(c);
  });

  it('keeps the books right when a part is worth less than a halala', async () => {
    const c = await fxSetup();
    // 0.05 dollars at 0.25: 0.01 riyals in all.
    const id = await invoiceOf(c, '0.25', '1', '0.04');
    await receive(c, usdReceipt(c, '0.01', [[id, '0.03']])).expect(201);
    expect(await openInvoices(c)).toMatchObject([{ open: '0', fxOpen: '0.02' }]);
    const last = await receive(c, usdReceipt(c, '0.01', [[id, '0.02']])).expect(201);
    const doc = await receipt(c, last.body.id);
    expect(doc.allocations[0]).toMatchObject({ amount: '0', fxAmount: '0.02' });
    await reverse(c, last.body.id).expect(200);
    expect(await openInvoices(c)).toMatchObject([{ open: '0', fxOpen: '0.02' }]);
    await receive(c, usdReceipt(c, '0.01', [[id, '0.02']])).expect(201);
    expect(Number(await closing(c, '1103'))).toBe(0);
    await closeTheYear(c);
  });

  it('refuses what it cannot book', async () => {
    const c = await fxSetup();
    const id = await invoiceOf(c);
    const euro = await posted(c, { ...c.usd([c.line(c.service, '10', '5')]), currency: 'EUR' });
    const riyal = await posted(c, c.base([c.line(c.service, '10', '5')]));
    const good = usdReceipt(c, '100', [[id, '10']]);
    const code = async (body: object) => (await receive(c, body)).body.code;
    const two = (other: string) =>
      usdReceipt(c, '100', [
        [id, '10'],
        [other, '10'],
      ]);

    expect(await code(two(euro))).toBe('FX_MIXED_CURRENCIES');
    expect(await code(two(riyal))).toBe('FX_MIXED_CURRENCIES');
    expect(await code({ ...good, currency: 'EUR' })).toBe('FX_MIXED_CURRENCIES');
    const plain = { ...good, currency: undefined, fxAmount: undefined };
    const inBase = (...ids: string[]) => ids.map((invoiceId) => ({ invoiceId, amount: '10' }));
    expect(await code({ ...plain, allocations: inBase(riyal, id) })).toBe('FX_MIXED_CURRENCIES');
    expect(await code({ ...plain, allocations: inBase(id) })).toBe('FX_RECEIPT_REQUIRED');
    expect(await code({ ...plain, allocations: good.allocations })).toBe('FX_CURRENCY_REQUIRED');
    expect(await code({ ...good, currency: undefined })).toBe('FX_CURRENCY_REQUIRED');

    expect(await code({ ...good, fxAmount: '11' })).toBe('FX_ADVANCE_UNSUPPORTED');
    expect(await code({ ...good, allocations: [] })).toBe('FX_ADVANCE_UNSUPPORTED');
    expect(await code({ ...good, fxAmount: '9' })).toBe('ALLOCATED_MORE_THAN_RECEIVED');
    expect(await code({ ...good, fxAmount: undefined })).toBe('FX_AMOUNT_REQUIRED');
    expect(await code({ ...good, allocations: inBase(id) })).toBe('FX_AMOUNT_REQUIRED');
    expect(await code(usdReceipt(c, '100', [[id, '10.001']]))).toBe('AMOUNT_INVALID');
    expect(await code(usdReceipt(c, '100', [[id, '0']]))).toBe('AMOUNT_INVALID');
    expect(await code({ ...good, amount: '0' })).toBe('AMOUNT_INVALID');
    expect(await code({ ...good, currency: 'SAR' })).toBe('BASE_CURRENCY_HAS_NO_RATE');
    expect(await code({ ...good, currency: 'ZZZ' })).toBe('CURRENCY_UNSUPPORTED');
    expect(await code(usdReceipt(c, '100', [[id, '57.51']]))).toBe('ALLOCATION_EXCEEDS_OPEN');
    expect(await code({ ...good, date: '2027-01-09' })).toBe('RECEIPT_BEFORE_INVOICE');

    const bank = (
      await send(c.s, 'post', '/v1/accounting/accounts', {
        code: '1199',
        nameAr: 'بنك دولار',
        nameEn: 'Dollar bank',
        type: 'asset',
        currency: 'USD',
      }).expect(201)
    ).body.id as string;
    expect(await code({ ...good, accountId: bank })).toBe('ACCOUNT_CURRENCY_UNSUPPORTED');
    expect((await get(c.s, '/v1/sales/receipts').expect(200)).body).toEqual([]);

    // Booked once: the same request with other money is not the same receipt.
    const got = await receive(c, good).expect(201);
    expect((await receive(c, good).expect(201)).body.id).toBe(got.body.id);
    for (const other of [
      { fxAmount: '11' },
      { currency: 'EUR' },
      { currency: undefined, fxAmount: undefined },
    ]) {
      expect(await code({ ...good, ...other })).toBe('REQUEST_ID_REUSED');
    }

    // Neither the receipt nor an advance can be set against invoices afterwards.
    const allocate = async (receiptId: string, invoiceId: string) =>
      (
        await send(c.s, 'post', `/v1/sales/receipts/${receiptId}/allocations`, {
          allocations: [{ invoiceId, amount: '10' }],
        }).expect(409)
      ).body.code;
    expect(await allocate(got.body.id, riyal)).toBe('FX_ALLOCATE_UNSUPPORTED');
    // A riyal advance is still taken from a customer who owes dollars.
    const advance = await receive(c, {
      ...plain,
      requestId: randomUUID(),
      allocations: [],
    }).expect(201);
    expect(await allocate(advance.body.id, id)).toBe('FX_RECEIPT_REQUIRED');
    await send(c.s, 'post', `/v1/sales/receipts/${advance.body.id}/allocations`, {
      allocations: [{ invoiceId: riyal, amount: '10' }],
    }).expect(200);
  });

  it('keeps a base receipt as it was', async () => {
    const c = await fxSetup();
    const id = await posted(c, c.base([c.line(c.service, '10', '5')]));
    const res = await receive(c, {
      ...usdReceipt(c, '50', []),
      currency: undefined,
      fxAmount: undefined,
      allocations: [{ invoiceId: id, amount: '40' }],
    }).expect(201);
    const doc = await receipt(c, res.body.id);
    expect(doc).toMatchObject({
      currency: null,
      fxAmount: null,
      allocations: [{ invoiceId: id, amount: '40', fxAmount: null }],
    });
    expect(await linesOf(c, doc.journalEntryId)).toEqual([
      ['1101', 50, 0, 50, 0],
      ['1103', 0, 50, 0, 50],
    ]);
    const [open] = await openInvoices(c);
    expect(open).toMatchObject({ open: '17.5' });
    expect(open).not.toHaveProperty('currency');
    expect(open).not.toHaveProperty('fxOpen');
    await reverse(c, res.body.id).expect(200);
    const back = await receipt(c, res.body.id);
    expect(await linesOf(c, back.reversal.journalEntryId)).toEqual([
      ['1101', 0, 50, 0, 50],
      ['1103', 50, 0, 50, 0],
    ]);
    expect(await openInvoices(c)).toMatchObject([{ open: '57.5' }]);
  });

  it('keeps one company away from the receipts and invoices of another', async () => {
    const a = await fxSetup();
    const b = await fxSetup();
    const id = await invoiceOf(a);
    const got = await receive(a, usdReceipt(a, '40', [[id, '10']])).expect(201);
    await get(b.s, `/v1/sales/receipts/${got.body.id}`).expect(404);
    await reverse(b, got.body.id).expect(404);
    const theirs = await receive(b, usdReceipt(b, '40', [[id, '10']])).expect(409);
    expect(theirs.body.code).toBe('INVOICE_NOT_OPEN');
    expect((await get(b.s, '/v1/sales/receipts').expect(200)).body).toEqual([]);
  });

  it('keeps the foreign values whole in the database', async () => {
    const c = await fxSetup();
    const id = await invoiceOf(c);
    const res = await receive(c, usdReceipt(c, '40', [[id, '10']])).expect(201);
    const client = new pg.Client({ connectionString: db.migratorUrl });
    await client.connect();
    try {
      const refused = async (text: string, constraint: string) => {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.o.companyId]);
        await expect(client.query(text)).rejects.toMatchObject({ constraint });
        await client.query('ROLLBACK');
      };
      const where = `WHERE id = '${res.body.id as string}'`;
      for (const set of ['fx_amount = NULL', 'currency = NULL', 'fx_amount = 0']) {
        await refused(`UPDATE sales_receipts SET ${set} ${where}`, 'sales_receipts_fx_check');
      }
      const mine = `WHERE receipt_id = '${res.body.id as string}'`;
      await refused(
        `UPDATE sales_receipt_allocations SET fx_amount = 0 ${mine}`,
        'sales_receipt_allocations_fx_check',
      );
      await refused(
        `UPDATE sales_receipt_allocations SET fx_amount = NULL, amount = 0 ${mine}`,
        'sales_receipt_allocations_amount',
      );
    } finally {
      await client.end();
    }
  });
});
