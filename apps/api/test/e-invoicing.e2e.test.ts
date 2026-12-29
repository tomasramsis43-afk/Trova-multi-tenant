import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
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
import { FakeZatca } from './zatca-fake.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;
let sql: pg.Client;
const zatca = new FakeZatca();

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
      ZATCA_ENVIRONMENTS: 'sandbox, production',
    }),
  );
  await app.init();
  mailer = app.get(MemoryMailer);
  app.get(OutsideCallService).fetcher = (url, init) => zatca.fetch(url, init);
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
  zatca.reset();
  app.get(RateLimiter).clear();
});

async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const VAT = '310000000100003';
const ADDRESS = {
  street: 'طريق الملك',
  buildingNo: '1234',
  district: 'العليا',
  city: 'الرياض',
  postalCode: '12345',
};
let seq = 0;

/** A Saudi company ready to sell a service, with a private and a business customer. */
async function company() {
  seq += 1;
  const { s } = await ownerOf(`einv${seq}@example.com`, `E Co ${seq}`);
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
    ...label('S15'),
    rate: '15',
    category: 'S',
  });
  const person = await created('/v1/sales/customers', label('P'));
  const business = await created('/v1/sales/customers', {
    ...label('B'),
    vatNumber: '311111111100003',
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
  const eInvoice = async (id: string, kind = 'invoices') =>
    (await get(s, `/v1/sales/${kind}/${id}`).expect(200)).body.eInvoice;
  return { s, created, label, person, business, invoice, eInvoice, itemId };
}

const seller = (s: Sess, vatNumber = VAT) =>
  send(s, 'patch', '/v1/company', { vatNumber, crNumber: '1010010000', ...ADDRESS }).expect(200);
const connect = (s: Sess, environment = 'production') =>
  send(s, 'post', '/v1/e-invoicing/connect', { environment, otp: '123456' });
const turn = (s: Sess, enabled: boolean, acknowledged?: boolean) =>
  send(s, 'put', '/v1/e-invoicing/switch', { enabled, acknowledged });

async function live() {
  const c = await company();
  await seller(c.s);
  await connect(c.s).expect(200);
  await turn(c.s, true).expect(200);
  zatca.reset();
  return c;
}

/** Runs what is due, after bringing forward the jobs that wait for another try. */
async function work(): Promise<void> {
  const jobs = app.get(JobWorker);
  await sql.query(
    `UPDATE jobs SET run_at = now() WHERE queue = 'e_invoicing.send' AND status = 'queued'`,
  );
  while ((await jobs.runOnce()) > 0) {
    // until nothing is due
  }
}

describe('connecting to ZATCA', () => {
  it('stays off, and says so, until a Saudi company connects and switches it on', async () => {
    const c = await company();
    const access = async () => (await get(c.s, '/v1/me/access').expect(200)).body.access;
    expect((await access()).eInvoicing).toBe('off');
    const id = await c.invoice(c.person);
    await work();
    expect(await c.eInvoice(id)).toBeNull();

    expect((await turn(c.s, true)).body.code).toBe('UNIT_MISSING');
    const incomplete = await connect(c.s);
    expect(incomplete.status).toBe(409);
    expect(incomplete.body.problems.map((p: { code: string }) => p.code)).toEqual([
      'SELLER_VAT_INVALID',
      'SELLER_CR_MISSING',
      'SELLER_ADDRESS_INCOMPLETE',
    ]);
    expect(zatca.requests).toHaveLength(0);

    await seller(c.s);
    const done = await connect(c.s, 'sandbox').expect(200);
    expect(done.body).toMatchObject({ enabled: false, unit: { environment: 'sandbox' } });
    expect(zatca.requests.map((r) => r.path)).toEqual([
      '/developer-portal/compliance',
      ...Array(6).fill('/developer-portal/compliance/invoices'),
      '/developer-portal/production/csids',
    ]);
    // Connected is not switched on.
    expect((await access()).eInvoicing).toBe('off');
    await turn(c.s, true).expect(200);
    expect((await access()).eInvoicing).toBe('test');
    await connect(c.s).expect(200);
    expect((await access()).eInvoicing).toBe('on');
    expect((await connect(c.s, 'sandbox')).body.code).toBe('SWITCH_OFF_FIRST');

    expect((await turn(c.s, false)).body.code).toBe('ACK_REQUIRED');
    await turn(c.s, false, true).expect(200);
    expect((await access()).eInvoicing).toBe('off');
  });

  it('refuses an environment the server has not opened', async () => {
    const c = await company();
    await seller(c.s);
    const res = await connect(c.s, 'simulation');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('E_INVOICING_NOT_AVAILABLE');
    expect(zatca.requests).toHaveLength(0);
  });

  it('leaves nothing behind when ZATCA refuses, does not answer or signs another key', async () => {
    const c = await company();
    await seller(c.s);
    zatca.next('/compliance', { status: 400, json: { code: 'Invalid-OTP', message: 'bad otp' } });
    const refused = await connect(c.s);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'ZATCA_REFUSED',
      problems: [{ code: 'Invalid-OTP', message: 'bad otp' }],
    });
    zatca.next('/compliance/invoices', {
      status: 400,
      json: { validationResults: { errorMessages: [{ code: 'BR-1', message: 'no' }] } },
    });
    expect((await connect(c.s)).body.problems).toEqual([{ code: 'BR-1', message: 'no' }]);
    zatca.next('/production/csids', 'down');
    const down = await connect(c.s);
    expect(down.status).toBe(502);
    expect(down.body.code).toBe('ZATCA_UNREACHABLE');
    zatca.wrongKey = true;
    expect((await connect(c.s)).body.problems).toEqual([{ code: 'CERTIFICATE_MISMATCH' }]);
    expect((await get(c.s, '/v1/e-invoicing').expect(200)).body.unit).toBeNull();
  });

  it('never shows or logs a secret', async () => {
    const c = await live();
    await c.invoice(c.person);
    await work();
    const overview = JSON.stringify((await get(c.s, '/v1/e-invoicing').expect(200)).body);
    const calls = JSON.stringify((await get(c.s, '/v1/e-invoicing/calls').expect(200)).body);
    const audit = JSON.stringify((await get(c.s, '/v1/audit-log').expect(200)).body);
    for (const text of [overview, calls, audit]) {
      expect(text).not.toMatch(/secret|token|123456|PRIVATE KEY|key_enc/i);
    }
    expect(JSON.parse(calls)[0]).toMatchObject({ operation: 'report', outcome: 'ok' });
  });

  it('only people with the permission connect, switch or send again', async () => {
    const c = await live();
    const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
    const auditor = await join(
      c.s,
      `aud${seq}@example.com`,
      roles.find((r) => r.key === 'auditor')!.id,
    );
    await get(auditor, '/v1/e-invoicing').expect(200);
    await connect(auditor).expect(403);
    await turn(auditor, false, true).expect(403);
    await send(auditor, 'post', '/v1/e-invoicing/documents/retry').expect(403);
  });
});

