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

async function accountant(b: Books, n: string, perms: string[]): Promise<Sess> {
  const role = await send(b.o.s, 'post', '/v1/roles', {
    key: `acct_${n}`,
    nameAr: n,
    nameEn: n,
    permissions: perms,
  }).expect(201);
  return join(b.o.s, `${n}-${seq}@example.com`, role.body.id);
}

const BASIC = [
  'accounting.accounts.view',
  'accounting.journal.view',
  'accounting.journal.create',
  'accounting.journal.post',
  'accounting.periods.manage',
  'accounting.reports.view',
];

describe('accounting setup', () => {
  it('builds the starting chart and the first year once; years follow each other', async () => {
    const b = await books();
    expect(b.acc['1103']).toBeDefined();
    expect(b.acc['2106']).toBeDefined(); // Zakat payable for a Saudi company
    await send(b.o.s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(409);
    const years = (await get(b.o.s, '/v1/accounting/fiscal-years').expect(200)).body;
    expect(years[0]).toMatchObject({
      name: 'FY2027',
      startDate: '2027-01-01',
      endDate: '2027-12-31',
    });
    expect(years[0].periods).toHaveLength(12);
    expect(years[0].periods[1]).toMatchObject({ startDate: '2027-02-01', endDate: '2027-02-28' });
    const gap = await send(b.o.s, 'post', '/v1/accounting/fiscal-years', {
      startDate: '2028-03-01',
    });
    expect(gap.body).toMatchObject({ code: 'YEAR_MUST_FOLLOW_LAST', expected: '2028-01-01' });
    await send(b.o.s, 'post', '/v1/accounting/fiscal-years', { startDate: '2028-01-01' }).expect(
      201,
    );
  });

  it('opens the next year by itself at its first posting, but not for a far-off date', async () => {
    const year = new Date().getUTCFullYear();
    seq += 1;
    const o = await ownerOf(`roll${seq}@example.com`, `Rolling ${seq}`);
    await send(o.s, 'post', '/v1/accounting/setup', {
      firstYearStart: `${year - 1}-01-01`,
    }).expect(201);
    const accounts = (await get(o.s, '/v1/accounting/accounts').expect(200)).body as {
      code: string;
      id: string;
    }[];
    const b = { o, acc: Object.fromEntries(accounts.map((a) => [a.code, a.id])) };
    const names = async () =>
      ((await get(o.s, '/v1/accounting/fiscal-years').expect(200)).body as { name: string }[]).map(
        (y) => y.name,
      );

    const far = await draft(o.s, b, `${year + 2}-01-05`, '10');
    expect((await send(o.s, 'post', `/v1/accounting/journal/${far}/post`)).body.code).toBe(
      'NO_FISCAL_PERIOD',
    );
    expect(await names()).toHaveLength(1);

    // Checking an import dated there does not open it; posting does.
    expect(await names()).toHaveLength(1);
    // Two at once: the year is made once and both post.
    const now = [
      await draft(o.s, b, `${year}-01-05`, '1'),
      await draft(o.s, b, `${year}-01-05`, '2'),
    ];
    const posted = await Promise.all(
      now.map((id) => send(o.s, 'post', `/v1/accounting/journal/${id}/post`)),
    );
    expect(posted.map((r) => r.status)).toEqual([200, 200]);
    expect((await names()).sort()).toEqual([`FY${year - 1}`, `FY${year}`]);
  });

  it('is closed to a company that switched the accounting module off', async () => {
    const o = await ownerOf('noacct@example.com', 'No Accounting Co');
    await send(o.s, 'put', '/v1/subscription/modules', { modules: ['sales'] }).expect(200);
    const res = await get(o.s, '/v1/accounting/accounts');
    expect(res.body).toMatchObject({ code: 'MODULE_DISABLED', module: 'accounting' });
  });
});

describe('journal', () => {
  it('posts balanced entries with gapless numbers and refuses bad ones', async () => {
    const b = await books();
    const one = await draft(b.o.s, b, '2027-01-05', '1000');
    expect(
      (await send(b.o.s, 'post', `/v1/accounting/journal/${one}/post`).expect(200)).body,
    ).toEqual({
      status: 'posted',
      number: 'JV-HQ-2027-000001',
    });

    const ids = await Promise.all([1, 2, 3, 4].map((i) => draft(b.o.s, b, '2027-01-06', `${i}00`)));
    const numbers = await Promise.all(
      ids.map(
        async (id) =>
          (await send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`)).body.number as string,
      ),
    );
    expect(numbers.sort()).toEqual(
      ['000002', '000003', '000004', '000005'].map((n) => `JV-HQ-2027-${n}`),
    );

    const unbalanced = (
      await send(b.o.s, 'post', '/v1/accounting/journal', {
        date: '2027-01-07',
        lines: [line(b.acc['1101']!, 'debit', '100'), line(b.acc['3101']!, 'credit', '90')],
      }).expect(201)
    ).body.id;
    expect((await send(b.o.s, 'post', `/v1/accounting/journal/${unbalanced}/post`)).body.code).toBe(
      'ENTRY_UNBALANCED',
    );
    const group = await draft(b.o.s, b, '2027-01-07', '50', '11', '3101');
    expect((await send(b.o.s, 'post', `/v1/accounting/journal/${group}/post`)).body.code).toBe(
      'ACCOUNT_NOT_POSTABLE',
    );
    await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-01-07',
      lines: [
        { accountId: b.acc['1101'], debit: '5', credit: '5' },
        line(b.acc['3101']!, 'credit', '5'),
      ],
    }).expect(400);
    await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-02-30',
      lines: [line(b.acc['1101']!, 'debit', '5'), line(b.acc['3101']!, 'credit', '5')],
    }).expect(400);

    // No year covers 2026: nothing to post into.
    const early = await draft(b.o.s, b, '2026-12-31', '10');
    expect((await send(b.o.s, 'post', `/v1/accounting/journal/${early}/post`)).body.code).toBe(
      'NO_FISCAL_PERIOD',
    );

    // A posted entry cannot be edited or deleted.
    await send(b.o.s, 'put', `/v1/accounting/journal/${one}`, {
      date: '2027-01-05',
      lines: [line(b.acc['1101']!, 'debit', '1'), line(b.acc['3101']!, 'credit', '1')],
    }).expect(409);
    await send(b.o.s, 'delete', `/v1/accounting/journal/${one}`).expect(409);
    // A draft can be deleted with its lines.
    await send(b.o.s, 'delete', `/v1/accounting/journal/${early}`).expect(204);
    await get(b.o.s, `/v1/accounting/journal/${early}`).expect(404);
  });

  it('control accounts need their own permission', async () => {
    const b = await books();
    const clerk = await accountant(b, 'clerk', BASIC);
    const id = await draft(clerk, b, '2027-01-10', '500', '1103', '4101');
    const res = await send(clerk, 'post', `/v1/accounting/journal/${id}/post`);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'CONTROL_ACCOUNT', account: '1103' });
    await send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
  });

  it('a reversal mirrors the entry and the trial balance nets to zero', async () => {
    const b = await books();
    const id = await draft(b.o.s, b, '2027-02-01', '750.50', '5103', '1102');
    await send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
    // January is still open, but it never held this entry.
    const before = await send(b.o.s, 'post', `/v1/accounting/journal/${id}/reverse`, {
      date: '2027-01-31',
    }).expect(400);
    expect(before.body.code).toBe('REVERSAL_BEFORE_ENTRY');
    const rev = await send(b.o.s, 'post', `/v1/accounting/journal/${id}/reverse`, {
      date: '2027-02-03',
    }).expect(201);
    expect(rev.body.number).toBe('JV-HQ-2027-000002');
    await send(b.o.s, 'post', `/v1/accounting/journal/${id}/reverse`, {
      date: '2027-02-03',
    }).expect(409);
    await send(b.o.s, 'post', `/v1/accounting/journal/${rev.body.id}/reverse`, {
      date: '2027-02-04',
    }).expect(409);

    const orig = (await get(b.o.s, `/v1/accounting/journal/${id}`).expect(200)).body;
    const mirror = (await get(b.o.s, `/v1/accounting/journal/${rev.body.id}`).expect(200)).body;
    expect(orig.status).toBe('reversed');
    expect(mirror.lines[0]).toMatchObject({ debit: '0', credit: '750.5', creditBase: '750.50' });

    const tb = (await get(b.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200))
      .body;
    expect(tb.totals).toEqual({ debit: '1501.00', credit: '1501.00' });
    for (const r of tb.rows) expect(r.closing).toBe('0.00');
  });

  it('foreign currency lines are converted to the base currency', async () => {
    const b = await books();
    const res = await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-03-01',
      lines: [
        { accountId: b.acc['1102'], debit: '100', currency: 'USD', fxRate: '3.75' },
        line(b.acc['3101']!, 'credit', '375'),
      ],
    }).expect(201);
    await send(b.o.s, 'post', `/v1/accounting/journal/${res.body.id}/post`).expect(200);
    const tb = (
      await get(b.o.s, '/v1/accounting/reports/trial-balance?from=2027-03-01&to=2027-03-31')
    ).body;
    expect(tb.rows.find((r: { code: string }) => r.code === '1102')).toMatchObject({
      debit: '375.00',
      closing: '375.00',
    });
    await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-03-01',
      lines: [
        { accountId: b.acc['1102'], debit: '100', currency: 'USD' },
        line(b.acc['3101']!, 'credit', '375'),
      ],
    }).expect(400);
  });
});

describe('fiscal periods', () => {
  it('soft-closed needs a permission, closed takes nothing, and only the owner reopens', async () => {
    const b = await books();
    const clerk = await accountant(b, 'periods', BASIC);
    const jan = (await get(b.o.s, '/v1/accounting/fiscal-years')).body[0].periods[0].id as string;

    await send(clerk, 'patch', `/v1/accounting/periods/${jan}`, { status: 'soft_closed' }).expect(
      200,
    );
    const late = await draft(clerk, b, '2027-01-20', '10');
    expect((await send(clerk, 'post', `/v1/accounting/journal/${late}/post`)).body.code).toBe(
      'PERIOD_SOFT_CLOSED',
    );

    const blocked = await send(clerk, 'patch', `/v1/accounting/periods/${jan}`, {
      status: 'closed',
    });
    expect(blocked.body).toMatchObject({ code: 'PERIOD_HAS_DRAFTS', drafts: 1 });
    await send(b.o.s, 'post', `/v1/accounting/journal/${late}/post`).expect(200); // owner may
    await send(clerk, 'patch', `/v1/accounting/periods/${jan}`, { status: 'closed' }).expect(200);

    const again = await draft(b.o.s, b, '2027-01-21', '10');
    expect((await send(b.o.s, 'post', `/v1/accounting/journal/${again}/post`)).body.code).toBe(
      'PERIOD_CLOSED',
    );
    expect(
      (await send(clerk, 'patch', `/v1/accounting/periods/${jan}`, { status: 'open' })).body.code,
    ).toBe('ONLY_OWNER_CAN_REOPEN');
    await send(b.o.s, 'patch', `/v1/accounting/periods/${jan}`, { status: 'open' }).expect(200);
  });
});

describe('races with a close', () => {
  /**
   * Another request, half way: holds its locks while `during` is sent, then commits.
   * `during` must not have looked at the data before that.
   */
  async function halfWay(
    b: Books,
    statements: [string, unknown[]][],
    during: () => request.Test,
  ): Promise<request.Response> {
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [b.o.companyId]);
      for (const [q, params] of statements) await c.query(q, params);
      const pending = during().then((r) => r);
      await new Promise((r) => setTimeout(r, 700));
      await c.query('COMMIT');
      return await pending;
    } finally {
      await c.end();
    }
  }
  const newDraft = (b: Books, date: string): [string, unknown[]] => [
    `INSERT INTO journal_entries (id, tenant_id, branch_id, date, source_type, created_by, updated_at)
     SELECT gen_random_uuid(), tenant_id, id, $1, 'manual', gen_random_uuid(), now() FROM branches LIMIT 1`,
    [date],
  ];
  const lockPeriod = (id: string): [string, unknown[]] => [
    'SELECT 1 FROM fiscal_periods WHERE id = $1 FOR SHARE',
    [id],
  ];

  it('posting waits for a period being closed, then is refused', async () => {
    const b = await books();
    const jan = (await get(b.o.s, '/v1/accounting/fiscal-years')).body[0].periods[0].id as string;
    const id = await draft(b.o.s, b, '2027-01-05', '10');
    const res = await halfWay(
      b,
      [["UPDATE fiscal_periods SET status = 'closed' WHERE id = $1", [jan]]],
      () => send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`),
    );
    expect(res.body).toMatchObject({ code: 'PERIOD_CLOSED' });
  });

  it('closing a period or a year waits for work already in it', async () => {
    const b = await books();
    const year = (await get(b.o.s, '/v1/accounting/fiscal-years')).body[0];
    const ids = year.periods.map((p: { id: string }) => p.id) as string[];
    const period = await halfWay(b, [lockPeriod(ids[0]!), newDraft(b, '2027-01-05')], () =>
      send(b.o.s, 'patch', `/v1/accounting/periods/${ids[0]}`, { status: 'closed' }),
    );
    expect(period.body).toMatchObject({ code: 'PERIOD_HAS_DRAFTS' });

    const b2 = await books();
    const y2 = (await get(b2.o.s, '/v1/accounting/fiscal-years')).body[0];
    const p2 = y2.periods.map((p: { id: string }) => p.id) as string[];
    for (const id of p2.slice(0, 11)) {
      await send(b2.o.s, 'patch', `/v1/accounting/periods/${id}`, { status: 'closed' }).expect(200);
    }
    const res = await halfWay(b2, [lockPeriod(p2[11]!), newDraft(b2, '2027-12-05')], () =>
      send(b2.o.s, 'post', `/v1/accounting/fiscal-years/${y2.id}/close`, {
        retainedEarningsAccountId: b2.acc['3102'],
      }),
    );
    expect(res.body).toMatchObject({ code: 'YEAR_HAS_DRAFTS' });
  });

  it('an entry being sent for approval cannot be edited underneath it', async () => {
    const b = await books();
    const id = await draft(b.o.s, b, '2027-01-05', '10');
    const res = await halfWay(
      b,
      [
        ['SELECT 1 FROM journal_entries WHERE id = $1 FOR UPDATE', [id]],
        [
          `WITH p AS (
             INSERT INTO approval_policies (id, tenant_id, doc_type, name, updated_at)
             SELECT gen_random_uuid(), tenant_id, 'accounting.journal', 'All', now()
               FROM journal_entries WHERE id = $1::text::uuid RETURNING id, tenant_id)
           INSERT INTO approval_requests (id, tenant_id, doc_type, doc_id, policy_id, levels, facts, requested_by)
           SELECT gen_random_uuid(), tenant_id, 'accounting.journal', $1::text, id, '[]', '{}', gen_random_uuid()
             FROM p`,
          [id],
        ],
      ],
      () => send(b.o.s, 'delete', `/v1/accounting/journal/${id}`),
    );
    expect(res.body).toMatchObject({ code: 'AWAITING_APPROVAL' });
  });
});

describe('database rules', () => {
  it('the database itself refuses edits to posted lines and unbalanced posted entries', async () => {
    const b = await books();
    const id = await draft(b.o.s, b, '2027-04-01', '200');
    await send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    const inTenant = async (q: string, params: unknown[] = []) => {
      await c.query('BEGIN');
      try {
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [b.o.companyId]);
        await c.query(q, params);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK');
        throw e;
      }
    };
    try {
      await expect(
        inTenant('UPDATE journal_lines SET debit_base = 1 WHERE entry_id = $1', [id]),
      ).rejects.toThrow(/JOURNAL_POSTED_IMMUTABLE/);
      await expect(
        inTenant("UPDATE journal_entries SET memo = 'x' WHERE id = $1", [id]),
      ).rejects.toThrow(/JOURNAL_POSTED_IMMUTABLE/);
      await expect(inTenant('DELETE FROM journal_entries WHERE id = $1', [id])).rejects.toThrow(
        /JOURNAL_POSTED_IMMUTABLE/,
      );
      // A draft with one side only cannot be flipped to posted, even bypassing the API.
      const lone = await draft(b.o.s, b, '2027-04-02', '10');
      await expect(
        inTenant('DELETE FROM journal_lines WHERE entry_id = $1 AND line_no = 2', [lone]).then(() =>
          inTenant(
            `UPDATE journal_entries SET status = 'posted', number = 'X-1', posted_at = now(),
               period_id = (SELECT id FROM fiscal_periods WHERE start_date = '2027-04-01') WHERE id = $1`,
            [lone],
          ),
        ),
      ).rejects.toThrow(/JOURNAL_UNBALANCED/);
    } finally {
      await c.end();
    }
  });

  it("one company cannot see or use another company's books", async () => {
    const a = await books();
    const b = await books();
    const id = await draft(a.o.s, a, '2027-01-05', '10');
    await get(b.o.s, `/v1/accounting/journal/${id}`).expect(404);
    const res = await send(b.o.s, 'post', '/v1/accounting/journal', {
      date: '2027-01-05',
      lines: [line(a.acc['1101']!, 'debit', '10'), line(b.acc['3101']!, 'credit', '10')],
    });
    expect(res.body.code).toBe('ACCOUNT_NOT_FOUND');
  });
});

describe('journal approvals', () => {
  it('a big manual entry waits for approval and posts when approved', async () => {
    const b = await books();
    const boss = await accountant(b, 'boss', BASIC);
    const members = (await get(b.o.s, '/v1/members').expect(200)).body as {
      userId: string;
      email: string;
    }[];
    const bossId = members.find((m) => m.email.startsWith('boss-'))!.userId;
    await send(b.o.s, 'post', '/v1/approval-policies', {
      docType: 'accounting.journal',
      name: 'Big journals',
      conditions: [{ field: 'amount', op: 'gte', value: '50000' }],
      levels: [{ approverType: 'user', approverId: bossId }],
    }).expect(201);

    const small = await draft(b.o.s, b, '2027-05-01', '100');
    expect((await send(b.o.s, 'post', `/v1/accounting/journal/${small}/post`)).body.status).toBe(
      'posted',
    );

    const big = await draft(b.o.s, b, '2027-05-02', '60000');
    const sent = (await send(b.o.s, 'post', `/v1/accounting/journal/${big}/post`).expect(200)).body;
    expect(sent.status).toBe('pending_approval');
    await send(b.o.s, 'put', `/v1/accounting/journal/${big}`, {
      date: '2027-05-02',
      lines: [line(b.acc['1101']!, 'debit', '1'), line(b.acc['3101']!, 'credit', '1')],
    }).expect(409);
    await send(boss, 'post', `/v1/approvals/requests/${sent.requestId}/approve`, {}).expect(200);
    const e = (await get(b.o.s, `/v1/accounting/journal/${big}`).expect(200)).body;
    expect(e).toMatchObject({ status: 'posted', number: 'JV-HQ-2027-000002' });
  });

  it('a withdrawn request leaves an ordinary draft: editable and sendable again', async () => {
    const b = await books();
    const boss = await accountant(b, 'boss2', BASIC);
    const members = (await get(b.o.s, '/v1/members').expect(200)).body as {
      userId: string;
      email: string;
    }[];
    await send(b.o.s, 'post', '/v1/approval-policies', {
      docType: 'accounting.journal',
      name: 'All journals',
      levels: [
        {
          approverType: 'user',
          approverId: members.find((m) => m.email.startsWith('boss2-'))!.userId,
        },
      ],
    }).expect(201);
    const id = await draft(b.o.s, b, '2027-05-02', '100');
    const post = () => send(b.o.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
    const first = (await post()).body;
    await send(b.o.s, 'post', `/v1/approvals/requests/${first.requestId}/cancel`).expect(204);
    await send(b.o.s, 'put', `/v1/accounting/journal/${id}`, {
      date: '2027-05-02',
      lines: [line(b.acc['1101']!, 'debit', '1'), line(b.acc['3101']!, 'credit', '1')],
    }).expect(200);
    const second = (await post()).body;
    expect(second.status).toBe('pending_approval');
    await send(boss, 'post', `/v1/approvals/requests/${second.requestId}/approve`, {}).expect(200);
    const e = (await get(b.o.s, `/v1/accounting/journal/${id}`).expect(200)).body;
    expect(e.status).toBe('posted');
  });
});
