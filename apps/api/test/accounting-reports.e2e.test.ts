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

interface Books {
  o: Awaited<ReturnType<typeof ownerOf>>;
  acc: Record<string, string>;
}

let seq = 0;
async function books(): Promise<Books> {
  seq += 1;
  const o = await ownerOf(`acct${seq}@example.com`, `Books ${seq}`);
  const setup = await send(o.s, 'post', '/v1/accounting/setup', {
    firstYearStart: '2027-01-01',
  }).expect(201);
  expect(setup.body.accounts).toBeGreaterThan(30);
  const accounts = (await get(o.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
  }[];
  return { o, acc: Object.fromEntries(accounts.map((a) => [a.code, a.id])) };
}

const line = (accountId: string, side: 'debit' | 'credit', amount: string) => ({
  accountId,
  [side]: amount,
});

async function draft(s: Sess, b: Books, date: string, amount: string, dr = '1101', cr = '3101') {
  return (
    await send(s, 'post', '/v1/accounting/journal', {
      date,
      memo: 'test',
      lines: [line(b.acc[dr]!, 'debit', amount), line(b.acc[cr]!, 'credit', amount)],
    }).expect(201)
  ).body.id as string;
}

async function postEntry(b: Books, date: string, amount: string, dr: string, cr: string) {
  const id = await draft(b.o.s, b, date, amount, dr, cr);
  return (await send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200)).body
    .number as string;
}

describe('exchange rates', () => {
  it('uses the latest saved rate on or before the entry date', async () => {
    const b = await books();
    await send(b.o.s, 'put', '/v1/accounting/fx-rates', {
      currency: 'SAR',
      date: '2027-03-01',
      rate: '1',
    }).expect(400);
    await send(b.o.s, 'put', '/v1/accounting/fx-rates', {
      currency: 'USD',
      date: '2027-03-01',
      rate: '3.70',
    }).expect(200);
    await send(b.o.s, 'put', '/v1/accounting/fx-rates', {
      currency: 'USD',
      date: '2027-03-01',
      rate: '3.75',
    }).expect(200);
    const lines = (accountId: string) => [
      { accountId, debit: '100', currency: 'USD' },
      line(b.acc['3101']!, 'credit', '375'),
    ];
    await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-02-28',
      lines: lines(b.acc['1102']!),
    })
      .expect(400)
      .expect((r) => expect(r.body.code).toBe('FX_RATE_REQUIRED'));
    const id = (
      await send(b.o.s, 'post', '/v1/accounting/journal', {
        date: '2027-03-05',
        lines: lines(b.acc['1102']!),
      }).expect(201)
    ).body.id;
    const e = (await get(b.o.s, `/v1/accounting/journal/${id}`)).body;
    expect(e.lines[0]).toMatchObject({ fxRate: '3.75', debitBase: '375.00' });
    const rates = (await get(b.o.s, '/v1/accounting/fx-rates?currency=USD')).body;
    expect(rates).toEqual([
      { currency: 'USD', rateDate: '2027-03-01', rate: '3.75', source: 'manual' },
    ]);
  });
});

describe('financial reports and year-end close', () => {
  it('ledger, income statement and balance sheet agree, and closing moves the result to retained earnings', async () => {
    const b = await books();
    await postEntry(b, '2027-01-02', '10000', '1101', '3101'); // capital paid in
    await postEntry(b, '2027-02-10', '3000', '1101', '4101'); // cash sale
    await postEntry(b, '2027-02-15', '1000', '5103', '1101'); // rent paid

    const ledger = (
      await get(
        b.o.s,
        `/v1/accounting/reports/ledger?accountId=${b.acc['1101']}&from=2027-02-01&to=2027-12-31`,
      ).expect(200)
    ).body;
    expect(ledger.opening).toBe('10000.00');
    expect(ledger.lines.map((l: { balance: string }) => l.balance)).toEqual([
      '13000.00',
      '12000.00',
    ]);
    expect(ledger.closing).toBe('12000.00');

    const is = (
      await get(
        b.o.s,
        '/v1/accounting/reports/income-statement?from=2027-01-01&to=2027-12-31',
      ).expect(200)
    ).body;
    expect(is.revenue.total).toBe('3000.00');
    expect(is.expenses.total).toBe('1000.00');
    expect(is.netIncome).toBe('2000.00');

    const bs = (
      await get(b.o.s, '/v1/accounting/reports/balance-sheet?asOf=2027-12-31').expect(200)
    ).body;
    expect(bs.assets.total).toBe('12000.00');
    expect(bs.equity.unclosedResult).toBe('2000.00');
    expect(bs.totalLiabilitiesAndEquity).toBe('12000.00');
    expect(bs.balanced).toBe(true);

    const year = (await get(b.o.s, '/v1/accounting/fiscal-years')).body[0];
    const close = (body: object) =>
      send(b.o.s, 'post', `/v1/accounting/fiscal-years/${year.id}/close`, body);
    expect((await close({ retainedEarningsAccountId: b.acc['3102'] })).body.code).toBe(
      'CLOSE_EARLIER_PERIODS_FIRST',
    );
    for (const p of year.periods.slice(0, 11)) {
      await send(b.o.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(
        200,
      );
    }
    expect((await close({ retainedEarningsAccountId: b.acc['1101'] })).body.code).toBe(
      'RETAINED_EARNINGS_ACCOUNT_INVALID',
    );
    const closed = (await close({ retainedEarningsAccountId: b.acc['3102'] }).expect(200)).body;
    expect(closed).toMatchObject({ netIncome: '2000', number: 'JV-HQ-2027-000004' });
    expect((await close({ retainedEarningsAccountId: b.acc['3102'] })).body.code).toBe(
      'YEAR_ALREADY_CLOSED',
    );

    // The year's result is still reported; the balance sheet now shows it in retained earnings.
    const isAfter = (
      await get(b.o.s, '/v1/accounting/reports/income-statement?from=2027-01-01&to=2027-12-31')
    ).body;
    expect(isAfter.netIncome).toBe('2000.00');
    const bsAfter = (await get(b.o.s, '/v1/accounting/reports/balance-sheet?asOf=2027-12-31')).body;
    expect(bsAfter.equity.unclosedResult).toBe('0.00');
    expect(bsAfter.equity.lines.find((l: { code: string }) => l.code === '3102').amount).toBe(
      '2000.00',
    );
    expect(bsAfter.balanced).toBe(true);

    // A closed year cannot be reopened period by period.
    expect(
      (
        await send(b.o.s, 'patch', `/v1/accounting/periods/${year.periods[0].id}`, {
          status: 'open',
        })
      ).body.code,
    ).toBe('YEAR_CLOSED');
  });
});
