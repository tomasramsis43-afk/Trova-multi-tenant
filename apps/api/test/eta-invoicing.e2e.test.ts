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
import { OutsideCallService } from '../src/integrations/outside-call.service.js';
import { JobWorker } from '../src/jobs/worker.service.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { FakeEta, sumsWrong } from './eta-fake.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;
let sql: pg.Client;
const eta = new FakeEta();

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
  countryCode: string,
): Promise<{ s: Sess; companyId: string; roles: Record<string, string> }> {
  const s = await signUpAndIn(email);
  const created = await send(s, 'post', '/v1/companies', {
    legalName: company,
    countryCode,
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
      ETA_ENVIRONMENTS: 'preprod',
    }),
  );
  await app.init();
  mailer = app.get(MemoryMailer);
  app.get(OutsideCallService).fetcher = (url, init) => eta.fetch(url, init);
  sql = new pg.Client({ connectionString: db.migratorUrl });
  await sql.connect();
}, 120_000);

afterAll(async () => {
  await sql?.end();
  await app?.close();
  await db?.drop();
});

beforeEach(() => {
  mailer.sent.length = 0;
  eta.reset();
  app.get(RateLimiter).clear();
});

async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
const NUMBER = '100200300';
const ADDRESS = { street: 'شارع التحرير', buildingNo: '12', district: 'الدقي', city: 'الجيزة' };
let seq = 0;

/** A company ready to sell a service, with a private and a business customer. */
async function company(countryCode = 'EG') {
  seq += 1;
  const { s } = await ownerOf(`eta${seq}@example.com`, `شركة ${seq}`, countryCode);
  await send(s, 'post', '/v1/accounting/setup', {
    firstYearStart: `${TODAY.slice(0, 4)}-01-01`,
  }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const account = (type: string) =>
    accounts.find((a) => a.type === type && a.isPostable && !a.controlKind)!.id;
  const created = async (path: string, data: object) =>
    (await send(s, 'post', path, data).expect(201)).body.id as string;
  const branchId = (await get(s, '/v1/branches').expect(200)).body[0].id as string;
  const label = (n: string) => ({ code: n, nameAr: n, nameEn: n });
  const warehouseId = await created('/v1/inventory/warehouses', { branchId, ...label('MAIN') });
  const itemId = await created('/v1/inventory/items', {
    sku: 'SRV',
    nameAr: 'خدمة',
    nameEn: 'Service',
    baseUnit: 'pcs',
    isStocked: false,
  });
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: account('revenue'),
    returnsAccountId: account('revenue'),
    cogsAccountId: account('expense'),
  }).expect(200);
  const taxCodeId = await created('/v1/sales/tax-codes', {
    ...label('S14'),
    rate: '14',
    category: 'S',
  });
  const person = await created('/v1/sales/customers', label('P'));
  const business = await created('/v1/sales/customers', {
    ...label('B'),
    vatNumber: '311-222-333',
    ...ADDRESS,
  });
  const invoice = async (customerId: string, over: object = {}) => {
    const id = await created('/v1/sales/invoices', {
      customerId,
      warehouseId,
      date: TODAY,
      lines: [{ itemId, qty: '2', unitPrice: '50', discount: '10', taxCodeId, ...over }],
    });
    await send(s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    return id;
  };
  const note = async (invoiceId: string, qty = '1') => {
    const id = await created('/v1/sales/credit-notes', {
      invoiceId,
      date: TODAY,
      reason: 'رد',
      lines: [{ invoiceLineNo: 1, qty }],
    });
    await send(s, 'post', `/v1/sales/credit-notes/${id}/post`).expect(200);
    return id;
  };
  const eInvoice = async (id: string, kind = 'invoices') =>
    (await get(s, `/v1/sales/${kind}/${id}`).expect(200)).body.eInvoice;
  return { s, created, label, person, business, invoice, note, eInvoice, itemId, branchId };
}

