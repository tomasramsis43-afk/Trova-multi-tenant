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
  const o = await ownerOf(`scx${seq}@example.com`, `Fx Credit ${seq}`);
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

const openInvoices = async (c: Fx) =>
  (await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200)).body;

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

const note = (invoiceId: string, qty: string, extra: object = {}) => ({
  invoiceId,
  date: '2027-01-11',
  reason: 'back',
  lines: [{ invoiceLineNo: 1, qty }],
  ...extra,
});
const draftNote = async (c: Fx, invoiceId: string, qty: string) =>
  (await send(c.s, 'post', '/v1/sales/credit-notes', note(invoiceId, qty)).expect(201)).body
    .id as string;
const postNote = (c: Fx, id: string) => send(c.s, 'post', `/v1/sales/credit-notes/${id}/post`);
const readNote = async (c: Fx, id: string) =>
  (await get(c.s, `/v1/sales/credit-notes/${id}`).expect(200)).body;
async function credit(c: Fx, invoiceId: string, qty: string) {
  const id = await draftNote(c, invoiceId, qty);
  await postNote(c, id).expect(200);
  return readNote(c, id);
}

/** A dollar invoice of goods: 3 at 5, with tax 17.25 dollars and 64.69 riyals. */
const goods = (c: Fx) => posted(c, c.usd([c.line(c.itemA, '3', '5')]));
const views = async (c: Fx, view: 'unpaid' | 'overdue' | 'paid') =>
  (await get(c.s, `/v1/sales/invoices?view=${view}&date=2027-12-31`).expect(200)).body;
const summary = async (c: Fx) =>
  (await get(c.s, '/v1/sales/invoices/summary?date=2027-12-31').expect(200)).body;
const journey = async (c: Fx, id: string) =>
  (await get(c.s, `/v1/sales/invoices/${id}/journey`).expect(200)).body;
const dbNote = async (c: Fx, id: string) => {
  const client = new pg.Client({ connectionString: db.migratorUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.o.companyId]);
    const { rows } = await client.query(
      'SELECT trim_scale(settled_base)::text AS settled FROM sales_credit_notes WHERE id = $1',
      [id],
    );
    await client.query('ROLLBACK');
    return rows[0] as { settled: string | null };
  } finally {
    await client.end();
  }
};

