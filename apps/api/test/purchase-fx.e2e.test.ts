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

  it('cannot be paid or returned', async () => {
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
    const open = async () =>
      (await get(c.s, `/v1/purchases/payments/open-invoices?supplierId=${c.supplier}`).expect(200))
        .body as unknown[];
    expect(await open()).toEqual([]);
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

    const back = await send(c.s, 'post', '/v1/purchases/returns', {
      invoiceId: id,
      date: '2027-01-12',
      reason: 'damaged',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    }).expect(409);
    expect(back.body.code).toBe('FX_RETURN_UNSUPPORTED');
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