const seller = (s: Sess, vatNumber = '100-200-300') =>
  send(s, 'patch', '/v1/company', { vatNumber, ...ADDRESS }).expect(200);
const connect = (s: Sess, clientSecret = 'hush-hush') =>
  send(s, 'post', '/v1/e-invoicing/eta/connect', {
    environment: 'preprod',
    clientId: 'client-1',
    clientSecret,
    activityCode: '4620',
  });
const turn = (s: Sess, enabled: boolean, acknowledged?: boolean) =>
  send(s, 'put', '/v1/e-invoicing/eta/switch', { enabled, acknowledged });
const codes = (s: Sess, body: object) => send(s, 'put', '/v1/e-invoicing/eta/codes', body);
const coded = (id: string) => ({
  items: [{ id, codeType: 'EGS', code: `EG-${NUMBER}-SRV`, unit: 'EA' }],
});
const retry = (s: Sess, id: string) => send(s, 'post', `/v1/e-invoicing/eta/documents/${id}/retry`);

async function live() {
  const c = await company();
  await seller(c.s);
  await codes(c.s, coded(c.itemId)).expect(204);
  await connect(c.s).expect(200);
  await turn(c.s, true).expect(200);
  eta.reset();
  return c;
}

/** Runs what is due, after bringing forward the jobs that wait: once, or until nothing is left. */
async function work(rounds = 4): Promise<void> {
  const jobs = app.get(JobWorker);
  for (let i = 0; i < rounds; i += 1) {
    await sql.query(
      `UPDATE jobs SET run_at = now() WHERE queue = 'e_invoicing.eta' AND status = 'queued'`,
    );
    if ((await jobs.runOnce()) === 0) return;
  }
}

