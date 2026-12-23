import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { add } from '@trova/money';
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
  const o = await ownerOf(`pfx${seq}@example.com`, `Fx Purchases ${seq}`);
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

const RATE = '3.75';

/** A company ready to buy in dollars, unless `fxAccount` is false. */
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
  const usd = (supplierRef: string, lines = [line(c.itemA, '10', '5')], fxRate = RATE) => ({
    ...c.invoice(supplierRef),
    currency: 'USD',
    fxRate,
    lines,
  });
  const post = (id: string) => send(c.s, 'post', `/v1/purchases/invoices/${id}/post`);
  const read = async (id: string) =>
    (await get(c.s, `/v1/purchases/invoices/${id}`).expect(200)).body;
  return { ...c, service, line, usd, post, read };
}
type Fx = Awaited<ReturnType<typeof fxSetup>>;

async function posted(c: Fx, ref: string): Promise<string> {
  const id = await c.draft(c.usd(ref));
  await c.post(id).expect(200);
  return id;
}

/** Three small lines where rounding each one differs from converting the total. */
const small = (c: Fx) => [
  c.line(c.itemA, '1', '0.10'),
  c.line(c.itemB, '1', '0.10'),
  c.line(c.service, '1', '0.10'),
];

describe('purchase invoices in a foreign currency', () => {
  it('converts and rounds each line, and books the base amounts', async () => {
    const c = await fxSetup();
    const id = await c.draft(c.usd('FX-1', small(c)));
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
      discount: '0',
      net: '0.38',
      tax: '0.08',
      fxUnitPrice: '0.1',
      fxDiscount: '0',
      fxNet: '0.1',
      fxTax: '0.02',
    });
    await c.post(id).expect(200);

    // Stock is worth exactly what inventory was debited, and the expense the rest.
    const stock = async (itemId: string) =>
      (await get(c.s, `/v1/inventory/stock?itemId=${itemId}`).expect(200)).body[0].value as string;
    expect([await stock(c.itemA), await stock(c.itemB)]).toEqual(['0.38', '0.38']);
    expect(Number(await closing(c, '1104'))).toBe(0.76);

    const entry = (
      await get(c.s, `/v1/accounting/journal/${(await c.read(id)).journalEntryId}`).expect(200)
    ).body;
    const payable = entry.lines.find((l: { currency: string }) => l.currency === 'USD');
    expect(payable).toMatchObject({ credit: '0.36', fxRate: RATE, creditBase: '1.38' });
    expect(entry.lines.filter((l: { currency: string }) => l.currency !== 'SAR')).toHaveLength(1);

    const vat = (
      await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-01-31').expect(200)
    ).body.purchases;
    expect(vat).toMatchObject({ net: '1.14', tax: '0.24', ledger: '0.24', other: '0.00' });

    const list = (await get(c.s, '/v1/purchases/invoices').expect(200)).body;
    expect(list[0]).toMatchObject({ currency: 'USD', total: '1.38', fxTotal: '0.36' });
  });

  it('takes a discount in the invoice currency and the rate as sent', async () => {
    const c = await fxSetup();
    // A saved rate for the day is not what the invoice uses.
    await send(c.s, 'put', '/v1/accounting/fx-rates', {
      currency: 'USD',
      date: '2027-01-10',
      rate: '9',
    }).expect(200);
    const id = await c.draft(c.usd('FX-2', [c.line(c.itemA, '10', '5', '0.5')], '3.7513'));
    await c.post(id).expect(200);
    const doc = await c.read(id);
    expect(doc).toMatchObject({ fxTotal: '56.93', total: '213.56', fxRate: '3.7513' });
    expect(doc.lines[0]).toMatchObject({
      discount: '1.88',
      fxDiscount: '0.5',
      fxNet: '49.5',
      net: '185.69',
    });
  });

  it('asks for approval on the base amount', async () => {
    const c = await fxSetup();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const approver = await join(c.s, `fx-approver-${c.o.companyId}@example.com`, roleId);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'purchases.invoice',
      name: 'All purchases',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);
    const id = await c.draft(c.usd('FX-3'));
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
    const id = await c.draft(c.invoice('FX-4'));
    expect(await c.read(id)).toMatchObject({ currency: null, fxTotal: null, total: '57.5' });
    await send(c.s, 'put', `/v1/purchases/invoices/${id}`, c.usd('FX-4')).expect(200);
    expect(await c.read(id)).toMatchObject({ currency: 'USD', fxTotal: '57.5', total: '215.63' });
    // A client that leaves the currency out must not reprice the draft in riyals.
    const blind = await send(c.s, 'put', `/v1/purchases/invoices/${id}`, c.invoice('FX-4'));
    expect(blind.body.code).toBe('FX_CURRENCY_REQUIRED');
    await send(c.s, 'put', `/v1/purchases/invoices/${id}`, {
      ...c.invoice('FX-4'),
      currency: null,
    }).expect(200);
    const back = await c.read(id);
    expect(back).toMatchObject({ currency: null, fxRate: null, fxTotal: null, total: '57.5' });
    expect(back.lines[0]).toMatchObject({ unitPrice: '5', fxUnitPrice: null, fxNet: null });
  });

  it('refuses terms and combinations it cannot book', async () => {
    const c = await fxSetup();
    const save = async (body: object) =>
      (await send(c.s, 'post', '/v1/purchases/invoices', body).expect(400)).body.code;
    const good = c.usd('FX-5');
    expect(await save({ ...good, fxRate: undefined })).toBe('FX_RATE_REQUIRED');
    expect(await save({ ...good, fxRate: '0' })).toBe('RATE_MUST_BE_POSITIVE');
    expect(await save({ ...good, currency: undefined })).toBe('FX_CURRENCY_REQUIRED');
    expect(await save({ ...good, currency: 'SAR' })).toBe('BASE_CURRENCY_HAS_NO_RATE');
    expect(await save({ ...good, currency: 'ZZZ' })).toBe('CURRENCY_UNSUPPORTED');
    const some = '1d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f';
    expect(await save({ ...good, orderId: some })).toBe('FX_ORDER_UNSUPPORTED');
    for (const link of [{ orderLineId: some }, { receiptLineId: some }]) {
      expect(await save({ ...good, lines: [{ ...good.lines[0], ...link }] })).toBe(
        'FX_ORDER_UNSUPPORTED',
      );
    }
    const packed = {
      itemId: c.itemA,
      taxCodeId: c.tax,
      pack: { unit: 'carton', factor: '12', qty: '1', unitPrice: '50' },
    };
    expect(await save({ ...good, lines: [packed] })).toBe('FX_PACK_UNSUPPORTED');
    // A purchase order stays in the company currency.
    await send(c.s, 'post', '/v1/purchases/orders', {
      supplierId: c.supplier,
      warehouseId: c.wh,
      date: '2027-01-10',
      currency: 'USD',
      fxRate: RATE,
      lines: good.lines,
    }).expect(400);
  });

  it('needs the account for exchange differences, one company at a time', async () => {
    const a = await fxSetup();
    const b = await fxSetup(false);
    const refused = await send(b.s, 'post', '/v1/purchases/invoices', b.usd('FX-6')).expect(409);
    expect(refused.body.code).toBe('FX_SETTINGS_MISSING');
    await b.draft(b.invoice('BASE-6'));

    const id = await a.draft(a.usd('FX-6'));
    await get(b.s, `/v1/purchases/invoices/${id}`).expect(404);
    await send(b.s, 'put', `/v1/purchases/invoices/${id}`, b.invoice('FX-6')).expect(404);
    await b.post(id).expect(404);
    expect((await get(b.s, '/v1/purchases/invoices').expect(200)).body).toHaveLength(1);
  });

  it('cannot be paid in the company currency', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'FX-7');
    const pay = (requestId: string, allocations: object[]) =>
      send(c.s, 'post', '/v1/purchases/payments', {
        requestId,
        supplierId: c.supplier,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: '2027-01-11',
        amount: '100',
        allocations,
      });
    const against = [{ invoiceId: id, amount: '100' }];
    const direct = await pay('2d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f', against).expect(409);
    expect(direct.body.code).toBe('FX_PAYMENT_REQUIRED');

    // An advance is money to the supplier, but cannot be set against the invoice later.
    const advance = await pay('3d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f', []).expect(201);
    const later = await send(c.s, 'post', `/v1/purchases/payments/${advance.body.id}/allocations`, {
      allocations: against,
    }).expect(409);
    expect(later.body.code).toBe('FX_PAYMENT_REQUIRED');

    // Refused when asked for, not left for the approver.
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'payer',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    await join(c.s, `fx-payer-${c.o.companyId}@example.com`, roleId);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'payments.payment',
      name: 'payments',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);
    const held = await pay('4d2f6f0a-6f0e-4c0e-9d0b-0a1b2c3d4e5f', against).expect(409);
    expect(held.body.code).toBe('FX_PAYMENT_REQUIRED');
    expect((await get(c.s, '/v1/purchases/payments/pending').expect(200)).body).toEqual([]);
  });

  it('keeps the year open while the debt is in a foreign currency', async () => {
    const c = await fxSetup();
    await posted(c, 'FX-8');
    const year = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0];
    for (const p of year.periods.slice(0, 11) as { id: string }[]) {
      await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
    }
    const res = await send(c.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, {
      retainedEarningsAccountId: c.acc['3102'],
    }).expect(409);
    expect(res.body).toMatchObject({ code: 'FX_REVALUATION_REQUIRED', currencies: ['USD'] });
  });

  it('keeps the foreign values whole in the database', async () => {
    const c = await fxSetup();
    const id = await c.draft(c.usd('FX-9'));
    const { default: pg } = await import('pg');
    const client = new pg.Client({ connectionString: db.appUrl });
    await client.connect();
    try {
      for (const set of ['fx_total = NULL', 'fx_total = fx_total + 1', 'fx_rate = 0']) {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.o.companyId]);
        await expect(
          client.query(`UPDATE purchase_invoices SET ${set} WHERE id = $1`, [id]),
        ).rejects.toMatchObject({ constraint: 'purchase_invoices_fx_check' });
        await client.query('ROLLBACK');
      }
    } finally {
      await client.end();
    }
  });
});

