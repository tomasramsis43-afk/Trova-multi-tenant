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
import { PrismaService } from '../src/database/prisma.service.js';
import { draftOf } from '../src/e-invoicing/documents.js';
import { etaDraft } from '../src/e-invoicing/eta/draft.js';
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
  const o = await ownerOf(`sfx${seq}@example.com`, `Fx Sales ${seq}`);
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

/** A statement the app user runs inside the company, as RLS wants. */
async function sql(companyId: string, text: string, values: unknown[] = []) {
  const client = new pg.Client({ connectionString: db.appUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [companyId]);
    const res = await client.query(text, values);
    await client.query('COMMIT');
    return res;
  } finally {
    await client.end();
  }
}

/** Switched on in the database: connecting for real needs the tax authority. */
const eInvoicing = (c: { o: Co['o'] }, provider: 'zatca' | 'eta', on: boolean) =>
  sql(
    c.o.companyId,
    `INSERT INTO integrations (tenant_id, provider, enabled, changed_by, changed_at)
     SELECT $1, $2, $3, user_id, now() FROM memberships LIMIT 1
     ON CONFLICT (tenant_id, provider) DO UPDATE SET enabled = excluded.enabled`,
    [c.o.companyId, provider, on],
  );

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

async function approvals(c: Fx) {
  const roleId = (
    await send(c.s, 'post', '/v1/roles', {
      key: 'approver',
      nameAr: 'معتمد',
      nameEn: 'Approver',
      permissions: [],
    }).expect(201)
  ).body.id as string;
  const approver = await join(c.s, `sfx-approver-${c.o.companyId}@example.com`, roleId);
  await send(c.s, 'post', '/v1/approval-policies', {
    docType: 'sales.invoice',
    name: 'All sales',
    levels: [{ approverType: 'role', approverId: roleId }],
  }).expect(201);
  return approver;
}