describe('connecting to ETA', () => {
  it('stays off until an Egyptian company completes its details, connects and switches on', async () => {
    const c = await company();
    const state = async () =>
      (await get(c.s, '/v1/me/access').expect(200)).body.access.eInvoicing as string;
    expect(await state()).toBe('off');
    const id = await c.invoice(c.person);
    await work();
    expect(await c.eInvoice(id)).toBeNull();

    expect((await turn(c.s, true)).body.code).toBe('ETA_NOT_CONNECTED');
    const incomplete = await connect(c.s);
    expect(incomplete.status).toBe(409);
    expect(incomplete.body.problems.map((p: { code: string }) => p.code)).toEqual([
      'ETA_SELLER_NUMBER_INVALID',
      'ETA_SELLER_ADDRESS_INCOMPLETE',
    ]);
    expect(eta.requests).toHaveLength(0);

    await seller(c.s);
    expect((await connect(c.s, 'wrong')).body.code).toBe('ETA_CREDENTIALS_REFUSED');
    eta.next('/connect/token', 'down');
    const down = await connect(c.s);
    expect([down.status, down.body.code]).toEqual([502, 'ETA_UNREACHABLE']);
    expect((await get(c.s, '/v1/e-invoicing/eta').expect(200)).body.connection).toBeNull();

    const done = await connect(c.s).expect(200);
    expect(done.body).toMatchObject({
      applicable: true,
      enabled: false,
      connection: { environment: 'preprod', registrationNumber: NUMBER, activityCode: '4620' },
      gaps: { seller: [], itemCount: 1, taxCodes: [], customerCount: 0 },
    });
    await turn(c.s, true).expect(200);
    expect(await state()).toBe('test');
    expect((await turn(c.s, false)).body.code).toBe('ACK_REQUIRED');
    await turn(c.s, false, true).expect(200);
    expect(await state()).toBe('off');
  });

  it('refuses a debit note while on: its document is not built', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    const doc = (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;
    const res = await send(c.s, 'post', '/v1/sales/invoices', {
      customerId: doc.customerId,
      warehouseId: doc.warehouseId,
      date: doc.date,
      lines: [{ itemId: c.itemId, qty: '1', unitPrice: '5', taxCodeId: doc.lines[0].taxCodeId }],
      correction: { invoiceId: id, reason: 'فرق سعر' },
    }).expect(409);
    expect(res.body.code).toBe('DEBIT_NOTE_ETA');
  });

  it('is for Egyptian companies only', async () => {
    const c = await company('SA');
    const res = await connect(c.s);
    expect([res.status, res.body.code]).toEqual([409, 'ETA_COUNTRY']);
    expect((await get(c.s, '/v1/e-invoicing/eta').expect(200)).body.applicable).toBe(false);
    expect(eta.requests).toHaveLength(0);
  });

  it('never shows or logs a secret', async () => {
    const c = await live();
    await c.invoice(c.business);
    await work();
    for (const path of ['/v1/e-invoicing/eta', '/v1/e-invoicing/eta/calls', '/v1/audit-log']) {
      const text = JSON.stringify((await get(c.s, path).expect(200)).body);
      expect(text).not.toMatch(/hush|client-1|tok-1|secret/i);
    }
    const calls = (await get(c.s, '/v1/e-invoicing/eta/calls').expect(200)).body;
    expect(calls.map((x: { operation: string }) => x.operation)).toEqual([
      'result',
      'submit',
      'sign_in',
    ]);
    const { rows } = await sql.query(
      `SELECT client_id_enc, client_secret_enc FROM eta_connections`,
    );
    expect(JSON.stringify(rows)).not.toMatch(/hush|client-1/);
  });

  it('only people with the permission connect, switch, set codes or send again', async () => {
    const c = await live();
    const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
    const auditor = await join(
      c.s,
      `etaaud${seq}@example.com`,
      roles.find((r) => r.key === 'auditor')!.id,
    );
    await get(auditor, '/v1/e-invoicing/eta').expect(200);
    await connect(auditor).expect(403);
    await turn(auditor, false, true).expect(403);
    await codes(auditor, coded(c.itemId)).expect(403);
    await send(auditor, 'post', '/v1/e-invoicing/eta/documents/retry').expect(403);
  });

  it('takes codes for our own items only, in the shape the authority uses', async () => {
    const c = await live();
    const item = { id: c.itemId, codeType: 'EGS', unit: 'EA' };
    const other = await codes(c.s, { items: [{ ...item, code: 'EG-999999999-SRV' }] });
    expect([other.status, other.body.code]).toEqual([400, 'ETA_CODE_NOT_OURS']);
    await codes(c.s, { items: [{ ...item, code: 'SRV' }] }).expect(400);
    await codes(c.s, { items: [{ ...item, codeType: 'GS1', code: '622300000001' }] }).expect(204);
    const stranger = await company();
    await seller(stranger.s);
    await codes(stranger.s, coded(c.itemId)).expect(404);
    const listed = await get(c.s, '/v1/e-invoicing/eta/codes').expect(200);
    expect(listed.body.items).toMatchObject([
      { sku: 'SRV', etaCodeType: 'GS1', etaCode: '622300000001', etaUnit: 'EA' },
    ]);
    expect((await get(c.s, '/v1/e-invoicing/eta/codes?missing=1').expect(200)).body.items).toEqual(
      [],
    );
  });
});