/** A dollar payment from the till: `parts` are [invoice, dollars], `amount` the riyals paid. */
function usdPayment(c: Fx, amount: string, parts: [string, string][], extra: object = {}) {
  const fxAmount = parts.reduce((sum, [, v]) => add(sum, v), '0');
  return {
    requestId: randomUUID(),
    supplierId: c.supplier,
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

const pay = (c: Fx, body: object) => send(c.s, 'post', '/v1/purchases/payments', body);

const openInvoices = async (c: Fx) =>
  (await get(c.s, `/v1/purchases/payments/open-invoices?supplierId=${c.supplier}`).expect(200))
    .body;

const payment = async (c: Fx, id: string) =>
  (await get(c.s, `/v1/purchases/payments/${id}`).expect(200)).body;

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

/** The supplier's balance as the statement and the aging report both show it. */
async function owed(c: Fx) {
  const statement = (
    await get(
      c.s,
      `/v1/accounting/reports/statement?party=supplier&partyId=${c.supplier}&from=2027-01-01&to=2027-12-31`,
    ).expect(200)
  ).body;
  const aging = (
    await get(c.s, '/v1/accounting/reports/aging?party=supplier&asOf=2027-12-31').expect(200)
  ).body;
  return { statement: statement.closing, aging: aging.rows[0]?.balance ?? '0.00' };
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

/** An approval policy over supplier payments, and someone who can decide. */
async function approvalOnPayments(c: Fx) {
  const roleId = (
    await send(c.s, 'post', '/v1/roles', {
      key: 'fx_payer',
      nameAr: 'معتمد',
      nameEn: 'Approver',
      permissions: [],
    }).expect(201)
  ).body.id as string;
  const approver = await join(c.s, `fx-hold-${c.o.companyId}@example.com`, roleId);
  await send(c.s, 'post', '/v1/approval-policies', {
    docType: 'payments.payment',
    name: 'payments',
    levels: [{ approverType: 'role', approverId: roleId }],
  }).expect(201);
  return approver;
}

describe('paying a foreign purchase invoice in its currency', () => {
  it('books the loss or gain between the cash and the debt', async () => {
    const c = await fxSetup();
    // 57.50 dollars owed, 215.63 riyals on the books.
    const lost = await posted(c, 'PAY-L');
    const won = await posted(c, 'PAY-G');
    expect(await openInvoices(c)).toMatchObject([
      { currency: 'USD', total: '215.63', open: '215.63', fxTotal: '57.5', fxOpen: '57.5' },
      { id: expect.any(String) },
    ]);

    const loss = await pay(c, usdPayment(c, '230', [[lost, '57.50']])).expect(201);
    const lossDoc = await payment(c, loss.body.id);
    expect(lossDoc).toMatchObject({
      amount: '230',
      currency: 'USD',
      fxAmount: '57.5',
      allocations: [{ invoiceId: lost, amount: '215.63', fxAmount: '57.5' }],
    });
    expect(await linesOf(c, lossDoc.journalEntryId)).toEqual([
      ['1101', 0, 230, 0, 230],
      ['2101', 57.5, 0, 215.63, 0],
      ['4104', 14.37, 0, 14.37, 0],
    ]);
    expect(await owed(c)).toEqual({ statement: '215.63', aging: '215.63' });

    const gain = await pay(c, usdPayment(c, '200', [[won, '57.5']])).expect(201);
    const gainDoc = await payment(c, gain.body.id);
    expect(await linesOf(c, gainDoc.journalEntryId)).toEqual([
      ['1101', 0, 200, 0, 200],
      ['2101', 57.5, 0, 215.63, 0],
      ['4104', 0, 15.63, 0, 15.63],
    ]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00' });
    expect(await openInvoices(c)).toEqual([]);
    expect(Number(await closing(c, '2101'))).toBe(0);
    expect(Number(await closing(c, '1101'))).toBe(-430);
    expect(Number(await closing(c, '4104'))).toBe(-1.26);
    const list = (await get(c.s, '/v1/purchases/payments').expect(200)).body;
    expect(list[0]).toMatchObject({ currency: 'USD', fxAmount: '57.5' });
  });

  it('takes the whole remainder with the last part, and then the year closes', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-P');
    const settled: string[] = [];
    for (const part of ['19.17', '19.17', '19.16']) {
      const res = await pay(c, usdPayment(c, '72', [[id, part]])).expect(201);
      settled.push((await payment(c, res.body.id)).allocations[0].amount);
      if (settled.length === 2) {
        expect(await openInvoices(c)).toMatchObject([{ open: '71.85', fxOpen: '19.16' }]);
      }
    }
    expect(settled).toEqual(['71.89', '71.89', '71.85']);
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00' });
    expect(Number(await closing(c, '2101'))).toBe(0);
    await closeTheYear(c);
  });

  it('settles each invoice at its own rate in one payment', async () => {
    const c = await fxSetup();
    const first = await posted(c, 'PAY-R1');
    const second = await c.draft(c.usd('PAY-R2', [c.line(c.itemA, '10', '5')], '4'));
    await c.post(second).expect(200);
    const res = await pay(
      c,
      usdPayment(c, '300', [
        [first, '57.5'],
        [second, '20'],
      ]),
    ).expect(201);
    const doc = await payment(c, res.body.id);
    expect(await linesOf(c, doc.journalEntryId)).toEqual([
      ['1101', 0, 300, 0, 300],
      ['2101', 57.5, 0, 215.63, 0],
      ['2101', 20, 0, 80, 0],
      ['4104', 4.37, 0, 4.37, 0],
    ]);
    expect(await openInvoices(c)).toMatchObject([{ id: second, open: '150', fxOpen: '37.5' }]);
    expect(await owed(c)).toEqual({ statement: '150.00', aging: '150.00' });
  });

  it('lets only what is open through when payments arrive together', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-C');
    const both = await Promise.all([1, 2].map(() => pay(c, usdPayment(c, '150', [[id, '40']]))));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body).toMatchObject({
      code: 'ALLOCATION_EXCEEDS_OPEN',
      open: '17.5',
    });
    const rest = await Promise.all([1, 2].map(() => pay(c, usdPayment(c, '40', [[id, '10']]))));
    expect(rest.map((r) => r.status).sort()).toEqual([201, 409]);
    await pay(c, usdPayment(c, '30', [[id, '7.5']])).expect(201);
    expect(await openInvoices(c)).toEqual([]);
    expect(Number(await closing(c, '2101'))).toBe(0);
  });

  it('works out a held payment when it is approved, not when it is asked for', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-H');
    const approver = await approvalOnPayments(c);
    const inbox = async () =>
      (await get(approver, '/v1/approvals/inbox').expect(200)).body as { id: string }[];
    const approve = (requestId: string) =>
      send(approver, 'post', `/v1/approvals/requests/${requestId}/approve`, {});

    const body = usdPayment(c, '80', [[id, '20']]);
    const sent = await pay(c, body).expect(201);
    expect(sent.body.status).toBe('pending_approval');
    expect((await pay(c, body).expect(201)).body.id).toBe(sent.body.id);
    for (const other of [
      { fxAmount: '21' },
      { currency: 'EUR' },
      { currency: undefined, fxAmount: undefined },
    ]) {
      const reused = await pay(c, { ...body, ...other }).expect(409);
      expect(reused.body.code).toBe('REQUEST_ID_REUSED');
    }
    const held = (await get(approver, `/v1/purchases/payments/pending/${sent.body.id}`).expect(200))
      .body;
    expect(held).toMatchObject({
      amount: '80',
      currency: 'USD',
      fxAmount: '20',
      allocations: [{ amount: null, fxAmount: '20' }],
    });
    expect((await get(c.s, '/v1/purchases/payments/pending').expect(200)).body).toMatchObject([
      { currency: 'USD', fxAmount: '20' },
    ]);
    const request = (await inbox())[0]!.id;
    const facts = (await get(approver, `/v1/approvals/requests/${request}`).expect(200)).body.facts;
    expect(facts).toMatchObject({ amount: '80', currency: 'SAR' });

    // A second request for the whole invoice is approved first: the first no longer fits.
    await pay(c, usdPayment(c, '215', [[id, '57.5']])).expect(201);
    const whole = (await inbox()).find((r) => r.id !== request)!.id;
    await approve(whole).expect(200);
    const stale = await approve(request).expect(409);
    expect(stale.body.code).toBe('INVOICE_NOT_OPEN');
    expect((await get(c.s, '/v1/purchases/payments').expect(200)).body).toHaveLength(1);
    expect(Number(await closing(c, '2101'))).toBe(0);
    expect(Number(await closing(c, '4104'))).toBe(-0.63);
  });

  it('asks for approval on the debt closed, however small the cash typed', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-S');
    const approver = await approvalOnPayments(c);
    const sent = await pay(c, usdPayment(c, '1', [[id, '57.50']])).expect(201);
    expect(sent.body.status).toBe('pending_approval');
    const request = (await get(approver, '/v1/approvals/inbox').expect(200)).body;
    expect(request).toMatchObject([{ facts: { amount: '215.63', currency: 'SAR' } }]);
  });

  it('reverses with the original amounts, and can be paid again', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-V');
    const first = await pay(c, usdPayment(c, '80', [[id, '19.17']])).expect(201);
    await pay(c, usdPayment(c, '150', [[id, '38.33']])).expect(201);
    expect(await openInvoices(c)).toEqual([]);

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
    await send(c.s, 'post', `/v1/purchases/payments/${first.body.id}/reverse`, {
      date: '2027-01-12',
      reason: 'bounced',
    }).expect(200);

    const doc = await payment(c, first.body.id);
    expect(await linesOf(c, doc.reversal.journalEntryId)).toEqual([
      ['1101', 80, 0, 80, 0],
      ['2101', 0, 19.17, 0, 71.89],
      ['4104', 0, 8.11, 0, 8.11],
    ]);
    expect(await openInvoices(c)).toMatchObject([{ open: '71.89', fxOpen: '19.17' }]);
    expect(await owed(c)).toEqual({ statement: '71.89', aging: '71.89' });

    await pay(c, usdPayment(c, '70', [[id, '19.17']])).expect(201);
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00' });
    expect(Number(await closing(c, '2101'))).toBe(0);
    await closeTheYear(c);
  });

  it('keeps the books right when a part is worth less than a halala', async () => {
    const c = await fxSetup();
    // 0.05 dollars at 0.25: 0.01 riyals in all.
    const id = await c.draft(c.usd('PAY-Z', [c.line(c.itemA, '1', '0.04')], '0.25'));
    await c.post(id).expect(200);
    await pay(c, usdPayment(c, '0.01', [[id, '0.03']])).expect(201);
    // Nothing is left in riyals, yet the dollars are still owed and listed.
    expect(await openInvoices(c)).toMatchObject([{ open: '0', fxOpen: '0.02' }]);
    const last = await pay(c, usdPayment(c, '0.01', [[id, '0.02']])).expect(201);
    const doc = await payment(c, last.body.id);
    expect(doc.allocations[0]).toMatchObject({ amount: '0', fxAmount: '0.02' });
    expect(await linesOf(c, doc.journalEntryId)).toEqual([
      ['1101', 0, 0.01, 0, 0.01],
      ['2101', 0.02, 0, 0, 0],
      ['4104', 0.01, 0, 0.01, 0],
    ]);
    expect(await openInvoices(c)).toEqual([]);
    await send(c.s, 'post', `/v1/purchases/payments/${last.body.id}/reverse`, {
      date: '2027-01-12',
      reason: 'bounced',
    }).expect(200);
    expect(await openInvoices(c)).toMatchObject([{ open: '0', fxOpen: '0.02' }]);
    await pay(c, usdPayment(c, '0.01', [[id, '0.02']])).expect(201);
    expect(Number(await closing(c, '2101'))).toBe(0);
    await closeTheYear(c);
  });

  it('refuses what it cannot book', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-X');
    const euro = await c.draft({ ...c.usd('PAY-E'), currency: 'EUR' });
    await c.post(euro).expect(200);
    const base = await c.draft(c.invoice('PAY-B'));
    await c.post(base).expect(200);
    const good = usdPayment(c, '100', [[id, '10']]);
    const code = async (body: object) => (await pay(c, body)).body.code;
    const two = (other: string) =>
      usdPayment(c, '100', [
        [id, '10'],
        [other, '10'],
      ]);

    expect(await code(two(euro))).toBe('FX_MIXED_CURRENCIES');
    expect(await code(two(base))).toBe('FX_MIXED_CURRENCIES');
    expect(await code({ ...good, currency: 'EUR' })).toBe('FX_MIXED_CURRENCIES');
    const plain = { ...good, currency: undefined, fxAmount: undefined };
    const inBase = (...ids: string[]) => ids.map((invoiceId) => ({ invoiceId, amount: '10' }));
    expect(await code({ ...plain, allocations: inBase(base, id) })).toBe('FX_MIXED_CURRENCIES');
    expect(await code({ ...plain, allocations: inBase(id) })).toBe('FX_PAYMENT_REQUIRED');
    expect(await code({ ...plain, allocations: good.allocations })).toBe('FX_CURRENCY_REQUIRED');
    expect(await code({ ...good, currency: undefined })).toBe('FX_CURRENCY_REQUIRED');

    expect(await code({ ...good, fxAmount: '11' })).toBe('FX_ADVANCE_UNSUPPORTED');
    expect(await code({ ...good, allocations: [] })).toBe('FX_ADVANCE_UNSUPPORTED');
    expect(await code({ ...good, fxAmount: '9' })).toBe('ALLOCATED_MORE_THAN_PAID');
    expect(await code({ ...good, fxAmount: undefined })).toBe('FX_AMOUNT_REQUIRED');
    expect(await code({ ...good, allocations: inBase(id) })).toBe('FX_AMOUNT_REQUIRED');
    expect(await code({ ...good, allocations: [{ ...good.allocations[0], amount: '37.5' }] })).toBe(
      'FX_AMOUNT_REQUIRED',
    );
    expect(await code(usdPayment(c, '100', [[id, '10.001']]))).toBe('AMOUNT_INVALID');
    expect(await code(usdPayment(c, '100', [[id, '0']]))).toBe('AMOUNT_INVALID');
    expect(await code({ ...good, amount: '0' })).toBe('AMOUNT_INVALID');
    expect(await code({ ...good, currency: 'SAR' })).toBe('BASE_CURRENCY_HAS_NO_RATE');
    expect(await code({ ...good, currency: 'ZZZ' })).toBe('CURRENCY_UNSUPPORTED');
    expect(await code(usdPayment(c, '100', [[id, '57.51']]))).toBe('ALLOCATION_EXCEEDS_OPEN');
    expect(await code({ ...good, date: '2027-01-09' })).toBe('PAYMENT_BEFORE_INVOICE');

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
    expect((await get(c.s, '/v1/purchases/payments').expect(200)).body).toEqual([]);

    // Booked once: the same request with other money is not the same payment.
    const paid = await pay(c, good).expect(201);
    expect((await pay(c, good).expect(201)).body.id).toBe(paid.body.id);
    for (const other of [
      { fxAmount: '11' },
      { currency: 'EUR' },
      { currency: undefined, fxAmount: undefined },
    ]) {
      expect(await code({ ...good, ...other })).toBe('REQUEST_ID_REUSED');
    }

    // Neither the payment nor an advance can be set against invoices afterwards.
    const allocate = async (paymentId: string, invoiceId: string) =>
      (
        await send(c.s, 'post', `/v1/purchases/payments/${paymentId}/allocations`, {
          allocations: [{ invoiceId, amount: '10' }],
        }).expect(409)
      ).body.code;
    expect(await allocate(paid.body.id, base)).toBe('FX_ALLOCATE_UNSUPPORTED');
    const advance = await pay(c, {
      ...plain,
      requestId: randomUUID(),
      allocations: [],
    }).expect(201);
    expect(await allocate(advance.body.id, id)).toBe('FX_PAYMENT_REQUIRED');
  });

  it('keeps a base payment free of foreign values in the database', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'PAY-D');
    const res = await pay(c, usdPayment(c, '100', [[id, '10']])).expect(201);
    const { default: pg } = await import('pg');
    const client = new pg.Client({ connectionString: db.migratorUrl });
    await client.connect();
    try {
      const refused = async (sql: string, constraint: string) => {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.o.companyId]);
        await expect(client.query(sql)).rejects.toMatchObject({ constraint });
        await client.query('ROLLBACK');
      };
      const where = `WHERE id = '${res.body.id as string}'`;
      for (const set of ['fx_amount = NULL', 'currency = NULL', 'fx_amount = 0']) {
        await refused(`UPDATE supplier_payments SET ${set} ${where}`, 'supplier_payments_fx_check');
      }
      const mine = `WHERE payment_id = '${res.body.id as string}'`;
      await refused(
        `UPDATE supplier_payment_allocations SET fx_amount = 0 ${mine}`,
        'supplier_payment_allocations_fx_check',
      );
      await refused(
        `UPDATE supplier_payment_allocations SET fx_amount = NULL, amount = 0 ${mine}`,
        'supplier_payment_allocations_amount',
      );
    } finally {
      await client.end();
    }
  });
});