describe('credit notes on a foreign sales invoice', () => {
  it('takes part back in the invoice currency at its rate, and puts the goods back', async () => {
    const c = await fxSetup();
    const id = await goods(c);
    const doc = await credit(c, id, '1');
    expect(doc).toMatchObject({
      status: 'posted',
      currency: 'USD',
      fxRate: '3.75',
      fxNetTotal: '5',
      fxTaxTotal: '0.75',
      fxTotal: '5.75',
      netTotal: '18.75',
      taxTotal: '2.81',
      total: '21.56',
      lines: [{ net: '18.75', tax: '2.81', fxNet: '5', fxTax: '0.75' }],
    });
    const lines = await linesOf(c, doc.journalEntryId);
    expect(lines).toContainEqual(['1103', 0, 5.75, 0, 21.56]);
    // Stock and cost of sales move in riyals.
    expect(lines.filter((l) => l[0] === '1104')).toEqual([['1104', 5, 0, 5, 0]]);
    expect(await dbNote(c, doc.id)).toEqual({ settled: null });
    expect(await openInvoices(c)).toMatchObject([{ open: '43.13', fxOpen: '11.5' }]);
    expect(await owed(c)).toEqual({ statement: '43.13', aging: '43.13', invoices: '43.13' });
    expect(await journey(c, id)).toMatchObject({ open: '43.13', fxOpen: '11.5' });
    expect((await get(c.s, '/v1/sales/credit-notes').expect(200)).body).toMatchObject([
      { currency: 'USD', fxTotal: '5.75', total: '21.56' },
    ]);
  });

  it('closes a fully returned invoice', async () => {
    const c = await fxSetup();
    const id = await goods(c);
    const first = await credit(c, id, '1');
    const second = await credit(c, id, '2');
    expect(Number(first.total) + Number(second.total)).toBeCloseTo(64.69, 2);
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00', invoices: '0' });
    expect(await views(c, 'paid')).toMatchObject([{ id, open: '0', fxOpen: '0' }]);
    expect(Number(await closing(c, '1103'))).toBe(0);
    await closeTheYear(c);
  });

  it('counts only what is left after a partial receipt, and can then be received', async () => {
    const c = await fxSetup();
    const id = await goods(c);
    await receive(c, usdReceipt(c, '40', [[id, '10']])).expect(201);
    await credit(c, id, '1');
    // 64.69 - 37.50 received - 21.56 returned.
    expect(await openInvoices(c)).toMatchObject([{ open: '5.63', fxOpen: '1.5' }]);
    const over = await receive(c, usdReceipt(c, '10', [[id, '1.51']])).expect(409);
    expect(over.body).toMatchObject({ code: 'ALLOCATION_EXCEEDS_OPEN', open: '1.5' });
    await receive(c, usdReceipt(c, '6', [[id, '1.5']])).expect(201);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00', invoices: '0' });
    expect(Number(await closing(c, '1103'))).toBe(0);
    await closeTheYear(c);
  });

  it('takes all the base left with the note that uses up the currency', async () => {
    const c = await fxSetup();
    const id = await goods(c);
    // 5.75 dollars at 3.75 is 21.5625: three receipts leave a halala of rounding behind.
    for (const part of ['3.83', '3.83', '3.84']) {
      await receive(c, usdReceipt(c, '15', [[id, part]])).expect(201);
    }
    const before = (await openInvoices(c))[0];
    expect(before.fxOpen).toBe('5.75');
    const doc = await credit(c, id, '1');
    expect((await dbNote(c, doc.id)).settled).toBe(before.open === '21.56' ? null : before.open);
    expect(before.open).not.toBe('21.56');
    const lines = await linesOf(c, doc.journalEntryId);
    expect(lines).toContainEqual(['1103', 0, 5.75, 0, Number(before.open)]);
    expect(lines.some((l) => l[0] === '4104')).toBe(true);
    expect(await openInvoices(c)).toEqual([]);
    expect(await owed(c)).toEqual({ statement: '0.00', aging: '0.00', invoices: '0' });
    expect(Number(await closing(c, '1103'))).toBe(0);
    await closeTheYear(c);
  });

  it('keeps an invoice open while any of its currency is, with no base value left', async () => {
    const c = await fxSetup();
    // 0.05 dollars at 0.25: 0.01 riyals in all.
    const id = await invoiceOf(c, '0.25', '1', '0.04');
    await receive(c, usdReceipt(c, '0.01', [[id, '0.03']])).expect(201);
    expect(await views(c, 'unpaid')).toMatchObject([{ id, open: '0', fxOpen: '0.02' }]);
    expect(await views(c, 'overdue')).toHaveLength(1);
    expect(await views(c, 'paid')).toEqual([]);
    expect((await summary(c)).counts).toMatchObject({ unpaid: 1, overdue: 1, paid: 0 });
    expect(await journey(c, id)).toMatchObject({ open: '0', fxOpen: '0.02' });
  });

  it('refuses a note saved before another moved a rounding cent, and more than was sold', async () => {
    const c = await fxSetup();
    const id = await goods(c);
    const more = await send(c.s, 'post', '/v1/sales/credit-notes', note(id, '4')).expect(409);
    expect(more.body.code).toBe('RETURN_EXCEEDS_SOLD');
    // 3.03 dollars is 11.36 riyals: the thirds are 3.79, 3.78 and 3.79.
    const odd = await posted(c, c.usd([c.line(c.itemA, '3', '1.01')]));
    const early = await draftNote(c, odd, '1');
    await credit(c, odd, '1');
    expect((await postNote(c, early).expect(409)).body.code).toBe('CREDIT_NOTE_STALE');
    await credit(c, id, '1');
    const again = await send(c.s, 'post', '/v1/sales/credit-notes', note(id, '3')).expect(409);
    expect(again.body.code).toBe('RETURN_EXCEEDS_SOLD');
  });

  it('gives a paid invoice back as a credit of the customer at its total', async () => {
    const c = await fxSetup();
    const id = await goods(c);
    await receive(c, usdReceipt(c, '65', [[id, '17.25']])).expect(201);
    const doc = await credit(c, id, '1');
    expect(await dbNote(c, doc.id)).toEqual({ settled: null });
    expect((await owed(c)).statement).toBe('-21.56');
    expect(await openInvoices(c)).toEqual([]);
  });

  it.each(['zatca', 'eta'] as const)('is not posted while %s is on', async (provider) => {
    const c = await fxSetup();
    const id = await goods(c);
    const draft = await draftNote(c, id, '1');
    await eInvoicing(c, provider, true);
    expect((await postNote(c, draft).expect(409)).body.code).toBe('FX_EINVOICE_UNSUPPORTED');
    expect(await readNote(c, draft)).toMatchObject({ status: 'draft' });
  });

  it('keeps a base credit note as it was', async () => {
    const c = await fxSetup();
    const id = await posted(c, c.base([c.line(c.itemA, '3', '5')]));
    const doc = await credit(c, id, '1');
    expect(doc).toMatchObject({
      currency: null,
      fxRate: null,
      fxTotal: null,
      total: '5.75',
      lines: [{ fxNet: null, fxTax: null }],
    });
    expect(await dbNote(c, doc.id)).toEqual({ settled: null });
    expect((await linesOf(c, doc.journalEntryId)).some((l) => l[0] === '4104')).toBe(false);
    expect(await openInvoices(c)).toMatchObject([{ open: '11.5' }]);
    expect(await journey(c, id)).toMatchObject({ open: '11.5', fxOpen: null });
  });
});