describe('sales invoices in a foreign currency', () => {
  it('converts and rounds each line, and books the base amounts', async () => {
    const c = await fxSetup();
    const opening = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: c.wh,
        date: '2027-01-05',
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.itemB, qty: '1', unitCost: '2' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
    const id = await c.draft(
      c.usd([
        c.line(c.itemA, '1', '0.10'),
        c.line(c.itemB, '1', '0.10'),
        c.line(c.service, '1', '0.10'),
      ]),
    );
    const doc = await c.read(id);
    // Per line: 0.10 -> 0.38 and tax 0.02 -> 0.08. The converted total would be 1.35.
    expect(doc).toMatchObject({
      currency: 'USD',
      fxRate: RATE,
      fxNetTotal: '0.3',
      fxTaxTotal: '0.06',
      fxTotal: '0.36',
      netTotal: '1.14',
      taxTotal: '0.24',
      total: '1.38',
    });
    expect(doc.lines[0]).toMatchObject({
      unitPrice: '0.375',
      net: '0.38',
      tax: '0.08',
      fxUnitPrice: '0.1',
      fxDiscount: '0',
      fxNet: '0.1',
      fxTax: '0.02',
    });
    await c.post(id).expect(200);

    const entry = (
      await get(c.s, `/v1/accounting/journal/${(await c.read(id)).journalEntryId}`).expect(200)
    ).body;
    const receivable = entry.lines.find((l: { currency: string }) => l.currency === 'USD');
    expect(receivable).toMatchObject({ debit: '0.36', fxRate: RATE, debitBase: '1.38' });
    expect(entry.lines.filter((l: { currency: string }) => l.currency !== 'SAR')).toHaveLength(1);
    // Revenue, VAT, cost of sales and stock are in the company's currency.
    expect(
      entry.lines.map((l: { debitBase: string; creditBase: string }) => [
        l.debitBase,
        l.creditBase,
      ]),
    ).toEqual([
      ['1.38', '0.00'],
      ['0.00', '1.14'],
      ['0.00', '0.24'],
      ['7.00', '0.00'],
      ['0.00', '7.00'],
    ]);

    const vat = (
      await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-01-31').expect(200)
    ).body.sales;
    expect(vat).toMatchObject({ net: '1.14', tax: '0.24', ledger: '0.24', other: '0.00' });
    const list = (await get(c.s, '/v1/sales/invoices').expect(200)).body;
    expect(list[0]).toMatchObject({
      currency: 'USD',
      total: '1.38',
      fxTotal: '0.36',
      open: '1.38',
    });
    const summary = await get(c.s, '/v1/sales/invoices/summary?date=2027-03-01').expect(200);
    expect(summary.body).toMatchObject({ open: '1.38', overdue: '1.38' });
  });

  it('takes a discount in the invoice currency and the rate as sent', async () => {
    const c = await fxSetup();
    await send(c.s, 'put', '/v1/accounting/fx-rates', {
      currency: 'USD',
      date: '2027-01-10',
      rate: '9',
    }).expect(200);
    const id = await posted(c, c.usd([c.line(c.itemA, '10', '5', '0.5')], '3.7513'));
    const doc = await c.read(id);
    expect(doc).toMatchObject({ fxTotal: '56.93', total: '213.56', fxRate: '3.7513' });
    expect(doc.lines[0]).toMatchObject({
      discount: '1.88',
      fxDiscount: '0.5',
      fxNet: '49.5',
      net: '185.69',
    });
  });

  it('asks for approval and checks the credit limit on the base amount', async () => {
    const c = await fxSetup();
    const limited = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C2',
        nameAr: 'محدود',
        nameEn: 'Limited',
        creditLimit: '200',
      }).expect(201)
    ).body.id as string;
    const over = await c.draft({ ...c.usd(), customerId: limited });
    // 57.50 dollars is under the limit; 215.63 riyals is not.
    expect((await c.post(over).expect(409)).body.code).toBe('CREDIT_LIMIT_EXCEEDED');

    const approver = await approvals(c);
    const id = await c.draft(c.usd());
    const sent = await c.post(id).expect(200);
    const request = (
      await get(approver, `/v1/approvals/requests/${sent.body.requestId}`).expect(200)
    ).body;
    expect(request.facts).toMatchObject({ amount: '215.63', currency: 'SAR' });
    await send(
      approver,
      'post',
      `/v1/approvals/requests/${sent.body.requestId}/approve`,
      {},
    ).expect(200);
    expect(await c.read(id)).toMatchObject({ status: 'posted', total: '215.63' });
  });

  it('lets a draft move between the company currency and a foreign one', async () => {
    const c = await fxSetup();
    const id = await c.draft(c.base());
    expect(await c.read(id)).toMatchObject({ currency: null, fxTotal: null, total: '57.5' });
    const put = (body: object) => send(c.s, 'put', `/v1/sales/invoices/${id}`, body);
    await put(c.usd()).expect(200);
    expect(await c.read(id)).toMatchObject({ currency: 'USD', fxTotal: '57.5', total: '215.63' });
    // A client that leaves the currency out must not reprice the draft in riyals.
    expect((await put(c.base()).expect(400)).body.code).toBe('FX_CURRENCY_REQUIRED');
    await put({ ...c.base(), currency: null }).expect(200);
    const back = await c.read(id);
    expect(back).toMatchObject({ currency: null, fxRate: null, fxTotal: null, total: '57.5' });
    expect(back.lines[0]).toMatchObject({ unitPrice: '5', fxUnitPrice: null, fxNet: null });
  });

  it('refuses terms and combinations it cannot book', async () => {
    const c = await fxSetup();
    const good = c.usd();
    expect(await c.refused({ ...good, fxRate: undefined })).toBe('FX_RATE_REQUIRED');
    expect(await c.refused({ ...good, fxRate: '0' })).toBe('RATE_MUST_BE_POSITIVE');
    expect(await c.refused({ ...good, currency: undefined })).toBe('FX_CURRENCY_REQUIRED');
    expect(await c.refused({ ...good, currency: 'SAR' })).toBe('BASE_CURRENCY_HAS_NO_RATE');
    expect(await c.refused({ ...good, currency: 'ZZZ' })).toBe('CURRENCY_UNSUPPORTED');
    const packed = {
      itemId: c.itemA,
      taxCodeId: c.tax,
      pack: { unit: 'carton', factor: '12', qty: '1', unitPrice: '50' },
    };
    expect(await c.refused({ ...good, lines: [packed] })).toBe('FX_PACK_UNSUPPORTED');
    // Quotes and orders stay in the company's currency.
    await send(c.s, 'post', '/v1/sales/orders', good).expect(400);
  });

  it('keeps an invoice made from a quote or an order in the company currency', async () => {
    const c = await fxSetup();
    const body = c.base();
    const quote = (await send(c.s, 'post', '/v1/sales/quotes', body).expect(201)).body.id;
    await send(c.s, 'post', `/v1/sales/quotes/${quote}/confirm`).expect(200);
    const order = (
      await send(c.s, 'post', `/v1/sales/quotes/${quote}/convert`, { date: '2027-01-10' }).expect(
        201,
      )
    ).body.id;
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    const id = (
      await send(c.s, 'post', `/v1/sales/orders/${order}/convert`, { date: '2027-01-10' }).expect(
        201,
      )
    ).body.id;
    const res = await send(c.s, 'put', `/v1/sales/invoices/${id}`, c.usd()).expect(400);
    expect(res.body.code).toBe('FX_ORDER_UNSUPPORTED');
    await send(c.s, 'put', `/v1/sales/invoices/${id}`, body).expect(200);
  });

  it('refuses debit notes, foreign or on a foreign invoice, and credit notes', async () => {
    const c = await fxSetup();
    const riyal = await posted(c, c.base([c.line(c.service, '1', '10')]));
    const dollar = await posted(c, c.usd([c.line(c.service, '1', '10')]));
    const note = (invoiceId: string, body: object) => ({
      ...body,
      correction: { invoiceId, reason: 'fee' },
    });
    const lines = [c.line(c.service, '1', '1')];
    expect(await c.refused(note(riyal, c.usd(lines)))).toBe('FX_DEBIT_NOTE_UNSUPPORTED');
    expect(await c.refused(note(dollar, c.base(lines)), 409)).toBe('FX_DEBIT_NOTE_UNSUPPORTED');
    const draft = await c.draft(note(riyal, c.base(lines)));
    const res = await send(c.s, 'put', `/v1/sales/invoices/${draft}`, c.usd(lines)).expect(400);
    expect(res.body.code).toBe('FX_DEBIT_NOTE_UNSUPPORTED');

    const credit = await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId: dollar,
      date: '2027-01-11',
      reason: 'back',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    }).expect(409);
    expect(credit.body.code).toBe('FX_CREDIT_NOTE_UNSUPPORTED');
  });

  it('cannot be received in the company currency', async () => {
    const c = await fxSetup();
    const id = await posted(c);
    const receive = (requestId: string, allocations: object[]) =>
      send(c.s, 'post', '/v1/sales/receipts', {
        requestId,
        customerId: c.customer,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: '2027-01-11',
        amount: '100',
        allocations,
      });
    const against = [{ invoiceId: id, amount: '100' }];
    const direct = await receive('2d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f', against).expect(409);
    expect(direct.body.code).toBe('FX_RECEIPT_REQUIRED');
    // An advance is taken, but cannot be set against the invoice.
    const advance = await receive('3d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f', []).expect(201);
    const later = await send(c.s, 'post', `/v1/sales/receipts/${advance.body.id}/allocations`, {
      allocations: against,
    }).expect(409);
    expect(later.body.code).toBe('FX_RECEIPT_REQUIRED');
    const open = await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(
      200,
    );
    expect(open.body).toMatchObject([{ id, currency: 'USD', open: '215.63' }]);
  });

  it('needs the account for exchange differences, one company at a time', async () => {
    const a = await fxSetup();
    const b = await fxSetup(false);
    expect(await b.refused(b.usd(), 409)).toBe('FX_SETTINGS_MISSING');
    await b.draft(b.base());

    const id = await a.draft(a.usd());
    await get(b.s, `/v1/sales/invoices/${id}`).expect(404);
    await send(b.s, 'put', `/v1/sales/invoices/${id}`, b.base()).expect(404);
    await b.post(id).expect(404);
    expect((await get(b.s, '/v1/sales/invoices').expect(200)).body).toHaveLength(1);
  });

  it.each(['zatca', 'eta'] as const)('is refused while %s is on', async (provider) => {
    const c = await fxSetup();
    const id = await c.draft(c.usd());
    await eInvoicing(c, provider, true);
    expect(await c.refused(c.usd(), 409)).toBe('FX_EINVOICE_UNSUPPORTED');
    const put = await send(c.s, 'put', `/v1/sales/invoices/${id}`, c.usd()).expect(409);
    expect(put.body.code).toBe('FX_EINVOICE_UNSUPPORTED');
    expect((await c.post(id).expect(409)).body.code).toBe('FX_EINVOICE_UNSUPPORTED');
    // Refused when asked for, not left for the approver.
    await approvals(c);
    expect((await c.post(id).expect(409)).body.code).toBe('FX_EINVOICE_UNSUPPORTED');
    expect(await c.read(id)).toMatchObject({ status: 'draft' });
    await c.draft(c.base());
  });

  it('is never made into an e-invoice document', async () => {
    const c = await fxSetup();
    const invoiceId = await posted(c);
    const ctx = { tenantId: c.o.companyId };
    const problems = [{ code: 'FX_EINVOICE_UNSUPPORTED' }];
    await app.get(PrismaService).forContext(ctx, async (tx) => {
      expect(await draftOf(tx, c.o.companyId, { invoiceId })).toEqual({ ok: false, problems });
      const connection = { registrationNumber: '100200300', activityCode: '4620' };
      expect(await etaDraft(tx, c.o.companyId, { invoiceId }, connection)).toEqual({
        state: 'blocked',
        problems,
      });
    });
  });

  it('keeps the year open while the debt is in a foreign currency', async () => {
    const c = await fxSetup();
    await posted(c);
    const year = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0];
    for (const p of year.periods.slice(0, 11) as { id: string }[]) {
      await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
    }
    const res = await send(c.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, {
      retainedEarningsAccountId: c.acc['3102'],
    }).expect(409);
    expect(res.body).toMatchObject({ code: 'FX_REVALUATION_REQUIRED', currencies: ['USD'] });
    expect(Number(await closing(c, '1103'))).toBe(215.63);
  });

  it('keeps the foreign values whole in the database', async () => {
    const c = await fxSetup();
    const id = await c.draft(c.usd());
    for (const set of ['fx_total = NULL', 'fx_total = fx_total + 1', 'fx_rate = 0']) {
      await expect(
        sql(c.o.companyId, `UPDATE sales_invoices SET ${set} WHERE id = $1`, [id]),
      ).rejects.toMatchObject({ constraint: 'sales_invoices_fx_check' });
    }
    await expect(
      sql(c.o.companyId, 'UPDATE sales_invoice_lines SET fx_tax = NULL WHERE invoice_id = $1', [
        id,
      ]),
    ).rejects.toMatchObject({ constraint: 'sales_invoice_lines_fx_check' });
  });
});