const giveBack = (c: Fx, invoiceId: string, qty: string, lineNo = 1) =>
  send(c.s, 'post', '/v1/purchases/returns', {
    invoiceId,
    date: '2027-01-12',
    reason: 'damaged',
    lines: [{ invoiceLineNo: lineNo, qty }],
  });

/** A return saved and posted. */
async function returned(c: Fx, invoiceId: string, qty: string) {
  const id = (await giveBack(c, invoiceId, qty).expect(201)).body.id as string;
  await send(c.s, 'post', `/v1/purchases/returns/${id}/post`).expect(200);
  return (await get(c.s, `/v1/purchases/returns/${id}`).expect(200)).body;
}

/** What the supplier's account still holds in dollars. */
async function owedUsd(c: Fx): Promise<number> {
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: db.appUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.o.companyId]);
    const res = await client.query(
      `SELECT coalesce(sum(credit - debit), 0)::text AS v FROM journal_lines
        WHERE party_id = $1 AND currency = 'USD'`,
      [c.supplier],
    );
    await client.query('ROLLBACK');
    return Number(res.rows[0].v);
  } finally {
    await client.end();
  }
}

describe('returning goods of a foreign purchase invoice', () => {
  it('settles the last halala with the return that uses up the dollars', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'RET-H');
    await pay(c, usdPayment(c, '108', [[id, '28.75']])).expect(201);
    const doc = await returned(c, id, '5');
    // Half the lines are 107.82 riyals, but only 107.81 is still on the books.
    expect(doc).toMatchObject({
      currency: 'USD',
      fxRate: RATE,
      fxNetTotal: '25',
      fxTaxTotal: '3.75',
      fxTotal: '28.75',
      total: '107.82',
      lines: [{ net: '93.75', tax: '14.07', fxNet: '25', fxTax: '3.75' }],
    });
    const lines = await linesOf(c, doc.journalEntryId);
    expect(lines[0]).toEqual(['2101', 28.75, 0, 107.81, 0]);
    expect(lines).toContainEqual(['4104', 0.01, 0, 0.01, 0]);
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00' });
    expect(await owedUsd(c)).toBe(0);
    expect(Number(await closing(c, '2101'))).toBe(0);
    expect((await get(c.s, '/v1/purchases/returns').expect(200)).body[0]).toMatchObject({
      currency: 'USD',
      fxTotal: '28.75',
    });
    await closeTheYear(c);
  });

  it('adds up to nothing over successive returns, with a payment between', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'RET-S');
    const first = await returned(c, id, '3');
    expect(first).toMatchObject({ fxTotal: '17.25', total: '64.69' });
    expect(await linesOf(c, first.journalEntryId)).not.toContainEqual(
      expect.arrayContaining(['4104']),
    );
    expect(await openInvoices(c)).toMatchObject([{ open: '150.94', fxOpen: '40.25' }]);
    await pay(c, usdPayment(c, '50', [[id, '13.33']])).expect(201);
    await returned(c, id, '3');
    const [left] = await openInvoices(c);
    expect(left.fxOpen).toBe('9.67');
    await pay(c, usdPayment(c, '40', [[id, '9.67']])).expect(201);
    expect(await openInvoices(c)).toEqual([]);
    // The last units were paid for already: the supplier owes them back.
    const last = await returned(c, id, '4');
    expect(last).toMatchObject({ fxTotal: '23' });
    expect(await owedUsd(c)).toBe(-23);
  });

  it('closes the invoice by returns alone, then the year', async () => {
    const c = await fxSetup();
    const id = await c.draft(c.usd('RET-A', [c.line(c.itemA, '3', '0.10')]));
    await c.post(id).expect(200);
    for (let i = 0; i < 3; i += 1) await returned(c, id, '1');
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00' });
    expect(await owedUsd(c)).toBe(0);
    await closeTheYear(c);
  });

  it('is a credit with the supplier after full payment, which holds the year open', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'RET-F');
    await pay(c, usdPayment(c, '220', [[id, '57.5']])).expect(201);
    const doc = await returned(c, id, '10');
    expect((await linesOf(c, doc.journalEntryId))[0]).toEqual(['2101', 57.5, 0, 215.63, 0]);
    expect(await owedUsd(c)).toBe(-57.5);
    expect(await owed(c)).toEqual({ statement: '-215.63', aging: '-215.63' });
    expect(await openInvoices(c)).toEqual([]);
    const year = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0];
    for (const p of year.periods.slice(0, 11) as { id: string }[]) {
      await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
    }
    const res = await send(c.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, {
      retainedEarningsAccountId: c.acc['3102'],
    }).expect(409);
    expect(res.body.code).toBe('FX_REVALUATION_REQUIRED');
  });

  it('keeps the year open when a dollar credit and a dollar debt differ in riyals', async () => {
    const c = await fxSetup();
    const paid = await posted(c, 'RET-A');
    await pay(c, usdPayment(c, '220', [[paid, '57.5']])).expect(201);
    await returned(c, paid, '10');
    const later = await c.draft(c.usd('RET-B', undefined, '3.8'));
    await c.post(later).expect(200);
    expect(await owedUsd(c)).toBe(0);
    const year = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0];
    for (const p of year.periods.slice(0, 11) as { id: string }[]) {
      await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
    }
    const res = await send(c.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, {
      retainedEarningsAccountId: c.acc['3102'],
    }).expect(409);
    expect(res.body.code).toBe('FX_REVALUATION_REQUIRED');
  });
});