const statementOf = (c: Fx, query = '', from = '2027-01-01') =>
  get(
    c.s,
    `/v1/accounting/reports/statement?party=customer&partyId=${c.customer}&from=${from}&to=2027-12-31${query}`,
  );
const currenciesOf = async (c: Fx) =>
  (
    await get(
      c.s,
      `/v1/accounting/reports/statement-currencies?party=customer&partyId=${c.customer}`,
    ).expect(200)
  ).body;

describe('the customer statement in one currency', () => {
  it('shows the dollar documents in dollars, and closes at what is open', async () => {
    const c = await fxSetup();
    expect(await currenciesOf(c)).toEqual([]);
    const id = await goods(c);
    // A riyal invoice stays out of the dollar statement.
    await posted(c, c.base([c.line(c.service, '10', '5')]));
    expect(await currenciesOf(c)).toEqual(['USD']);
    const first = await receive(c, usdReceipt(c, '40', [[id, '10']])).expect(201);
    await credit(c, id, '1');
    await send(c.s, 'post', `/v1/sales/receipts/${first.body.id}/reverse`, {
      date: '2027-01-12',
      reason: 'bounced',
    }).expect(200);
    await receive(c, usdReceipt(c, '20', [[id, '5']], { date: '2027-01-13' })).expect(201);

    const usd = (await statementOf(c, '&currency=USD').expect(200)).body;
    expect(usd).toMatchObject({ currency: 'USD', opening: '0.00', closing: '6.50' });
    expect(usd.lines.map((l: Record<string, string>) => [l.charge, l.payment, l.balance])).toEqual([
      ['17.25', '0.00', '17.25'],
      ['0.00', '10.00', '7.25'],
      ['0.00', '5.75', '1.50'],
      ['10.00', '0.00', '11.50'],
      ['0.00', '5.00', '6.50'],
    ]);
    const open = (await openInvoices(c)).find((i: { id: string }) => i.id === id);
    expect(Number(open.fxOpen)).toBe(Number(usd.closing));

    // What happened before the range is the opening balance.
    const later = (await statementOf(c, '&currency=USD', '2027-01-12').expect(200)).body;
    expect(later).toMatchObject({ opening: '1.50', closing: '6.50' });
    expect(later.lines).toHaveLength(2);

    // Without a currency: everything, in riyals, as before.
    const all = (await statementOf(c).expect(200)).body;
    expect(all).not.toHaveProperty('currency');
    expect(all.lines.length).toBe(usd.lines.length + 1);
    expect(all.lines[0]).toMatchObject({ charge: '64.69' });
    expect(all.closing).toBe((await owed(c)).aging);
  });

  it('takes only a supported currency other than the company one', async () => {
    const c = await fxSetup();
    const refused = async (currency: string) =>
      (await statementOf(c, `&currency=${currency}`).expect(400)).body.code;
    expect(await refused('SAR')).toBe('BASE_CURRENCY_HAS_NO_RATE');
    expect(await refused('ZZZ')).toBe('CURRENCY_UNSUPPORTED');
    await statementOf(c, '&currency=usd').expect(400);
  });
});
