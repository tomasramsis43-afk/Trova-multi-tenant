import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { JournalService, type LineInput } from '../src/accounting/journal.service.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { PrismaService } from '../src/database/prisma.service.js';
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
  const o = await ownerOf(`fx${seq}@example.com`, `Fx ${seq}`);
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

async function branchOf(s: Sess): Promise<string> {
  return ((await get(s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
}

async function usdAccount(b: Books): Promise<string> {
  const chart = (await get(b.o.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    parentId: string;
  }[];
  return (
    await send(b.o.s, 'post', '/v1/accounting/accounts', {
      code: '1190',
      nameAr: 'بنك دولاري',
      nameEn: 'USD bank',
      type: 'asset',
      parentId: chart.find((a) => a.code === '1102')!.parentId,
      currency: 'USD',
    }).expect(201)
  ).body.id;
}

const rate = (s: Sess, currency: string, date: string, value: string) =>
  send(s, 'put', '/v1/accounting/fx-rates', { currency, date, rate: value });

describe('the realised exchange difference account', () => {
  it('offers the chart account, saves a choice and refuses an unfit one', async () => {
    const b = await books();
    const url = '/v1/accounting/fx-settings';
    expect((await get(b.o.s, url).expect(200)).body).toEqual({
      saved: false,
      realizedAccountId: b.acc['4104'],
    });
    for (const realizedAccountId of [b.acc['1101'], b.acc['4'], crypto.randomUUID()]) {
      const res = await send(b.o.s, 'put', url, { realizedAccountId }).expect(400);
      expect(res.body.code).toBe('FX_ACCOUNT_INVALID');
    }
    await send(b.o.s, 'put', url, { realizedAccountId: b.acc['4103'] }).expect(200);
    expect((await get(b.o.s, url).expect(200)).body).toEqual({
      saved: true,
      realizedAccountId: b.acc['4103'],
    });
    const made = await send(b.o.s, 'post', `${url}/suggested`).expect(200);
    expect(made.body.realizedAccountId).toBe(b.acc['4104']);
  });

  it('is created again when the chart account was switched off, in this company only', async () => {
    const b = await books();
    const other = await books();
    await send(b.o.s, 'patch', `/v1/accounting/accounts/${b.acc['4104']}`, {
      version: 1,
      isActive: false,
    }).expect(200);
    const made = await send(b.o.s, 'post', '/v1/accounting/fx-settings/suggested').expect(200);
    const chart = (await get(b.o.s, '/v1/accounting/accounts')).body as {
      id: string;
      code: string;
      type: string;
    }[];
    expect(chart.find((a) => a.id === made.body.realizedAccountId)).toMatchObject({
      code: '4105',
      type: 'revenue',
    });
    await send(other.o.s, 'put', '/v1/accounting/fx-settings', {
      realizedAccountId: made.body.realizedAccountId,
    }).expect(400);
  });
});

describe('rates', () => {
  it('refuses a currency the books cannot keep', async () => {
    const b = await books();
    const res = await rate(b.o.s, 'JPY', '2027-01-01', '0.025').expect(400);
    expect(res.body.code).toBe('CURRENCY_UNSUPPORTED');
  });

  it('gives a salesperson the latest rate with its date, and nothing else about rates', async () => {
    const b = await books();
    await rate(b.o.s, 'USD', '2027-01-01', '3.70').expect(200);
    await rate(b.o.s, 'USD', '2027-02-01', '3.75').expect(200);

    const role = await send(b.o.s, 'post', '/v1/roles', {
      key: 'seller',
      nameAr: 'موظف مبيعات',
      nameEn: 'Seller',
      permissions: ['sales.invoices.create'],
    }).expect(201);
    await send(b.o.s, 'post', '/v1/invitations', {
      email: 'seller@fx.test',
      roleId: role.body.id,
      scopeType: 'branch',
      scopeId: await branchOf(b.o.s),
    }).expect(201);
    const token = tokenFromLastMail('seller@fx.test');
    const seller = await signUpAndIn('seller@fx.test');
    await send(seller, 'post', '/v1/invitations/accept', { token }).expect(200);
    await send(seller, 'post', '/v1/session/company', { companyId: b.o.companyId }).expect(200);

    const url = '/v1/accounting/fx-rates/latest?currency=USD';
    expect((await get(seller, url).expect(200)).body).toEqual({
      currency: 'USD',
      rate: '3.75',
      rateDate: '2027-02-01',
    });
    expect((await get(seller, `${url}&date=2027-01-31`).expect(200)).body).toMatchObject({
      rate: '3.7',
      rateDate: '2027-01-01',
    });
    expect((await get(seller, `${url}&date=2026-12-31`).expect(200)).body).toMatchObject({
      rate: null,
      rateDate: null,
    });
    await get(seller, '/v1/accounting/fx-rates').expect(403);
    await get(seller, '/v1/accounting/fx-settings').expect(403);
  });
});

describe('a document line with its own base amount', () => {
  const posted = async (b: Books, lines: LineInput[]) => {
    const me = (await get(b.o.s, '/v1/me').expect(200)).body as {
      id?: string;
      user?: { id: string };
    };
    const ctx = { tenantId: b.o.companyId, userId: me.user?.id ?? me.id! };
    const branchId = await branchOf(b.o.s);
    return app.get(PrismaService).forContext(ctx, (tx) =>
      app.get(JournalService).postSystemEntry(tx, ctx, {
        date: new Date('2027-03-01T00:00:00Z'),
        branchId,
        sourceType: 'test.fx',
        sourceId: crypto.randomUUID(),
        lines,
      }),
    );
  };

  it('books that amount instead of amount x rate', async () => {
    const b = await books();
    const usd = { currency: 'USD', fxRate: '3.7513' };
    const entry = await posted(b, [
      // 33.33 x 3.7513 is 125.03 only by rounding; the given amount is what is booked.
      { accountId: b.acc['1102']!, debit: '33.33', ...usd, baseAmount: '125.07' },
      { accountId: b.acc['3101']!, credit: '125.07' },
    ]);
    const e = (await get(b.o.s, `/v1/accounting/journal/${entry.id}`).expect(200)).body;
    expect(e.lines[0]).toMatchObject({ debit: '33.33', debitBase: '125.07', creditBase: '0.00' });
  });

  it('refuses one on a base-currency line, without a rate, or not a clean amount', async () => {
    const b = await books();
    // A saved rate must not stand in for the one the document was written with.
    await rate(b.o.s, 'USD', '2027-01-01', '3.75').expect(200);
    const other = { accountId: b.acc['3101']!, credit: '125.07' };
    const debit = { accountId: b.acc['1102']!, debit: '33.33' };
    for (const bad of [
      { ...debit, baseAmount: '125.07' },
      { ...debit, currency: 'USD', baseAmount: '125.07' },
      { ...debit, currency: 'USD', fxRate: '3.75', baseAmount: '125.075' },
      { ...debit, currency: 'USD', fxRate: '3.75', baseAmount: '-1' },
    ]) {
      await expect(posted(b, [bad, other])).rejects.toMatchObject({
        response: { code: 'BASE_AMOUNT_INVALID' },
      });
    }
  });

  it('may carry no base value when the receivable had none left', async () => {
    const b = await books();
    const none = {
      accountId: b.acc['1102']!,
      debit: '1',
      currency: 'USD',
      fxRate: '3.75',
      baseAmount: '0',
    };
    await expect(
      posted(b, [
        none,
        { accountId: b.acc['1101']!, debit: '5' },
        { accountId: b.acc['3101']!, credit: '5' },
      ]),
    ).resolves.toBeTruthy();
  });

  it('cannot be sent over the HTTP API', async () => {
    const b = await books();
    await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-03-01',
      lines: [
        {
          accountId: b.acc['1102'],
          debit: '33.33',
          currency: 'USD',
          fxRate: '3.75',
          baseAmount: '1',
        },
        { accountId: b.acc['3101'], credit: '1' },
      ],
    }).expect(400);
  });
});

describe('cash accounts in another currency', () => {
  it('are refused by receipts and payments, with their own code', async () => {
    const b = await books();
    const account = await usdAccount(b);
    const branchId = await branchOf(b.o.s);
    const customerId = (
      await send(b.o.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Customer',
      }).expect(201)
    ).body.id;
    const supplierId = (
      await send(b.o.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Vendor',
      }).expect(201)
    ).body.id;
    const money = {
      branchId,
      accountId: account,
      date: '2027-03-01',
      amount: '10',
      allocations: [],
    };
    for (const [path, party] of [
      ['/v1/sales/receipts', { customerId }],
      ['/v1/purchases/payments', { supplierId }],
    ] as const) {
      const res = await send(b.o.s, 'post', path, {
        ...money,
        ...party,
        requestId: crypto.randomUUID(),
      }).expect(400);
      expect(res.body.code).toBe('ACCOUNT_CURRENCY_UNSUPPORTED');
    }
  });
});

describe('the till', () => {
  it('takes no account in another currency', async () => {
    const b = await books();
    const res = await send(b.o.s, 'post', '/v1/pos/payment-methods', {
      name: 'دولار',
      accountId: await usdAccount(b),
    }).expect(400);
    expect(res.body.code).toBe('ACCOUNT_CURRENCY_UNSUPPORTED');
  });
});