describe('the supplier statement in one currency', () => {
  it('follows an invoice, a payment and a return in dollars', async () => {
    const c = await fxSetup();
    const id = await posted(c, 'ST-1');
    await pay(c, usdPayment(c, '50', [[id, '13.33']])).expect(201);
    await returned(c, id, '3');
    const statement = async (query: string, from = '2027-01-01') =>
      (
        await get(
          c.s,
          `/v1/accounting/reports/statement?party=supplier&partyId=${c.supplier}&from=${from}&to=2027-12-31${query}`,
        ).expect(200)
      ).body;

    const usd = await statement('&currency=USD');
    expect(usd).toMatchObject({ currency: 'USD', opening: '0.00' });
    expect(usd.lines).toHaveLength(3);
    expect(usd.lines[1]).toMatchObject({ charge: '0.00', payment: '13.33' });
    const [open] = await openInvoices(c);
    expect(Number(usd.closing)).toBe(Number(open.fxOpen));

    const later = await statement('&currency=USD', '2027-01-12');
    expect(later.opening).toBe(usd.lines[1].balance);
    expect(later.closing).toBe(usd.closing);

    const all = await statement('');
    expect(all).not.toHaveProperty('currency');
    expect(all.closing).toBe(open.open);
    expect(
      (
        await get(
          c.s,
          `/v1/accounting/reports/statement-currencies?party=supplier&partyId=${c.supplier}`,
        ).expect(200)
      ).body,
    ).toEqual(['USD']);
  });
});