describe('issuing to ETA', () => {
  it('sends an invoice after posting and waits for the verdict', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    // Posting never waits for ETA.
    expect(await c.eInvoice(id)).toMatchObject({ authority: 'eta', status: 'pending' });
    expect(eta.requests).toHaveLength(0);
    await work(1);
    expect(await c.eInvoice(id)).toMatchObject({ status: 'submitted' });
    await work();
    const doc = await c.eInvoice(id);
    expect(doc).toMatchObject({ status: 'valid', problems: [], uuid: eta.received[0]!.uuid });

    const sent = eta.received[0]!.doc;
    expect(sent).toMatchObject({
      documentType: 'I',
      documentTypeVersion: '0.9',
      taxpayerActivityCode: '4620',
      issuer: {
        type: 'B',
        id: NUMBER,
        address: { branchID: '0', country: 'EG', governate: 'الجيزة', regionCity: 'الدقي' },
      },
      receiver: { type: 'B', id: '311222333', name: 'B', address: { buildingNumber: '12' } },
      // 2 x 50 less 10, plus 14%.
      netAmount: 90,
      totalAmount: 102.6,
    });
    expect(sent.invoiceLines[0]).toMatchObject({
      itemType: 'EGS',
      itemCode: `EG-${NUMBER}-SRV`,
      unitType: 'EA',
      taxableItems: [{ taxType: 'T1', subType: 'V009', rate: 14, amount: 12.6 }],
    });
    expect(sent.dateTimeIssued).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(sent).not.toHaveProperty('signatures');
    expect(sumsWrong(sent)).toEqual([]);

    const file = await get(c.s, `/v1/e-invoicing/eta/documents/${doc.id}/file`).expect(200);
    expect(JSON.parse(file.body.json)).toEqual(sent);
    const other = await company();
    await get(other.s, `/v1/e-invoicing/eta/documents/${doc.id}/file`).expect(404);
    expect((await get(other.s, '/v1/e-invoicing/eta/documents').expect(200)).body).toEqual([]);
  });

  it('names a private buyer only from 25,000 pounds', async () => {
    const c = await live();
    await c.invoice(c.person);
    await work();
    expect(eta.received[0]!.doc.receiver).toEqual({ type: 'P' });
    const big = await c.invoice(c.person, { unitPrice: '20000' });
    await work();
    const blocked = await c.eInvoice(big);
    expect(blocked).toMatchObject({
      status: 'blocked',
      problems: [
        { code: 'ETA_BUYER_NATIONAL_ID_MISSING' },
        { code: 'ETA_BUYER_ADDRESS_INCOMPLETE' },
      ],
    });
    await send(c.s, 'patch', `/v1/sales/customers/${c.person}`, {
      idScheme: 'NID',
      idNumber: '29001011234567',
      ...ADDRESS,
    }).expect(200);
    await retry(c.s, blocked.id).expect(204);
    await work();
    expect(await c.eInvoice(big)).toMatchObject({ status: 'valid' });
    expect(eta.received[1]!.doc.receiver).toMatchObject({ type: 'P', id: '29001011234567' });
  });

  it('holds back a document whose codes are missing until someone fills them in', async () => {
    const c = await live();
    const exempt = await c.created('/v1/sales/tax-codes', {
      ...c.label('E0'),
      rate: '0',
      category: 'E',
    });
    const itemId = await c.created('/v1/inventory/items', {
      sku: 'NEW',
      nameAr: 'جديد',
      nameEn: 'New',
      baseUnit: 'pcs',
      isStocked: false,
    });
    const id = await c.invoice(c.business, { itemId, taxCodeId: exempt });
    await work();
    expect(await c.eInvoice(id)).toMatchObject({
      status: 'blocked',
      problems: [
        { code: 'ETA_ITEM_CODE_MISSING', message: 'NEW' },
        { code: 'ETA_TAX_SUBTYPE_MISSING', message: 'E0' },
      ],
    });
    expect(eta.requests).toHaveLength(0);
    expect(mailer.sent.some((m) => m.text.includes('/settings/e-invoicing'))).toBe(true);
    await codes(c.s, {
      ...coded(itemId),
      taxCodes: [{ id: exempt, subtype: 'V003' }],
      branches: [{ id: c.branchId, code: '7' }],
    }).expect(204);
    const again = await send(c.s, 'post', '/v1/e-invoicing/eta/documents/retry').expect(200);
    expect(again.body.count).toBe(1);
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'valid', problems: [] });
    expect(eta.received[0]!.doc).toMatchObject({
      issuer: { address: { branchID: '7' } },
      invoiceLines: [{ taxableItems: [{ subType: 'V003', rate: 0, amount: 0 }] }],
    });
  });

  it('sends a credit note with the number ETA gave its invoice, after that invoice', async () => {
    const c = await live();
    const id = await c.invoice(c.business, { qty: '3', discount: '10' });
    const note = await c.note(id);
    await work(8);
    expect(await c.eInvoice(note, 'credit-notes')).toMatchObject({ status: 'valid' });
    const [invoice, credit] = eta.received;
    expect(credit!.doc).toMatchObject({ documentType: 'C', references: [invoice!.uuid] });
    // A third of the discount goes back with a third of the goods.
    expect(credit!.doc.invoiceLines[0]).toMatchObject({
      quantity: 1,
      discount: { amount: 3.33333 },
    });
    expect(sumsWrong(credit!.doc)).toEqual([]);
  });

  it('a line sold by the carton reaches ETA with exactly the invoice net', async () => {
    const c = await live();
    await send(c.s, 'put', `/v1/inventory/items/${c.itemId}/units`, {
      units: [{ unit: 'كرتونة', factor: '7' }],
    }).expect(200);
    const pack = { unit: 'كرتونة', factor: '7', qty: '3', unitPrice: '100' };
    const id = await c.invoice(c.business, {
      qty: undefined,
      unitPrice: undefined,
      discount: '10.01',
      pack,
    });
    const note = await c.note(id, '1');
    await work(8);
    expect(await c.eInvoice(note, 'credit-notes')).toMatchObject({ status: 'valid' });
    const [invoice, credit] = eta.received;
    const book = async (kind: string, doc: string) =>
      Number((await get(c.s, `/v1/sales/${kind}/${doc}`).expect(200)).body.netTotal);
    // 3 x 100 less 10.01.
    expect(invoice!.doc.netAmount).toBe(289.99);
    expect(invoice!.doc.netAmount).toBe(await book('invoices', id));
    expect(credit!.doc.netAmount).toBe(await book('credit-notes', note));
    expect(invoice!.doc.invoiceLines[0]).toMatchObject({ quantity: 21 });
    expect(sumsWrong(invoice!.doc)).toEqual([]);
    expect(sumsWrong(credit!.doc)).toEqual([]);
  });

  it('a price with the tax inside reaches ETA with exactly what was paid', async () => {
    const c = await live();
    const id = await c.invoice(c.business, {
      qty: '3',
      unitPrice: '10',
      discount: '0.99',
      priceIncludesTax: true,
    });
    const note = await c.note(id, '1');
    await work(8);
    expect(await c.eInvoice(note, 'credit-notes')).toMatchObject({ status: 'valid' });
    const [invoice, credit] = eta.received;
    const book = async (kind: string, doc: string) =>
      Number((await get(c.s, `/v1/sales/${kind}/${doc}`).expect(200)).body.total);
    expect(await book('invoices', id)).toBe(29.01);
    expect(Math.abs(invoice!.doc.totalAmount - 29.01)).toBeLessThanOrEqual(0.00001001);
    expect(
      Math.abs(credit!.doc.totalAmount - (await book('credit-notes', note))),
    ).toBeLessThanOrEqual(0.00001001);
    expect(sumsWrong(invoice!.doc)).toEqual([]);
    expect(sumsWrong(credit!.doc)).toEqual([]);
  });

  it('does not send a credit note for an invoice ETA never got', async () => {
    const c = await live();
    await turn(c.s, false, true).expect(200);
    const id = await c.invoice(c.business);
    await turn(c.s, true).expect(200);
    const note = await c.note(id);
    await work();
    expect(await c.eInvoice(note, 'credit-notes')).toBeNull();
    expect(eta.requests).toHaveLength(0);
  });

  it('issues an invalid document again as a new one, and keeps the first', async () => {
    const c = await live();
    eta.verdict = 'Invalid';
    const id = await c.invoice(c.business);
    await work();
    const refused = await c.eInvoice(id);
    expect(refused).toMatchObject({
      status: 'invalid',
      problems: [{ code: '4043', message: 'كود غير مسجل - itemCode' }],
    });
    eta.verdict = 'Valid';
    await retry(c.s, refused.id).expect(204);
    await retry(c.s, refused.id).expect(409);
    await work();
    const accepted = await c.eInvoice(id);
    expect(accepted).toMatchObject({ status: 'valid' });
    expect(accepted.id).not.toBe(refused.id);
    expect((await get(c.s, '/v1/e-invoicing/eta').expect(200)).body.counts).toEqual({ valid: 1 });
    await retry(c.s, accepted.id).expect(409);
  });

  it('shows why ETA would not take a document at all', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    eta.next('/documentsubmissions', {
      status: 202,
      json: {
        submissionUUID: null,
        acceptedDocuments: [],
        rejectedDocuments: [
          {
            internalId: 'x',
            error: { code: 'E', message: 'outer', details: [{ code: 'CF302', message: 'سبب' }] },
          },
        ],
      },
    });
    await work();
    expect(await c.eInvoice(id)).toMatchObject({
      status: 'invalid',
      problems: [{ code: 'CF302', message: 'سبب' }],
    });
  });

  it('does not issue a document twice when the answer was lost', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    eta.next('/documentsubmissions', 'lost');
    await work(1);
    expect(await c.eInvoice(id)).toMatchObject({ status: 'built' });
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'valid' });
    expect(eta.received).toHaveLength(1);
    expect(eta.requests).toContain('GET /documents/search');
  });

  it('sends again when the first try never arrived, and signs in again when told to', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    eta.next('/documentsubmissions', 'down');
    await work(1);
    eta.next('/documents/search', { status: 401, json: {} });
    await work(6);
    expect(await c.eInvoice(id)).toMatchObject({ status: 'valid' });
    expect(eta.received).toHaveLength(1);
    expect(eta.requests.filter((r) => r === 'POST /connect/token')).toHaveLength(1);
  });

  it('gives up after the last try and lets a person start over', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    const last = () =>
      sql.query(
        `UPDATE jobs SET max_attempts = 1 WHERE queue = 'e_invoicing.eta' AND status = 'queued'`,
      );
    await last();
    eta.next('/documentsubmissions', { status: 500, json: {} });
    await work();
    const failed = await c.eInvoice(id);
    expect(failed).toMatchObject({ status: 'failed', problems: [{ code: 'NOT_SENT' }] });
    await retry(c.s, failed.id).expect(204);
    await work(1);
    // Received, but no verdict before the tries ran out: asked again, never sent again.
    eta.verdict = 'Submitted';
    await last();
    await work();
    const waiting = await c.eInvoice(id);
    expect(waiting).toMatchObject({ status: 'submitted', problems: [{ code: 'ETA_NO_VERDICT' }] });
    eta.verdict = 'Valid';
    await retry(c.s, waiting.id).expect(204);
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'valid', problems: [] });
    expect(eta.received).toHaveLength(1);
  });

  it('stops when the company registration number is no longer the connected one', async () => {
    const c = await live();
    await seller(c.s, '999888777');
    const id = await c.invoice(c.business);
    await work();
    expect(await c.eInvoice(id)).toMatchObject({
      status: 'blocked',
      problems: [{ code: 'ETA_SELLER_CHANGED' }],
    });
  });

  it('the database refuses to change or delete what was sent', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    await work();
    const tenantId = (await get(c.s, '/v1/company').expect(200)).body.id as string;
    const client = new pg.Client({ connectionString: db.appUrl });
    await client.connect();
    try {
      const run = async (text: string) => {
        await client.query('BEGIN');
        try {
          await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
          return await client.query(text, [id]);
        } finally {
          await client.query('ROLLBACK');
        }
      };
      expect((await run('SELECT 1 FROM eta_documents WHERE invoice_id = $1')).rowCount).toBe(1);
      await expect(
        run(`UPDATE eta_documents SET problems = '[1]' WHERE invoice_id = $1`),
      ).rejects.toThrow(/cannot change/);
      await expect(run('DELETE FROM eta_documents WHERE invoice_id = $1')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await client.end();
    }
  });
});
