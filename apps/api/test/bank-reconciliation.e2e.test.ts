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

interface Co {
  o: Awaited<ReturnType<typeof ownerOf>>;
  s: Sess;
  bank: string;
  cash: string;
  equity: string;
  branch: string;
  acc: Record<string, string>;
}

let seq = 0;
async function company(): Promise<Co> {
  seq += 1;
  const o = await ownerOf(`rec${seq}@example.com`, `Bank Rec ${seq}`);
  await send(o.s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(o.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const branch = ((await get(o.s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  return { o, s: o.s, acc, branch, bank: acc['1102']!, cash: acc['1101']!, equity: acc['3101']! };
}

/** A posted entry moving `amount` into the bank (negative: out of it). */
async function book(c: Co, date: string, amount: string): Promise<{ id: string; line: string }> {
  const value = amount.replace('-', '');
  const into = !amount.startsWith('-');
  const id = (
    await send(c.s, 'post', '/v1/accounting/journal', {
      date,
      memo: `move ${amount}`,
      lines: [
        { accountId: c.bank, [into ? 'debit' : 'credit']: value },
        { accountId: c.equity, [into ? 'credit' : 'debit']: value },
      ],
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
  const open = (await workspace(c, '2027-12-31')).book.lines as { id: string; entryId: string }[];
  return { id, line: open.find((l) => l.entryId === id)!.id };
}

const BASE = '/v1/accounting/bank-reconciliation';

async function workspace(c: Co, asOf?: string, s = c.s) {
  const q = `accountId=${c.bank}${asOf ? `&asOf=${asOf}` : ''}`;
  return (await get(s, `${BASE}?${q}`).expect(200)).body;
}

const statement = (c: Co, rows: object[], closingBalance = '1000', extra: object = {}) => ({
  accountId: c.bank,
  fileName: 'jan.csv',
  closingBalance,
  rows: rows.map((r, i) => ({ row: i + 2, ...r })),
  ...extra,
});

const lineOf = (w: { bank: { lines: { id: string; amount: string }[] } }, amount: string) =>
  w.bank.lines.find((l) => l.amount === amount)!.id;

const match = (c: Co, line: string, journalLineIds: string[]) =>
  send(c.s, 'post', `${BASE}/lines/${line}/match`, { journalLineIds });

const JAN = [
  { date: '05/01/2027', description: 'Deposit', credit: '1,000.00' },
  { date: '2027-01-10', description: 'Rent', debit: '300' },
  { date: '2027-01-12', description: 'Two cheques', amount: '150' },
  { date: '2027-01-15', description: 'Bank fee', amount: '-5' },
  { date: '2027-01-15', description: 'Bank fee', amount: '-5' },
];

describe('bank reconciliation', () => {
  it('imports once, suggests, matches sums, ignores and never touches the books', async () => {
    const c = await company();
    const deposit = await book(c, '2027-01-04', '1000');
    const rent = await book(c, '2027-01-10', '-300');
    const first = await book(c, '2027-01-11', '100');
    const second = await book(c, '2027-01-11', '50');

    const body = statement(c, [...JAN, { description: 'Total', amount: '' }], '840');
    const imported = await send(c.s, 'post', `${BASE}/statements`, body).expect(201);
    expect(imported.body).toEqual({ added: 5, skipped: 0 });
    const again = await send(c.s, 'post', `${BASE}/statements`, body).expect(201);
    expect(again.body).toEqual({ added: 0, skipped: 5 });
    // A later file that overlaps adds only what is new.
    const later = await send(
      c.s,
      'post',
      `${BASE}/statements`,
      statement(c, [JAN[4]!, { date: '2027-01-20', description: 'Interest', amount: '2' }], '842'),
    ).expect(201);
    expect(later.body).toEqual({ added: 1, skipped: 1 });

    let w = await workspace(c);
    expect(w).toMatchObject({
      asOf: '2027-01-20',
      statementBalance: '842',
      bookBalance: '850',
      difference: '-8',
      bank: { count: 6, total: '842' },
      book: { count: 4, total: '850' },
    });
    expect(w.suggestions).toEqual([
      { statementLineId: lineOf(w, '-300'), journalLineId: rent.line },
      { statementLineId: lineOf(w, '1000'), journalLineId: deposit.line },
    ]);

    await match(c, lineOf(w, '1000'), [deposit.line]).expect(200);
    await match(c, lineOf(w, '-300'), [rent.line]).expect(200);
    const short = await match(c, lineOf(w, '150'), [first.line]).expect(400);
    expect(short.body).toMatchObject({ code: 'BANK_REC_SUM_MISMATCH', chosen: '100' });
    await match(c, lineOf(w, '150'), [first.line, second.line]).expect(200);
    // A book line stands for one statement line only.
    const taken = await match(c, lineOf(w, '2'), [first.line]).expect(409);
    expect(taken.body.code).toBe('BANK_REC_ALREADY_MATCHED');

    const fee = lineOf(w, '-5');
    await send(c.s, 'post', `${BASE}/lines/${fee}/ignore`, { reason: ' ' }).expect(400);
    await send(c.s, 'post', `${BASE}/lines/${fee}/ignore`, { reason: 'booked monthly' }).expect(
      200,
    );
    w = await workspace(c);
    expect(w.matched).toHaveLength(3);
    expect(w.ignored).toMatchObject([{ id: fee, reason: 'booked monthly' }]);
    expect(w.bank.count).toBe(2);
    expect(w.book.count).toBe(0);
    await send(c.s, 'delete', `${BASE}/lines/${fee}/ignore`).expect(204);

    const two = w.matched.find((m: { amount: string }) => m.amount === '150');
    await send(c.s, 'delete', `${BASE}/lines/${two.id}/match`).expect(204);
    w = await workspace(c);
    expect(w.book.count).toBe(2);
    // Matching changed nothing in the books.
    expect(w.bookBalance).toBe('850');

    const [jan, feb] = [w.statements[1], w.statements[0]];
    const used = await send(c.s, 'delete', `${BASE}/statements/${jan.id}`).expect(409);
    expect(used.body.code).toBe('BANK_REC_STATEMENT_MATCHED');
    await send(c.s, 'delete', `${BASE}/statements/${feb.id}`).expect(204);
  });

  it('flags a match whose entry was reversed until the reversal is matched too', async () => {
    const c = await company();
    const paid = await book(c, '2027-01-04', '500');
    await send(
      c.s,
      'post',
      `${BASE}/statements`,
      statement(c, [
        { date: '2027-01-04', description: 'Cheque', amount: '500' },
        { date: '2027-01-06', description: 'Returned', amount: '-500' },
      ]),
    ).expect(201);
    let w = await workspace(c);
    await match(c, lineOf(w, '500'), [paid.line]).expect(200);
    await send(c.s, 'post', `/v1/accounting/journal/${paid.id}/reverse`, {
      date: '2027-01-06',
    }).expect(201);

    w = await workspace(c);
    expect(w.matched).toEqual([]);
    expect(w.flagged).toMatchObject([{ amount: '500', journalLines: [{ reversed: true }] }]);
    expect(w.suggestions).toHaveLength(1);
    await match(c, lineOf(w, '-500'), [w.book.lines[0].id]).expect(200);
    w = await workspace(c);
    expect(w.flagged).toEqual([]);
    expect(w.matched).toHaveLength(2);
  });

  it('flags a match of a receipt that was reversed by its document', async () => {
    const c = await company();
    const customer = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Customer',
      }).expect(201)
    ).body.id;
    const receipt = (
      await send(c.s, 'post', '/v1/sales/receipts', {
        requestId: randomUUID(),
        customerId: customer,
        branchId: c.branch,
        accountId: c.bank,
        date: '2027-01-04',
        amount: '200',
        allocations: [],
      }).expect(201)
    ).body.id;
    await send(
      c.s,
      'post',
      `${BASE}/statements`,
      statement(c, [{ date: '2027-01-04', description: 'In', amount: '200' }]),
    ).expect(201);
    let w = await workspace(c);
    await match(c, lineOf(w, '200'), [w.book.lines[0].id]).expect(200);
    await send(c.s, 'post', `/v1/sales/receipts/${receipt}/reverse`, {
      date: '2027-01-08',
      reason: 'bounced',
    }).expect(200);
    w = await workspace(c, '2027-01-31');
    expect(w.flagged).toMatchObject([{ amount: '200' }]);
    expect(w.book.lines).toMatchObject([{ amount: '-200' }]);
  });

  it('refuses bad rows, foreign accounts and accounts that hold no money', async () => {
    const c = await company();
    const bad = await send(
      c.s,
      'post',
      `${BASE}/statements`,
      statement(c, [
        { date: '31/02/2027', amount: '5' },
        { date: '2027-01-01', amount: '1.005' },
      ]),
    ).expect(400);
    expect(bad.body).toMatchObject({
      code: 'BANK_REC_ROWS_INVALID',
      errors: [
        { row: 2, field: 'date', code: 'BAD_DATE' },
        { row: 3, field: 'amount', code: 'BAD_AMOUNT' },
      ],
    });
    const usd = (
      await send(c.s, 'post', '/v1/accounting/accounts', {
        code: '110209',
        nameAr: 'دولار',
        nameEn: 'USD bank',
        type: 'asset',
        parentId: c.acc['11'],
        currency: 'USD',
      }).expect(201)
    ).body.id;
    const foreign = await get(c.s, `${BASE}?accountId=${usd}`).expect(400);
    expect(foreign.body.code).toBe('BANK_REC_FOREIGN_UNSUPPORTED');
    const other = await get(c.s, `${BASE}?accountId=${c.equity}`).expect(400);
    expect(other.body.code).toBe('BANK_REC_ACCOUNT_INVALID');
  });

  it('keeps companies apart and lets a viewer only read', async () => {
    const a = await company();
    const b = await company();
    const mine = await book(a, '2027-01-04', '10');
    const rows = [{ date: '2027-01-04', description: 'x', amount: '10' }];
    await send(a.s, 'post', `${BASE}/statements`, statement(a, rows)).expect(201);
    const w = await workspace(a);
    const line = lineOf(w, '10');

    await send(b.s, 'post', `${BASE}/statements`, statement(a, rows)).expect(400);
    await get(b.s, `${BASE}?accountId=${a.bank}`).expect(400);
    await match(b, line, [mine.line]).expect(404);
    await send(b.s, 'delete', `${BASE}/statements/${w.statements[0].id}`).expect(404);
    // Another company's journal line cannot be tied to one's own statement.
    await send(b.s, 'post', `${BASE}/statements`, statement(b, rows)).expect(201);
    const theirs = lineOf(await workspace(b), '10');
    const crossed = await match(b, theirs, [mine.line]).expect(400);
    expect(crossed.body.code).toBe('BANK_REC_JOURNAL_LINE_INVALID');

    await send(a.s, 'post', '/v1/invitations', {
      email: 'auditor@rec.test',
      roleId: a.o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const invite = tokenFromLastMail('auditor@rec.test');
    const viewer = await signUpAndIn('auditor@rec.test');
    await send(viewer, 'post', '/v1/invitations/accept', { token: invite }).expect(200);
    await send(viewer, 'post', '/v1/session/company', { companyId: a.o.companyId }).expect(200);
    expect((await workspace(a, undefined, viewer)).bank.count).toBe(1);
    await send(viewer, 'post', `${BASE}/statements`, statement(a, rows)).expect(403);
    await send(viewer, 'post', `${BASE}/lines/${line}/match`, {
      journalLineIds: [mine.line],
    }).expect(403);
  });

  it('reads signed debit columns, keeps a lone closing balance and looks back correctly', async () => {
    const c = await company();
    const cheque = await book(c, '2027-01-30', '-100');
    const body = statement(
      c,
      [
        { date: '2027-01-10', description: 'Fee', debit: '-40', amount: '0.00' },
        { date: '2027-02-02', description: 'Cheque', debit: '100' },
      ],
      '-140',
      // Flipping is about the single amount column only.
      { flipSign: true },
    );
    await send(c.s, 'post', `${BASE}/statements`, body).expect(201);
    let w = await workspace(c);
    expect(w.bank.lines.map((l: { amount: string }) => l.amount)).toEqual(['-40', '-100']);
    await match(c, lineOf(w, '-100'), [cheque.line]).expect(200);

    // In January the cheque had not cleared yet, and there is no January statement.
    w = await workspace(c, '2027-01-31');
    expect(w.book.lines).toMatchObject([{ id: cheque.line }]);
    expect(w.suggestions).toEqual([]);
    expect(w.difference).toBeNull();

    // Only a line already imported: the typed balance is still recorded.
    await send(
      c.s,
      'post',
      `${BASE}/statements`,
      statement(c, [{ date: '2027-01-10', description: 'Fee', debit: '40' }], '55'),
    ).expect(201);
    w = await workspace(c, '2027-01-10');
    expect(w.statementBalance).toBe('55');

    const clash = await send(
      c.s,
      'post',
      `${BASE}/statements`,
      statement(c, [{ date: '2027-01-11', amount: '5', debit: '5' }]),
    ).expect(400);
    expect(clash.body.errors).toMatchObject([{ field: 'amount' }]);
  });
});