describe('issuing e-invoices', () => {
  it('sends an advance invoice as 386 and its release as a credit note on it', async () => {
    const c = await live();
    const get1 = async (path: string) => (await get(c.s, path).expect(200)).body;
    const branchId = (await get1('/v1/branches'))[0].id;
    const accounts = (await get1('/v1/accounting/accounts')) as { code: string; id: string }[];
    const taxCodeId = (await get1('/v1/sales/tax-codes'))[0].id;
    const receipt = await c.created('/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: c.business,
      branchId,
      accountId: accounts.find((a) => a.code === '1101')!.id,
      date: TODAY,
      amount: '115',
      advanceTaxCodeId: taxCodeId,
    });
    await work();
    const [advance] = (await get1(`/v1/sales/receipts/${receipt}`)).advances;
    expect(advance.eInvoice).toMatchObject({ status: 'cleared', simplified: false });

    const invoice = await c.invoice(c.business);
    await send(c.s, 'post', `/v1/sales/receipts/${receipt}/allocations`, {
      allocations: [{ invoiceId: invoice, amount: '103.5' }],
    }).expect(200);
    await work();
    const of = (type: string) =>
      zatca.documents.find((d) => d.xml.includes(`>${type}</cbc:InvoiceTypeCode>`));
    expect(of('386')).toBeDefined();
    const release = of('381');
    expect(release!.xml).toContain(`<cbc:ID>${advance.number}</cbc:ID>`);
    const list = await get1('/v1/e-invoicing/documents');
    expect(list.map((r: { number: string }) => r.number.slice(0, 3)).sort()).toEqual([
      'ADC',
      'ADV',
      'INV',
    ]);
    expect((await get1('/v1/e-invoicing')).counts).toEqual({ cleared: 3 });
  });

  it('reports a simplified invoice, clears a standard one, and chains them', async () => {
    const c = await live();
    const first = await c.invoice(c.person);
    // Posting never waits for ZATCA.
    expect(await c.eInvoice(first)).toMatchObject({ status: 'pending', qr: null });
    expect(zatca.requests).toHaveLength(0);
    await work();
    const second = await c.invoice(c.business);
    await work();
    expect(await c.eInvoice(first)).toMatchObject({
      status: 'reported',
      simplified: true,
      environment: 'production',
    });
    expect(await c.eInvoice(second)).toMatchObject({
      status: 'cleared',
      simplified: false,
      // ZATCA's own code replaces ours.
      qr: 'Q0xFQVJFRA==',
    });
    expect(zatca.requests.map((r) => r.path)).toEqual([
      '/core/invoices/reporting/single',
      '/core/invoices/clearance/single',
    ]);
    const [a, b] = zatca.documents;
    expect(a!.xml).toContain('<cbc:UUID>1</cbc:UUID>');
    expect(b!.xml).toContain('<cbc:UUID>2</cbc:UUID>');
    expect(b!.xml).toContain(`${a!.hash}</cbc:EmbeddedDocumentBinaryObject>`);
    // 2 x 50 less 10, plus 15%.
    expect(a!.xml).toContain('<cbc:PayableAmount currencyID="SAR">103.50</cbc:PayableAmount>');
    // A private person's name is not sent.
    expect(a!.xml).not.toContain('<cbc:RegistrationName>P<');

    const doc = await c.eInvoice(second);
    const file = await get(c.s, `/v1/e-invoicing/documents/${doc.id}/file`).expect(200);
    expect(file.body.xml).toContain('CLEARED BY ZATCA');
    const other = await company();
    await get(other.s, `/v1/e-invoicing/documents/${doc.id}/file`).expect(404);
    expect((await get(other.s, '/v1/e-invoicing/documents').expect(200)).body).toEqual([]);
  });

  it('issues a credit note against its invoice, of the same kind', async () => {
    const c = await live();
    const id = await c.invoice(c.person);
    await work();
    // Becomes a business afterwards: the note still corrects a simplified invoice.
    await send(c.s, 'patch', `/v1/sales/customers/${c.person}`, {
      vatNumber: '311111111100003',
    }).expect(200);
    const note = await c.created('/v1/sales/credit-notes', {
      invoiceId: id,
      date: TODAY,
      reason: 'رد جزئي',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    await work();
    expect(await c.eInvoice(note, 'credit-notes')).toMatchObject({
      status: 'reported',
      simplified: true,
    });
    const { xml } = zatca.documents.at(-1)!;
    expect(xml).toContain('<cbc:InvoiceTypeCode name="0200000">381</cbc:InvoiceTypeCode>');
    expect(xml).toMatch(/<cac:InvoiceDocumentReference>\s*<cbc:ID>INV-/);
    expect(xml).toContain('<cbc:InstructionNote>رد جزئي</cbc:InstructionNote>');
  });

  it('holds back a document with missing data until someone completes it', async () => {
    const c = await live();
    const zero = await c.created('/v1/sales/tax-codes', {
      ...c.label('Z0'),
      rate: '0',
      category: 'Z',
    });
    await send(c.s, 'patch', `/v1/sales/customers/${c.business}`, { postalCode: '1' }).expect(200);
    const overview = (await get(c.s, '/v1/e-invoicing').expect(200)).body;
    expect(overview.gaps).toMatchObject({
      seller: [],
      taxCodes: [{ code: 'Z0' }],
      customers: [{ code: 'B', problems: [{ code: 'BUYER_ADDRESS_INCOMPLETE' }] }],
    });
    const id = await c.invoice(c.business, { taxCodeId: zero });
    await work();
    expect(await c.eInvoice(id)).toMatchObject({
      status: 'blocked',
      problems: [
        { code: 'EXEMPTION_MISSING', message: 'Z0' },
        { code: 'BUYER_ADDRESS_INCOMPLETE' },
      ],
    });
    expect(zatca.requests).toHaveLength(0);
    expect(mailer.sent.some((m) => m.text.includes('/settings/e-invoicing'))).toBe(true);

    const patch = (code: string) =>
      send(c.s, 'patch', `/v1/sales/tax-codes/${zero}`, { exemptionCode: code });
    // An exempt code does not fit a zero-rated tax.
    expect((await patch('VATEX-SA-30')).body.code).toBe('EXEMPTION_INVALID');
    await patch('VATEX-SA-35').expect(200);
    await send(c.s, 'patch', `/v1/sales/customers/${c.business}`, { postalCode: '12345' }).expect(
      200,
    );
    const again = await send(c.s, 'post', '/v1/e-invoicing/documents/retry').expect(200);
    expect(again.body.count).toBe(1);
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'cleared', problems: [] });
  });

  it('issues a refused document again with a new identity, and keeps the refused one', async () => {
    const c = await live();
    const id = await c.invoice(c.person);
    zatca.next('/invoices/reporting/single', {
      status: 400,
      json: { validationResults: { errorMessages: [{ code: 'BR-KSA-1', message: 'سبب' }] } },
    });
    await work();
    const refused = await c.eInvoice(id);
    expect(refused).toMatchObject({
      status: 'rejected',
      problems: [{ code: 'BR-KSA-1', message: 'سبب' }],
    });
    await send(c.s, 'post', `/v1/e-invoicing/documents/${refused.id}/retry`).expect(204);
    await send(c.s, 'post', `/v1/e-invoicing/documents/${refused.id}/retry`).expect(409);
    await work();
    const accepted = await c.eInvoice(id);
    expect(accepted).toMatchObject({ status: 'reported' });
    expect(accepted.id).not.toBe(refused.id);
    const [first, second] = zatca.documents;
    expect(second!.uuid).not.toBe(first!.uuid);
    // The chain goes through the refused one.
    expect(second!.xml).toContain(`${first!.hash}</cbc:EmbeddedDocumentBinaryObject>`);
    expect((await get(c.s, '/v1/e-invoicing').expect(200)).body.counts).toEqual({ reported: 1 });
    await send(c.s, 'post', `/v1/e-invoicing/documents/${accepted.id}/retry`).expect(409);
  });

  it('sends the very same document again when ZATCA did not answer', async () => {
    const c = await live();
    const id = await c.invoice(c.person);
    zatca.next('/invoices/reporting/single', 'down');
    await app.get(JobWorker).runOnce();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'signed' });
    // It had arrived after all: ZATCA says "already reported".
    zatca.next('/invoices/reporting/single', { status: 409, json: {} });
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'reported' });
    const [first, second] = zatca.documents;
    expect(second).toEqual(first);
  });

  it('gives up after the last try and lets a person start over', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    await sql.query(
      `UPDATE jobs SET max_attempts = 1 WHERE queue = 'e_invoicing.send' AND status = 'queued'`,
    );
    zatca.next('/invoices/clearance/single', { status: 401, json: {} });
    await work();
    const failed = await c.eInvoice(id);
    expect(failed).toMatchObject({ status: 'failed', problems: [{ code: 'NOT_SENT' }] });
    await send(c.s, 'post', `/v1/e-invoicing/documents/${failed.id}/retry`).expect(204);
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'cleared' });
  });

  it('reports a standard invoice when ZATCA has switched clearance off', async () => {
    const c = await live();
    const id = await c.invoice(c.business);
    zatca.next('/invoices/clearance/single', { status: 303, json: {} });
    await work();
    expect(await c.eInvoice(id)).toMatchObject({ status: 'reported', simplified: false });
  });

  it('keeps what was waiting while switched off and sends it once back on', async () => {
    const c = await live();
    const waiting = await c.invoice(c.person);
    await turn(c.s, false, true).expect(200);
    const never = await c.invoice(c.person);
    await work();
    expect(zatca.requests).toHaveLength(0);
    await turn(c.s, true).expect(200);
    await work();
    expect(await c.eInvoice(waiting)).toMatchObject({ status: 'reported' });
    expect(await c.eInvoice(never)).toBeNull();
  });

  it('stops when the company tax number is no longer the registered one', async () => {
    const c = await live();
    await seller(c.s, '312222222200003');
    const id = await c.invoice(c.person);
    await work();
    expect(await c.eInvoice(id)).toMatchObject({
      status: 'blocked',
      problems: [{ code: 'SELLER_VAT_CHANGED' }],
    });
  });

  it('the database refuses to change or delete what was signed', async () => {
    const c = await live();
    const id = await c.invoice(c.person);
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
      expect((await run('SELECT 1 FROM einvoice_documents WHERE invoice_id = $1')).rowCount).toBe(
        1,
      );
      await expect(
        run(`UPDATE einvoice_documents SET problems = '[1]' WHERE invoice_id = $1`),
      ).rejects.toThrow(/cannot change/);
      await expect(run('DELETE FROM einvoice_documents WHERE invoice_id = $1')).rejects.toThrow(
        /permission denied/,
      );
      await expect(run('UPDATE zatca_units SET private_key_enc = $1::text')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await client.end();
    }
  });
});
