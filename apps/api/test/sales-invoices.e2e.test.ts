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
import { MemoryMailer } from '../src/mail/mailer.js';
import { RemindersService } from '../src/notifications/reminders.service.js';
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
  const o = await ownerOf(`sale${seq}@example.com`, `Sales Co ${seq}`);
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

async function stockQty(s: Sess, itemId: string) {
  const rows = (await get(s, `/v1/inventory/stock?itemId=${itemId}`).expect(200)).body;
  return rows[0]?.qty ?? '0';
}

async function closing(c: { o: Co['o'] }, code: string): Promise<string> {
  const res = await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return row?.closing ?? '0.00';
}

describe('sales invoices', () => {
  it('pages through the list with limit and offset', async () => {
    const c = await setup();
    const ids = [await c.draft(c.invoice('1')), await c.draft(c.invoice('2'))];
    const page = async (offset: number) =>
      (await get(c.s, `/v1/sales/invoices?limit=1&offset=${offset}`).expect(200)).body.map(
        (r: { id: string }) => r.id,
      );
    expect([...(await page(0)), ...(await page(1))].sort()).toEqual([...ids].sort());
    expect(await page(2)).toEqual([]);
    await get(c.s, '/v1/sales/invoices?offset=-1').expect(400);
  });

  it('posting issues stock and writes one balanced entry', async () => {
    const c = await setup();
    const id = await c.draft(c.invoice('4'));
    const res = await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    expect(res.body.number).toMatch(/^INV-.+-2027-000001$/);

    const doc = (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;
    expect(doc).toMatchObject({ netTotal: '80', taxTotal: '12', total: '92' });
    expect(doc.dueDate).toBe('2027-02-09');
    const je = (await get(c.s, `/v1/accounting/journal/${doc.journalEntryId}`).expect(200)).body;
    const by = je.lines.map((l: { debitBase: string; creditBase: string }) => [
      l.debitBase,
      l.creditBase,
    ]);
    expect(by).toEqual([
      ['92.00', '0.00'],
      ['0.00', '80.00'],
      ['0.00', '12.00'],
      ['20.00', '0.00'],
      ['0.00', '20.00'],
    ]);
    expect(await stockQty(c.s, c.itemA)).toBe('6');

    const again = await send(c.s, 'post', `/v1/sales/invoices/${id}/post`);
    expect(again.status).toBe(409);
    await send(c.s, 'delete', `/v1/sales/invoices/${id}`).expect(409);
  });

  it('refuses a sale over the credit limit and leaves nothing behind', async () => {
    const c = await setup();
    const first = await c.draft(c.invoice('4'));
    await send(c.s, 'post', `/v1/sales/invoices/${first}/post`).expect(200);
    const second = await c.draft(c.invoice('5'));
    const res = await send(c.s, 'post', `/v1/sales/invoices/${second}/post`);
    expect(res.body.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(await stockQty(c.s, c.itemA)).toBe('6');
  });

  it('refuses a sale without enough stock and uses no number', async () => {
    const c = await setup();
    const big = await c.draft(c.invoice('11', '1'));
    const res = await send(c.s, 'post', `/v1/sales/invoices/${big}/post`);
    expect(res.status).toBe(409);
    expect(await stockQty(c.s, c.itemA)).toBe('10');
    const ok = await c.draft(c.invoice('1'));
    const posted = await send(c.s, 'post', `/v1/sales/invoices/${ok}/post`).expect(200);
    expect(posted.body.number).toMatch(/000001$/);
  });

  it('checks what the invoice says before it is saved', async () => {
    const c = await setup();
    const bad = async (body: object, code: string) => {
      const res = await send(c.s, 'post', '/v1/sales/invoices', body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(code);
    };
    await bad(c.invoice('0'), 'QTY_INVALID');
    await bad(c.invoice('1', '0'), 'ZERO_VALUE_INVOICE');
    const line = c.invoice('1').lines[0]!;
    await bad({ ...c.invoice('1'), lines: [{ ...line, discount: '21' }] }, 'DISCOUNT_TOO_LARGE');
  });

  it('another company cannot see or post the invoice', async () => {
    const a = await setup();
    const id = await a.draft(a.invoice('1'));
    const b = await setup();
    await get(b.s, `/v1/sales/invoices/${id}`).expect(404);
    await send(b.s, 'post', `/v1/sales/invoices/${id}/post`).expect(404);
  });

  it('a large invoice waits for approval, then posts when approved', async () => {
    const c = await setup();
    const roles = c.o.roles;
    const manager = roles.company_admin ?? Object.values(roles)[0]!;
    const approver = await join(c.s, `approver-${seq}@example.com`, manager);
    await enableMfa(approver);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'sales.invoice',
      name: 'Big sales',
      conditions: [{ field: 'amount', op: 'gte', value: '50' }],
      levels: [{ approverType: 'role', approverId: manager }],
    }).expect(201);
    const id = await c.draft(c.invoice('4'));
    const res = await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    expect(res.body.status).toBe('pending_approval');
    expect(await stockQty(c.s, c.itemA)).toBe('10');
    await send(approver, 'post', `/v1/approvals/requests/${res.body.requestId}/approve`, {}).expect(
      200,
    );
    const doc = (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;
    expect(doc.status).toBe('posted');
    expect(await stockQty(c.s, c.itemA)).toBe('6');
  });
});

describe('credit notes', () => {
  async function sold(qty = '3', unitPrice = '10.01') {
    const c = await setup();
    const invoiceId = await c.draft(c.invoice(qty, unitPrice));
    await send(c.s, 'post', `/v1/sales/invoices/${invoiceId}/post`).expect(200);
    const note = (q: string) => ({
      invoiceId,
      date: '2027-01-20',
      reason: 'Damaged',
      lines: [{ invoiceLineNo: 1, qty: q }],
    });
    const save = async (q: string) =>
      (await send(c.s, 'post', '/v1/sales/credit-notes', note(q)).expect(201)).body.id as string;
    const post = (id: string) => send(c.s, 'post', `/v1/sales/credit-notes/${id}/post`);
    return { ...c, note, save, post };
  }

  it('returns in parts add up to the invoice exactly, in money and in stock', async () => {
    const c = await sold();
    for (const q of ['1', '1', '1']) await c.post(await c.save(q)).expect(200);
    const notes = (await get(c.s, '/v1/sales/credit-notes').expect(200)).body as {
      number: string;
      total: string;
    }[];
    expect(notes.map((n) => n.number.slice(-6)).sort()).toEqual(['000001', '000002', '000003']);
    // 30.03 net + 4.50 tax on the invoice.
    const total = notes.reduce((a, n) => a + Math.round(Number(n.total) * 100), 0);
    expect(total).toBe(3453);
    expect(await stockQty(c.s, c.itemA)).toBe('10');
    expect(await closing(c, '1104')).toBe('50.00');
  });

  it('puts invoices and their returns on the VAT return, beside what the books say', async () => {
    const c = await sold('3', '10');
    await c.post(await c.save('1')).expect(200);
    const report = async (from: string, to: string) =>
      (await get(c.s, `/v1/accounting/reports/vat?from=${from}&to=${to}`).expect(200)).body;
    const jan = await report('2027-01-01', '2027-01-31');
    expect(jan.sales).toMatchObject({
      rows: [{ category: 'S', rate: '15', net: '20.00', tax: '3.00' }],
      tax: '3.00',
      other: '0.00',
      ledger: '3.00',
    });
    expect(jan.due).toBe('3.00');
    expect((await report('2027-02-01', '2027-02-28')).sales.rows).toEqual([]);

    // A manual entry on the VAT account, such as paying the authority, changes nothing due.
    const branch = ((await get(c.s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
    const entry = (
      await send(c.s, 'post', '/v1/accounting/journal', {
        branchId: branch,
        date: '2027-01-25',
        memo: 'VAT paid',
        lines: [
          { accountId: c.acc['2102'], debit: '3' },
          { accountId: c.acc['1101'], credit: '3' },
        ],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/accounting/journal/${entry}/post`).expect(200);
    const paid = await report('2027-01-01', '2027-01-31');
    expect(paid.sales).toMatchObject({ tax: '3.00', other: '-3.00', ledger: '0.00' });
    expect(paid.due).toBe('3.00');
  });

  it('gives the customer statement and ages what is still owed', async () => {
    const c = await sold('3', '10');
    await c.post(await c.save('1')).expect(200);
    const q = async (path: string) =>
      (await get(c.s, `/v1/accounting/reports/${path}`).expect(200)).body;
    const [who] = await q('parties?party=customer');
    const s = await q(`statement?party=customer&partyId=${who.id}&from=2027-01-01&to=2027-12-31`);
    expect(s).toMatchObject({
      opening: '0.00',
      closing: '23.00',
      lines: [
        { charge: '34.50', payment: '0.00', balance: '34.50' },
        { charge: '0.00', payment: '11.50', balance: '23.00' },
      ],
    });
    // Sold on 10 January: 41 days old on 20 February.
    const a = await q('aging?party=customer&asOf=2027-02-20');
    expect(a.rows).toMatchObject([
      { balance: '23.00', buckets: ['0.00', '23.00', '0.00', '0.00'] },
    ]);
    expect(a.total).toBe('23.00');
    expect((await q('aging?party=supplier&asOf=2027-02-20')).rows).toEqual([]);
    await get(
      c.s,
      '/v1/accounting/reports/statement?party=supplier&partyId=' +
        `${who.id}&from=2027-01-01&to=2027-12-31`,
    ).expect(404);

    const found = async (query: string) =>
      (await get(c.s, `/v1/sales/invoices?${query}`).expect(200)).body as { number: string }[];
    const [inv] = await found('');
    expect(await found(`number=${inv!.number.slice(-3).toLowerCase()}`)).toHaveLength(1);
    expect(await found('number=nothing-like-it')).toEqual([]);
    expect(await found('from=2027-01-10&to=2027-01-10')).toHaveLength(1);
    expect(await found('from=2027-01-11')).toEqual([]);
    await get(c.s, '/v1/sales/invoices?from=yesterday').expect(400);

    // Three sold at 10 and one returned: two net, at what they cost.
    const t = await q('trade?side=sales&by=item&from=2027-01-01&to=2027-12-31');
    expect(t.rows).toMatchObject([{ qty: '2.0000', net: '20.00' }]);
    expect(t.total).toMatchObject({ cost: '10.00', profit: '10.00' });
    const byParty = await q('trade?side=sales&by=party&from=2027-01-01&to=2027-12-31');
    expect(byParty.total).toEqual(t.total);
    expect((await q('trade?side=purchases&by=party&from=2027-01-01&to=2027-12-31')).rows).toEqual(
      expect.any(Array),
    );
    // What moved the money is what the cash balance shows.
    const flow = await q('cash-flow?from=2027-01-01&to=2027-12-31');
    expect(Number(flow.closing)).toBe(Number(flow.opening) + Number(flow.change));
    expect(flow.closing).toBe((await q('summary?date=2027-12-31')).cash);
    const centers = await q('cost-centers?from=2027-01-01&to=2027-12-31');
    expect(centers.total).toMatchObject({ revenue: '20.00', expenses: '10.00', net: '10.00' });
    const sum = await q('summary?date=2027-01-31');
    expect(sum).toMatchObject({ salesMonth: '20.00', receivable: '23.00', salesToday: '0.00' });
  });

  it('cannot return more than was sold, even from two drafts', async () => {
    const c = await sold('3', '10');
    const first = await c.save('2');
    const second = await c.save('2');
    await c.post(first).expect(200);
    const res = await c.post(second);
    expect(res.body.code).toBe('RETURN_EXCEEDS_SOLD');
    expect(await stockQty(c.s, c.itemA)).toBe('9');
    const tooMany = await send(c.s, 'post', '/v1/sales/credit-notes', c.note('2'));
    expect(tooMany.body.code).toBe('RETURN_EXCEEDS_SOLD');
  });
});

describe('expense vouchers', () => {
  it('pays an expense once, counts its tax, and takes it back when reversed', async () => {
    const c = await setup();
    const options = (await get(c.s, '/v1/accounting/expense-vouchers/options').expect(200))
      .body as {
      accounts: { id: string; type: string }[];
      taxCodes: { id: string; rate: string }[];
      branches: { id: string }[];
    };
    const expense = options.accounts.find((a) => a.type === 'expense')!.id;
    const body = {
      requestId: crypto.randomUUID(),
      date: '2027-01-20',
      branchId: options.branches[0]!.id,
      payee: 'شركة الكهرباء',
      expenseAccountId: expense,
      cashAccountId: c.acc['1101'],
      total: '115',
      taxCodeId: options.taxCodes.find((t) => t.rate === '15')!.id,
    };
    const pay = (extra: object = {}) =>
      send(c.s, 'post', '/v1/accounting/expense-vouchers', { ...body, ...extra });
    const first = (await pay().expect(201)).body;
    expect((await pay().expect(201)).body).toEqual(first);
    expect((await pay({ requestId: crypto.randomUUID(), total: '0' })).status).toBe(400);
    expect(
      (await pay({ requestId: crypto.randomUUID(), expenseAccountId: c.acc['1101'] })).body.code,
    ).toBe('ACCOUNT_INVALID');

    const list = async () =>
      (await get(c.s, '/v1/accounting/expense-vouchers').expect(200)).body as object[];
    expect(await list()).toMatchObject([
      { number: first.number, net: '100', tax: '15', total: '115', status: 'posted' },
    ]);
    const vat = async () =>
      (await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-01-31').expect(200)).body;
    expect((await vat()).purchases).toMatchObject({ net: '100.00', tax: '15.00', other: '0.00' });

    await send(c.s, 'post', `/v1/accounting/journal/${first.entryId}/reverse`, {
      date: '2027-01-21',
    }).expect(201);
    expect((await vat()).purchases).toMatchObject({ net: '0.00', tax: '0.00', other: '0.00' });
    expect(await list()).toMatchObject([{ status: 'reversed' }]);
  });
});

describe('daily reminders', () => {
  it('tells of overdue invoices and low stock once a week, to that company only', async () => {
    const c = await setup();
    const other = await setup();
    const invoice = (await send(c.s, 'post', '/v1/sales/invoices', c.invoice('1')).expect(201)).body
      .id;
    await send(c.s, 'post', `/v1/sales/invoices/${invoice}/post`).expect(200);
    await send(c.s, 'patch', `/v1/inventory/items/${c.itemA}`, { reorderLevel: '1000' }).expect(
      200,
    );
    const kinds = async (s: Sess) =>
      ((await get(s, '/v1/notifications').expect(200)).body as { items?: { kind: string }[] })
        .items ?? [];
    const jobs = app.get(RemindersService);
    const tenantId = (await get(c.s, '/v1/me/access').expect(200)).body.access.companyId as string;
    expect(await jobs.sweep()).toBeGreaterThanOrEqual(1);
    // A company still paid up on the day the reminders run.
    const owner = new pg.Client({ connectionString: db.migratorUrl });
    await owner.connect();
    await owner.query(
      "UPDATE subscriptions SET status = 'active', current_period_end = '2028-01-01' WHERE tenant_id = $1",
      [tenantId],
    );
    await owner.end();
    const later = new Date('2027-06-01T00:00:00Z');
    await jobs.remind(tenantId, later);
    await jobs.remind(tenantId, later);
    const mine = (await kinds(c.s)).map((n) => n.kind);
    expect(mine.filter((k) => k === 'sales.invoices_overdue')).toHaveLength(1);
    expect(mine.filter((k) => k === 'inventory.low_stock')).toHaveLength(1);
    expect((await kinds(other.s)).map((n) => n.kind)).not.toContain('sales.invoices_overdue');

    expect(mine).not.toContain('inventory.ledger_mismatch');
    const broken = new pg.Client({ connectionString: db.migratorUrl });
    await broken.connect();
    await broken.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
    await broken.query('UPDATE stock_balances SET value = value + 100 WHERE tenant_id = $1', [
      tenantId,
    ]);
    await broken.end();
    await jobs.remind(tenantId, new Date('2027-06-02T00:00:00Z'));
    expect((await kinds(c.s)).map((n) => n.kind)).toContain('inventory.ledger_mismatch');
  });
});

describe('receipts', () => {
  async function owing() {
    const c = await setup();
    const invoiceId = await c.draft(c.invoice('4'));
    await send(c.s, 'post', `/v1/sales/invoices/${invoiceId}/post`).expect(200);
    const receipt = (amount: string, allocated = amount) => ({
      requestId: crypto.randomUUID(),
      customerId: c.customer,
      branchId: c.branch,
      accountId: c.acc['1101']!,
      date: '2027-01-15',
      amount,
      allocations: [{ invoiceId, amount: allocated }],
    });
    const pay = (body: object) => send(c.s, 'post', '/v1/sales/receipts', body);
    const open = async () =>
      (await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200))
        .body as { open: string }[];
    return { ...c, invoiceId, receipt, pay, open };
  }

  it('pays an invoice in parts and frees the credit limit', async () => {
    const c = await owing();
    const res = await c.pay(c.receipt('50')).expect(201);
    expect(res.body.number).toMatch(/^RCV-.+-2027-000001$/);
    expect(await c.open()).toMatchObject([{ open: '42' }]);
    expect(await closing(c, '1101')).toBe('50.00');
    expect(await closing(c, '1103')).toBe('42.00');
    await c.pay(c.receipt('42')).expect(201);
    expect(await c.open()).toEqual([]);
    const flow = (
      await get(c.s, '/v1/accounting/reports/cash-flow?from=2027-01-01&to=2027-12-31').expect(200)
    ).body;
    expect(flow).toMatchObject({ opening: '0.00', change: '92.00', closing: '92.00' });
    expect(flow.sections).toMatchObject([
      { activity: 'operating', total: '92.00', lines: [{ code: '1103', amount: '92.00' }] },
      { activity: 'investing', total: '0.00' },
      { activity: 'financing', total: '0.00' },
    ]);
    const next = await c.draft(c.invoice('5'));
    await send(c.s, 'post', `/v1/sales/invoices/${next}/post`).expect(200);
  });

  it('never allocates more than is open, counting credit notes', async () => {
    const c = await owing();
    const note = (
      await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId: c.invoiceId,
        date: '2027-01-12',
        reason: 'Damaged',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    const res = await c.pay(c.receipt('70'));
    expect(res.body).toMatchObject({ code: 'ALLOCATION_EXCEEDS_OPEN', open: '69' });
    // The extra stays on the account as an advance.
    await c.pay(c.receipt('80', '69')).expect(201);
    expect(await c.open()).toEqual([]);
  });

  it('the same request sent twice takes the money once', async () => {
    const c = await owing();
    const body = c.receipt('10');
    const first = await c.pay(body).expect(201);
    const second = await c.pay(body).expect(201);
    expect(second.body).toEqual(first.body);
    expect(await closing(c, '1101')).toBe('10.00');
    expect((await c.pay({ ...body, amount: '11' })).body.code).toBe('REQUEST_ID_REUSED');
    expect((await c.pay(c.receipt('5', '6'))).body.code).toBe('ALLOCATED_MORE_THAN_RECEIVED');
    expect((await c.pay(c.receipt('1.005'))).body.code).toBe('AMOUNT_INVALID');
  });
});

describe('receipt reversal and advances', () => {
  it('an advance is allocated later, and a reversal reopens the invoice once', async () => {
    const c = await setup();
    const invoiceId = await c.draft(c.invoice('4'));
    await send(c.s, 'post', `/v1/sales/invoices/${invoiceId}/post`).expect(200);
    const receipt = (
      await send(c.s, 'post', '/v1/sales/receipts', {
        requestId: crypto.randomUUID(),
        customerId: c.customer,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: '2027-01-15',
        amount: '100',
      }).expect(201)
    ).body.id;
    const open = async () =>
      (await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200))
        .body as { open: string }[];
    const allocate = (amount: string) =>
      send(c.s, 'post', `/v1/sales/receipts/${receipt}/allocations`, {
        allocations: [{ invoiceId, amount }],
      });
    await allocate('92').expect(200);
    expect(await open()).toEqual([]);
    expect((await allocate('1')).body.code).toBe('ALREADY_ALLOCATED');

    const reverse = () =>
      send(c.s, 'post', `/v1/sales/receipts/${receipt}/reverse`, {
        date: '2027-01-20',
        reason: 'Bounced cheque',
      });
    await reverse().expect(200);
    expect(await open()).toMatchObject([{ open: '92' }]);
    expect(await closing(c, '1101')).toBe('0.00');
    expect(await closing(c, '1103')).toBe('92.00');
    expect((await reverse()).body.code).toBe('RECEIPT_REVERSED');
    expect((await allocate('1')).body.code).toBe('RECEIPT_REVERSED');
  });
});

describe('print header', () => {
  it("gives the seller's details to sales users only, for their own company", async () => {
    const a = await company();
    const b = await company();
    await send(a.o.s, 'patch', '/v1/company', {
      vatNumber: '300000000000003',
      street: 'العليا',
      buildingNo: '1234',
      logo: 'data:image/png;base64,iVBORw0KGgo=',
    }).expect(200);
    const auditor = await join(a.o.s, 'print-audit@example.com', a.o.roles.auditor!);
    const res = await get(auditor, '/v1/sales/print-header').expect(200);
    expect(res.body).toEqual({
      legalName: expect.any(String),
      tradeName: null,
      vatNumber: '300000000000003',
      crNumber: null,
      street: 'العليا',
      buildingNo: '1234',
      district: null,
      city: null,
      postalCode: null,
      logo: 'data:image/png;base64,iVBORw0KGgo=',
    });
    const other = await get(b.o.s, '/v1/sales/print-header').expect(200);
    expect(other.body.vatNumber).toBeNull();
    const role = await send(a.o.s, 'post', '/v1/roles', {
      key: 'store_only',
      nameAr: 'مخزن',
      nameEn: 'Store',
      permissions: ['inventory.items.view'],
    }).expect(201);
    const keeper = await join(a.o.s, 'print-store@example.com', role.body.id);
    await get(keeper, '/v1/sales/print-header').expect(403);
  });
});

describe('quotes and sales orders', () => {
  it('quote to order to invoice, each step once, and stock moves only at posting', async () => {
    const c = await setup();
    const quote = (await send(c.s, 'post', '/v1/sales/quotes', c.invoice('4')).expect(201)).body.id;
    const q = await send(c.s, 'post', `/v1/sales/quotes/${quote}/confirm`).expect(200);
    expect(q.body.number).toMatch(/^QUO-.+-2027-000001$/);
    const convert = (path: string, id: string) =>
      send(c.s, 'post', `/v1/sales/${path}/${id}/convert`, { date: '2027-01-12' });
    const order = (await convert('quotes', quote).expect(201)).body.id;
    expect((await convert('quotes', quote)).body.code).toBe('WRONG_STATUS');

    expect((await convert('orders', order)).body.code).toBe('WRONG_STATUS');
    const o = await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    expect(o.body.number).toMatch(/^SO-.+-2027-000001$/);
    expect((await send(c.s, 'put', `/v1/sales/orders/${order}`, c.invoice('1'))).status).toBe(409);
    const invoice = (await convert('orders', order).expect(201)).body.id;
    expect((await convert('orders', order)).body.code).toBe('ORDER_ALREADY_INVOICED');
    expect(await stockQty(c.s, c.itemA)).toBe('10');
    await send(c.s, 'post', `/v1/sales/invoices/${invoice}/post`).expect(200);
    expect(await stockQty(c.s, c.itemA)).toBe('6');
  });

  it('a discarded draft invoice frees the order; a quote is not an order', async () => {
    const c = await setup();
    const order = (await send(c.s, 'post', '/v1/sales/orders', c.invoice('1')).expect(201)).body.id;
    await get(c.s, `/v1/sales/quotes/${order}`).expect(404);
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    const make = () =>
      send(c.s, 'post', `/v1/sales/orders/${order}/convert`, { date: '2027-01-12' });
    const invoice = (await make().expect(201)).body.id;
    await send(c.s, 'delete', `/v1/sales/invoices/${invoice}`).expect(204);
    await make().expect(201);
  });

  it('invoices an order in parts, never more than was ordered', async () => {
    const c = await setup();
    const body = c.invoice('3');
    body.lines = body.lines.map((l) => ({ ...l, unitPrice: '10', discount: '1' }));
    const order = (await send(c.s, 'post', '/v1/sales/orders', body).expect(201)).body.id;
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    const make = (qty?: string) =>
      send(c.s, 'post', `/v1/sales/orders/${order}/convert`, {
        date: '2027-01-12',
        ...(qty ? { lines: [{ lineNo: 1, qty }] } : {}),
      });
    const view = async () => (await get(c.s, `/v1/sales/orders/${order}`).expect(200)).body;
    const invoice = async (id: string) =>
      (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;

    expect((await make('4')).body.code).toBe('ORDER_QTY_EXCEEDED');
    expect((await make('0')).body.code).toBe('NOTHING_TO_INVOICE');
    const first = (await make('1').expect(201)).body.id;
    expect(await view()).toMatchObject({
      status: 'confirmed',
      invoiceIds: [first],
      lines: [{ invoicedQty: '1' }],
    });
    expect((await invoice(first)).lines[0]).toMatchObject({ qty: '1', discount: '0.33' });

    expect((await send(c.s, 'post', `/v1/sales/orders/${order}/cancel`)).body.code).toBe(
      'ORDER_ALREADY_INVOICED',
    );
    expect((await make('2.5')).body.code).toBe('ORDER_QTY_EXCEEDED');
    const rest = (await make().expect(201)).body.id;
    expect(await view()).toMatchObject({ status: 'converted', invoiceIds: [first, rest] });
    expect((await invoice(rest)).lines[0]).toMatchObject({ qty: '2', discount: '0.67' });
    expect((await make()).body.code).toBe('ORDER_ALREADY_INVOICED');

    // Throwing one draft away gives back only its own quantity.
    await send(c.s, 'delete', `/v1/sales/invoices/${first}`).expect(204);
    const again = (await make().expect(201)).body.id;
    expect((await invoice(again)).lines[0]).toMatchObject({ qty: '1', discount: '0.33' });
    expect((await view()).status).toBe('converted');
  });
});

describe('price lists', () => {
  it('prices a customer from their list, and keeps companies apart', async () => {
    const c = await setup();
    const list = (await send(c.s, 'post', '/v1/sales/price-lists', { name: 'جملة' }).expect(201))
      .body.id as string;
    await send(c.s, 'post', '/v1/sales/price-lists', { name: 'جملة' }).expect(409);
    const price = (unitPrice: string | null) =>
      send(c.s, 'put', `/v1/sales/price-lists/${list}/items/${c.itemA}`, { unitPrice });
    await price('17.5').expect(200);
    await price('18').expect(200);
    await price('-1').expect(400);
    expect((await get(c.s, '/v1/sales/price-lists').expect(200)).body).toEqual([
      { id: list, name: 'جملة', isActive: true, itemCount: 1 },
    ]);

    const mine = async () =>
      (await get(c.s, `/v1/sales/price-lists/for-customer/${c.customer}`).expect(200)).body;
    expect(await mine()).toEqual([]);
    await send(c.s, 'patch', `/v1/sales/customers/${c.customer}`, { priceListId: list }).expect(
      200,
    );
    expect(await mine()).toEqual([{ itemId: c.itemA, unitPrice: '18', unitPriceGross: null }]);
    await send(c.s, 'patch', `/v1/sales/price-lists/${list}`, { isActive: false }).expect(200);
    expect(await mine()).toEqual([]);

    const other = await setup();
    await get(other.s, `/v1/sales/price-lists/${list}/items`).expect(404);
    await get(other.s, `/v1/sales/price-lists/for-customer/${c.customer}`).expect(404);
    await send(other.s, 'patch', `/v1/sales/customers/${other.customer}`, {
      priceListId: list,
    }).expect(404);
    await send(other.s, 'put', `/v1/sales/price-lists/${list}/items/${other.itemA}`, {
      unitPrice: '1',
    }).expect(404);
    expect((await get(other.s, '/v1/sales/price-lists').expect(200)).body).toEqual([]);

    await price(null).expect(200);
    expect((await get(c.s, `/v1/sales/price-lists/${list}/items`).expect(200)).body).toEqual([]);
  });

  it('takes a sheet of prices by item code, all or nothing', async () => {
    const c = await setup();
    const list = (await send(c.s, 'post', '/v1/sales/price-lists', { name: 'جملة' }).expect(201))
      .body.id as string;
    const rows = (await get(c.s, '/v1/inventory/items').expect(200)).body;
    const item = (Array.isArray(rows) ? rows : rows.items).find(
      (i: { id: string }) => i.id === c.itemA,
    );
    const load = (body: object) => send(c.s, 'post', `/v1/sales/price-lists/${list}/import`, body);
    const items = async () =>
      (await get(c.s, `/v1/sales/price-lists/${list}/items`).expect(200)).body;
    const bad = await load({
      rows: [
        { row: 2, sku: item.sku, unitPrice: '9' },
        { row: 3, sku: 'NOPE', unitPrice: '1' },
      ],
    }).expect(200);
    expect(bad.body).toEqual({ saved: 0, unknown: [{ row: 3, sku: 'NOPE' }] });
    expect(await items()).toEqual([]);
    const ok = await load({
      rows: [
        { row: 2, sku: item.sku, unitPrice: '9' },
        { row: 3, sku: item.sku, unitPrice: '8.5' },
      ],
    }).expect(200);
    expect(ok.body).toEqual({ saved: 1, unknown: [] });
    expect(await items()).toMatchObject([{ itemId: c.itemA, unitPrice: '8.5' }]);
  });

  it('only who manages sales settings changes prices', async () => {
    const c = await setup();
    const auditor = await join(c.s, 'price-audit@example.com', c.o.roles.auditor!);
    await get(auditor, '/v1/sales/price-lists').expect(200);
    await send(auditor, 'post', '/v1/sales/price-lists', { name: 'x' }).expect(403);
  });
});

describe('debit notes', () => {
  it('adds to what the customer owes without moving stock', async () => {
    const c = await setup();
    const service = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'DIFF',
        nameAr: 'فرق سعر',
        nameEn: 'Price difference',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    const original = await c.draft(c.invoice('2'));
    const note = (itemId: string, invoiceId = original, date = '2027-01-12') => ({
      ...c.invoice('1', '10', itemId),
      date,
      correction: { invoiceId, reason: 'فرق سعر' },
    });
    const create = (body: object) => send(c.s, 'post', '/v1/sales/invoices', body);
    // Only on a posted invoice.
    await create(note(service)).expect(409);
    await send(c.s, 'post', `/v1/sales/invoices/${original}/post`).expect(200);
    await create(note(c.itemA)).expect(400);
    await create(note(service, original, '2027-01-09')).expect(400);
    const other = await setup();
    await send(other.s, 'post', '/v1/sales/invoices', {
      ...other.invoice('1'),
      correction: { invoiceId: original, reason: 'x' },
    }).expect(404);

    const id = (await create(note(service)).expect(201)).body.id as string;
    // Editing keeps it a debit note, so stocked goods stay refused.
    await send(c.s, 'put', `/v1/sales/invoices/${id}`, {
      ...c.invoice('1'),
      date: '2027-01-12',
    }).expect(400);
    const stock = await stockQty(c.s, c.itemA);
    const res = await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    expect(res.body.number).toMatch(/^DBN-.+-2027-000001$/);
    expect(await stockQty(c.s, c.itemA)).toBe(stock);
    const doc = (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;
    expect(doc).toMatchObject({ total: '11.5', correctsInvoiceId: original });
    const first = (await get(c.s, `/v1/sales/invoices/${original}`).expect(200)).body;
    expect(first.debitNotes).toEqual([
      { id, number: res.body.number, status: 'posted', total: '11.5' },
    ]);
    const open = (
      await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200)
    ).body as { open: string }[];
    expect(open.map((o) => Number(o.open)).sort()).toEqual([11.5, 46]);
    // A note on a note is refused.
    await create(note(service, id)).expect(409);
  });
});

describe('selling by the carton', () => {
  /** 40 pieces in stock at cost 5, sold also by the carton of 12; no credit limit. */
  async function packed() {
    const c = await setup();
    await send(c.s, 'patch', `/v1/sales/customers/${c.customer}`, { creditLimit: null }).expect(
      200,
    );
    const more = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: c.wh,
        date: '2027-01-05',
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.itemA, qty: '30', unitCost: '5' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/inventory/adjustments/${more}/post`).expect(200);
    const units = (factor: string) =>
      send(c.s, 'put', `/v1/inventory/items/${c.itemA}/units`, {
        units: [{ unit: 'كرتونة', factor }],
      }).expect(200);
    await units('12');
    const carton = (qty = '2', unitPrice = '100', factor = '12') => ({
      unit: 'كرتونة',
      factor,
      qty,
      unitPrice,
    });
    const line = (pack: object, over: object = {}) => ({
      itemId: c.itemA,
      pack,
      taxCodeId: c.tax,
      ...over,
    });
    const body = (...lines: object[]) => ({
      customerId: c.customer,
      warehouseId: c.wh,
      date: '2027-01-10',
      lines: lines.length ? lines : [line(carton())],
    });
    const view = async (kind: string, id: string) =>
      (await get(c.s, `/v1/sales/${kind}/${id}`).expect(200)).body;
    const confirmed = async (data: object) => {
      const id = (await send(c.s, 'post', '/v1/sales/orders', data).expect(201)).body.id as string;
      await send(c.s, 'post', `/v1/sales/orders/${id}/confirm`).expect(200);
      return id;
    };
    const toInvoice = async (order: string, qty?: string) =>
      (
        await send(c.s, 'post', `/v1/sales/orders/${order}/convert`, {
          date: '2027-01-12',
          ...(qty ? { lines: [{ lineNo: 1, qty }] } : {}),
        }).expect(201)
      ).body.id as string;
    return { ...c, units, carton, line, body, view, confirmed, toInvoice };
  }

  it('keeps base quantity and price, and returns add up to the exact net and tax', async () => {
    const c = await packed();
    const items = (await get(c.s, '/v1/inventory/items').expect(200)).body;
    expect(items.map((i: { units: object[] }) => i.units)).toEqual([
      [{ unit: 'كرتونة', factor: '12' }],
      [],
    ]);
    const id = await c.draft(c.body());
    await send(c.s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    const doc = await c.view('invoices', id);
    expect(doc).toMatchObject({ netTotal: '200', taxTotal: '30', total: '230' });
    expect(doc.lines[0]).toMatchObject({
      qty: '24',
      unitPrice: '8.333333',
      net: '200',
      pack: { unit: 'كرتونة', factor: '12', qty: '2', unitPrice: '100' },
    });
    expect(doc.lines[0]).not.toHaveProperty('packQty');
    expect(await stockQty(c.s, c.itemA)).toBe('16');
    const je = (await get(c.s, `/v1/accounting/journal/${doc.journalEntryId}`).expect(200)).body;
    const sum = (key: 'debitBase' | 'creditBase') =>
      je.lines.reduce(
        (a: number, l: Record<string, string>) => a + Math.round(Number(l[key]) * 100),
        0,
      );
    expect([sum('debitBase'), sum('creditBase')]).toEqual([35000, 35000]);

    const returned = [];
    for (const qty of ['1', '23']) {
      const note = (
        await send(c.s, 'post', '/v1/sales/credit-notes', {
          invoiceId: id,
          date: '2027-01-20',
          reason: 'Damaged',
          lines: [{ invoiceLineNo: 1, qty }],
        }).expect(201)
      ).body.id;
      await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
      returned.push(await c.view('credit-notes', note));
    }
    expect(returned.map((n) => [n.netTotal, n.taxTotal])).toEqual([
      ['8.33', '1.25'],
      ['191.67', '28.75'],
    ]);
    expect(await stockQty(c.s, c.itemA)).toBe('40');
  });

  it('a confirmed order keeps its factor after the item changes', async () => {
    const c = await packed();
    const quote = (await send(c.s, 'post', '/v1/sales/quotes', c.body()).expect(201)).body.id;
    await send(c.s, 'post', `/v1/sales/quotes/${quote}/confirm`).expect(200);
    await c.units('10');
    const order = (
      await send(c.s, 'post', `/v1/sales/quotes/${quote}/convert`, { date: '2027-01-12' }).expect(
        201,
      )
    ).body.id;
    // Saving over the draft keeps the carton of twelve it came with.
    const edited = await send(c.s, 'put', `/v1/sales/orders/${order}`, c.body());
    expect(edited.status).toBe(200);
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    const invoice = await c.view('invoices', await c.toInvoice(order));
    expect(invoice.lines[0]).toMatchObject({ qty: '24', net: '200', pack: c.carton() });
    expect((await c.view('orders', order)).lines[0]).toMatchObject({ pack: c.carton() });
    const stale = await send(c.s, 'post', '/v1/sales/invoices', c.body()).expect(409);
    expect(stale.body.code).toBe('UNIT_CHANGED');
  });

  it('invoices part of a packed order in cartons when it can, else in pieces', async () => {
    const c = await packed();
    const order = await c.confirmed(c.body());
    const lines = [];
    for (const qty of ['12', '5', '7']) {
      lines.push((await c.view('invoices', await c.toInvoice(order, qty))).lines[0]);
    }
    expect(lines[0]).toMatchObject({ qty: '12', net: '100', pack: c.carton('1') });
    expect(lines[1]).toMatchObject({ qty: '5', unitPrice: '8.333333', net: '41.67', pack: null });
    expect(lines[2]).toMatchObject({ qty: '7', net: '58.33', pack: null });
    expect((await c.view('orders', order)).status).toBe('converted');
  });

  it('a whole discount on a packed line leaves no piastre behind', async () => {
    const c = await packed();
    const order = await c.confirmed(
      c.body(c.line(c.carton(), { discount: '200' }), {
        itemId: c.itemB,
        qty: '1',
        unitPrice: '10',
        taxCodeId: c.tax,
      }),
    );
    const invoice = await c.view('invoices', await c.toInvoice(order));
    expect(invoice.lines[0]).toMatchObject({ discount: '200', net: '0', tax: '0' });
    expect(invoice.lines[1]).toMatchObject({ net: '10', pack: null });
  });

  it('refuses both shapes, an unknown unit, a stale factor and an inexact quantity', async () => {
    const c = await packed();
    const refused = async (line: object) =>
      (await send(c.s, 'post', '/v1/sales/invoices', c.body(line))).body.code as string;
    for (const path of ['invoices', 'orders', 'quotes']) {
      await send(
        c.s,
        'post',
        `/v1/sales/${path}`,
        c.body(c.line(c.carton(), { qty: '24', unitPrice: '8' })),
      ).expect(400);
    }
    expect(await refused(c.line({ ...c.carton(), unit: 'دستة' }))).toBe('UNIT_NOT_FOUND');
    expect(await refused(c.line(c.carton('2', '100', '6')))).toBe('UNIT_CHANGED');
    await c.units('0.333333');
    expect(await refused(c.line(c.carton('0.5555', '100', '0.333333')))).toBe('UNIT_QTY_INEXACT');
    expect(await refused(c.line(c.carton('0', '100', '0.333333')))).toBe('QTY_INVALID');
  });
});

describe('prices with the tax inside', () => {
  async function shelf() {
    const c = await setup();
    await send(c.s, 'patch', `/v1/sales/customers/${c.customer}`, { creditLimit: null }).expect(
      200,
    );
    const tax14 = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S14',
        nameAr: 'أربعة عشر',
        nameEn: 'Fourteen',
        rate: '14',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const line = (qty: string, unitPrice: string, over: object = {}) => ({
      itemId: c.itemA,
      qty,
      unitPrice,
      taxCodeId: c.tax,
      priceIncludesTax: true,
      ...over,
    });
    const body = (...lines: object[]) => ({
      customerId: c.customer,
      warehouseId: c.wh,
      date: '2027-01-10',
      lines,
    });
    const view = async (kind: string, id: string) =>
      (await get(c.s, `/v1/sales/${kind}/${id}`).expect(200)).body;
    const confirmed = async (data: object) => {
      const id = (await send(c.s, 'post', '/v1/sales/orders', data).expect(201)).body.id as string;
      await send(c.s, 'post', `/v1/sales/orders/${id}/confirm`).expect(200);
      return id;
    };
    const toInvoice = async (order: string, qty?: string) =>
      (
        await send(c.s, 'post', `/v1/sales/orders/${order}/convert`, {
          date: '2027-01-12',
          ...(qty ? { lines: [{ lineNo: 1, qty }] } : {}),
        }).expect(201)
      ).body.id as string;
    return { ...c, tax14, line, body, view, confirmed, toInvoice };
  }

  it('charges exactly what was typed', async () => {
    const c = await shelf();
    for (const [line, total] of [
      [c.line('1', '10'), '10'],
      [c.line('1', '10', { taxCodeId: c.tax14 }), '10'],
      [c.line('1', '0.99'), '0.99'],
      [c.line('3', '10', { discount: '0.99' }), '29.01'],
      [c.line('3', '10', { discount: '5', taxCodeId: c.tax14 }), '25'],
      [c.line('1.5', '10'), '15'],
    ] as const) {
      const doc = await c.view('invoices', await c.draft(c.body(line)));
      expect(doc.total).toBe(total);
      expect(doc.lines[0]).toMatchObject({ grossUnitPrice: line.unitPrice });
    }
    const fx = await send(c.s, 'post', '/v1/sales/invoices', {
      ...c.body(c.line('1', '10')),
      currency: 'USD',
      fxRate: '3.75',
    }).expect(400);
    expect(fx.body.code).toBe('PRICE_INCLUDES_TAX_UNSUPPORTED');
  });

  it('keeps the price from quote to order to invoices in parts, and returns all of it', async () => {
    const c = await shelf();
    const quote = (
      await send(
        c.s,
        'post',
        '/v1/sales/quotes',
        c.body(c.line('3', '10', { discount: '5' })),
      ).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/sales/quotes/${quote}/confirm`).expect(200);
    const order = (
      await send(c.s, 'post', `/v1/sales/quotes/${quote}/convert`, { date: '2027-01-12' }).expect(
        201,
      )
    ).body.id;
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    expect(await c.view('orders', order)).toMatchObject({
      total: '25',
      lines: [{ grossUnitPrice: '10', grossDiscount: '5', unitPrice: '8.695652' }],
    });
    const first = await c.toInvoice(order, '1');
    const second = await c.toInvoice(order, '2');
    const docs = [await c.view('invoices', first), await c.view('invoices', second)];
    expect(docs.map((d) => [d.total, d.lines[0].grossDiscount])).toEqual([
      ['8.34', '1.66'],
      ['16.66', '3.34'],
    ]);

    await send(c.s, 'post', `/v1/sales/invoices/${second}/post`).expect(200);
    const returned = [];
    for (const qty of ['1', '1']) {
      const note = (
        await send(c.s, 'post', '/v1/sales/credit-notes', {
          invoiceId: second,
          date: '2027-01-20',
          reason: 'Damaged',
          lines: [{ invoiceLineNo: 1, qty }],
        }).expect(201)
      ).body.id;
      await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
      returned.push((await c.view('credit-notes', note)).total);
    }
    expect(returned).toEqual(['8.33', '8.33']);
  });

  it('carries a discount across a draft re-typed before tax', async () => {
    const c = await shelf();
    const order = await c.confirmed(c.body(c.line('3', '10', { discount: '5' })));
    const first = await c.toInvoice(order, '1');
    // 1.66 with the tax inside, typed again before tax.
    await send(
      c.s,
      'put',
      `/v1/sales/invoices/${first}`,
      c.body({
        itemId: c.itemA,
        qty: '1',
        unitPrice: '8.695652',
        discount: '1.443478',
        taxCodeId: c.tax,
      }),
    ).expect(200);
    const rest = await c.view('invoices', await c.toInvoice(order));
    expect(rest.lines[0]).toMatchObject({ grossDiscount: '3.34' });
    expect(rest.total).toBe('16.66');
  });

  it('invoices part of a gross pack line in pieces', async () => {
    const c = await shelf();
    await send(c.s, 'put', `/v1/inventory/items/${c.itemA}/units`, {
      units: [{ unit: 'كرتونة', factor: '12' }],
    }).expect(200);
    const pack = { unit: 'كرتونة', factor: '12', qty: '1', unitPrice: '120' };
    const order = await c.confirmed(
      c.body({ itemId: c.itemA, pack, taxCodeId: c.tax, priceIncludesTax: true }),
    );
    expect(await c.view('orders', order)).toMatchObject({
      total: '120',
      lines: [{ grossUnitPrice: '120', unitPrice: '8.695652', pack: { unitPrice: '104.347826' } }],
    });
    const part = await c.view('invoices', await c.toInvoice(order, '5'));
    expect(part.lines[0]).toMatchObject({ grossUnitPrice: '10', pack: null });
    const rest = await c.view('invoices', await c.toInvoice(order));
    expect([part.total, rest.total]).toEqual(['50', '70']);
  });

  it('holds a list price with the tax inside, following the item tax rate', async () => {
    const c = await shelf();
    await send(c.s, 'patch', `/v1/inventory/items/${c.itemA}`, {
      saleTaxCodeId: c.tax,
      salePriceGross: '12',
    }).expect(200);
    const list = (await send(c.s, 'post', '/v1/sales/price-lists', { name: 'محل' }).expect(201))
      .body.id as string;
    await send(c.s, 'patch', `/v1/sales/customers/${c.customer}`, { priceListId: list }).expect(
      200,
    );
    const url = `/v1/sales/price-lists/${list}/items/${c.itemA}`;
    await send(c.s, 'put', url, { unitPrice: '1', unitPriceGross: '1' }).expect(400);
    await send(c.s, 'put', url, {}).expect(400);
    const rows = async () =>
      (await get(c.s, `/v1/sales/price-lists/${list}/items`).expect(200)).body;
    await send(c.s, 'put', url, { unitPriceGross: '10' }).expect(200);
    expect(await rows()).toMatchObject([
      { unitPrice: '8.695652', unitPriceGross: '10', salePriceGross: '12' },
    ]);
    await send(c.s, 'patch', `/v1/inventory/items/${c.itemA}`, {
      saleTaxCodeId: c.tax14,
    }).expect(200);
    expect(
      (await get(c.s, `/v1/sales/price-lists/for-customer/${c.customer}`).expect(200)).body,
    ).toEqual([{ itemId: c.itemA, unitPrice: '8.77193', unitPriceGross: '10' }]);
    await send(c.s, 'put', url, { unitPrice: '9' }).expect(200);
    expect(await rows()).toMatchObject([{ unitPrice: '9', unitPriceGross: null }]);
    await send(c.s, 'post', `/v1/sales/price-lists/${list}/import`, {
      rows: [{ row: 1, sku: 'A', unitPrice: '11.40' }],
      pricesIncludeTax: true,
    }).expect(200);
    expect(await rows()).toMatchObject([{ unitPrice: '10', unitPriceGross: '11.4' }]);
  });
});
