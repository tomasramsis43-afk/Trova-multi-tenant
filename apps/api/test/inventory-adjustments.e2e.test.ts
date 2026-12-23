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
  const o = await ownerOf(`inv${seq}@example.com`, `Stock Co ${seq}`);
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

const body = (c: Co, over: Record<string, unknown> = {}) => ({
  kind: 'opening',
  warehouseId: c.wh,
  date: '2027-01-05',
  offsetAccountId: c.acc['3101'],
  lines: [
    { itemId: c.itemA, qty: '10', unitCost: '5' },
    { itemId: c.itemB, qty: '4', unitCost: '2.5' },
  ],
  ...over,
});

async function stockOf(c: Co, itemId: string) {
  const rows = (await get(c.o.s, `/v1/inventory/stock?itemId=${itemId}`).expect(200)).body as {
    qty: string;
    value: string;
  }[];
  return rows[0] ?? { qty: '0', value: '0' };
}

async function closing(c: Co, code: string): Promise<string> {
  const tb = (await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200))
    .body;
  return tb.rows.find((r: { code: string }) => r.code === code)?.closing ?? '0.00';
}

describe('opening balances', () => {
  it('post stock and one journal entry; stock value equals the inventory account', async () => {
    const c = await company();
    const id = (await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c)).expect(201)).body
      .id;
    const res = await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    expect(res.body.status).toBe('posted');
    expect(res.body.number).toMatch(/^OPN-.+-2027-000001$/);

    const doc = (await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body;
    expect(doc).toMatchObject({ status: 'posted', kind: 'opening', date: '2027-01-05' });
    const je = (await get(c.o.s, `/v1/accounting/journal/${doc.journalEntryId}`).expect(200)).body;
    expect(je).toMatchObject({
      status: 'posted',
      sourceType: 'inventory.adjustment',
      sourceId: id,
    });
    expect(je.lines).toHaveLength(2);
    expect(je.lines[0]).toMatchObject({ accountId: c.acc['1104'], debitBase: '60.00' });
    expect(je.lines[1]).toMatchObject({ accountId: c.acc['3101'], creditBase: '60.00' });

    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '10', value: '50' });
    expect(await stockOf(c, c.itemB)).toMatchObject({ qty: '4', value: '10' });
    const valuation = (await get(c.o.s, '/v1/inventory/valuation').expect(200)).body;
    expect(Number(valuation.total)).toBe(60);
    expect(await closing(c, '1104')).toBe('60.00');
  });

  it('numbers follow each other without gaps', async () => {
    const c = await company();
    const numbers: string[] = [];
    for (const item of [c.itemA, c.itemB]) {
      const id = (
        await send(
          c.o.s,
          'post',
          '/v1/inventory/adjustments',
          body(c, { lines: [{ itemId: item, qty: '1', unitCost: '1' }] }),
        ).expect(201)
      ).body.id;
      numbers.push(
        (await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200)).body.number,
      );
    }
    expect(numbers.map((n) => n.slice(-6))).toEqual(['000001', '000002']);
  });

  it('check what the document says before it is saved', async () => {
    const c = await company();
    const bad = async (over: Record<string, unknown>, code: string) => {
      const res = await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c, over));
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(code);
    };
    await bad({ lines: [{ itemId: c.itemA, qty: '-1' }] }, 'OPENING_QTY_MUST_BE_POSITIVE');
    await bad({ lines: [{ itemId: c.itemA, qty: '3' }] }, 'COST_REQUIRED');
    await bad(
      {
        lines: [
          { itemId: c.itemA, qty: '3', unitCost: '1' },
          { itemId: c.itemA, qty: '2', unitCost: '1' },
        ],
      },
      'DUPLICATE_ITEM',
    );
    await bad({ offsetAccountId: c.expense }, 'OPENING_OFFSET_MUST_BE_EQUITY');
    await bad({ offsetAccountId: c.acc['1104'] }, 'OFFSET_ACCOUNT_INVALID');
    await bad({ lines: [{ itemId: c.itemA, qty: '0', unitCost: '1' }] }, 'QTY_INVALID');
    await bad(
      { kind: 'adjustment', lines: [{ itemId: c.itemA, qty: '-1', unitCost: '2' }] },
      'COST_NOT_ALLOWED_ON_REMOVAL',
    );
  });

  it('a zero-value document is refused when posted and leaves nothing behind', async () => {
    const c = await company();
    const id = (
      await send(
        c.o.s,
        'post',
        '/v1/inventory/adjustments',
        body(c, { lines: [{ itemId: c.itemA, qty: '5', unitCost: '0' }] }),
      ).expect(201)
    ).body.id;
    const res = await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ZERO_VALUE_ADJUSTMENT');
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '0' });
    expect((await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body.status).toBe(
      'draft',
    );
  });
});

describe('corrections', () => {
  async function stocked(c: Co) {
    const id = (await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c)).expect(201)).body
      .id;
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
  }

  it('a shortage costs stock at the average and moves value to the loss account', async () => {
    const c = await company();
    await stocked(c);
    const id = (
      await send(
        c.o.s,
        'post',
        '/v1/inventory/adjustments',
        body(c, {
          kind: 'adjustment',
          date: '2027-02-01',
          offsetAccountId: c.expense,
          lines: [{ itemId: c.itemA, qty: '-3' }],
        }),
      ).expect(201)
    ).body.id;
    const res = await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    expect(res.body.number).toMatch(/^ADJ-.+-2027-000001$/);
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '7', value: '35' });
    expect(await closing(c, '1104')).toBe('45.00');
    expect((await get(c.o.s, '/v1/inventory/valuation').expect(200)).body.total).toMatch(/^45/);
    const doc = (await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body;
    const je = (await get(c.o.s, `/v1/accounting/journal/${doc.journalEntryId}`).expect(200)).body;
    expect(je.lines[0]).toMatchObject({ accountId: c.expense, debitBase: '15.00' });
    expect(je.lines[1]).toMatchObject({ accountId: c.acc['1104'], creditBase: '15.00' });
  });

  it('a gain and a shortage in one document post as two pairs of lines', async () => {
    const c = await company();
    await stocked(c);
    const id = (
      await send(
        c.o.s,
        'post',
        '/v1/inventory/adjustments',
        body(c, {
          kind: 'adjustment',
          date: '2027-02-01',
          offsetAccountId: c.expense,
          lines: [
            { itemId: c.itemA, qty: '-2' },
            { itemId: c.itemB, qty: '2', unitCost: '3' },
          ],
        }),
      ).expect(201)
    ).body.id;
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    const doc = (await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body;
    const je = (await get(c.o.s, `/v1/accounting/journal/${doc.journalEntryId}`).expect(200)).body;
    expect(je.lines).toHaveLength(4);
    expect(await closing(c, '1104')).toBe('56.00'); // 60 + 6 - 10
  });

  it('removing more than is on hand is refused and changes nothing', async () => {
    const c = await company();
    await stocked(c);
    const id = (
      await send(
        c.o.s,
        'post',
        '/v1/inventory/adjustments',
        body(c, {
          kind: 'adjustment',
          date: '2027-02-01',
          offsetAccountId: c.expense,
          lines: [
            { itemId: c.itemB, qty: '-1' },
            { itemId: c.itemA, qty: '-11' },
          ],
        }),
      ).expect(201)
    ).body.id;
    const res = await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('INSUFFICIENT_STOCK');
    expect(await stockOf(c, c.itemB)).toMatchObject({ qty: '4' });
    expect(await closing(c, '1104')).toBe('60.00');
    expect((await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body.status).toBe(
      'draft',
    );
  });

  it('a posted document cannot be changed, deleted or posted again', async () => {
    const c = await company();
    const id = (await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c)).expect(201)).body
      .id;
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    for (const res of [
      await send(c.o.s, 'put', `/v1/inventory/adjustments/${id}`, body(c)),
      await send(c.o.s, 'delete', `/v1/inventory/adjustments/${id}`),
      await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`),
    ]) {
      expect(res.status).toBe(409);
    }
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '10' });
  });

  it('a draft can be edited and deleted', async () => {
    const c = await company();
    const id = (await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c)).expect(201)).body
      .id;
    await send(c.o.s, 'put', `/v1/inventory/adjustments/${id}`, body(c, { memo: 'second' })).expect(
      200,
    );
    expect((await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body.memo).toBe(
      'second',
    );
    await send(c.o.s, 'delete', `/v1/inventory/adjustments/${id}`).expect(204);
    await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(404);
  });

  it('refuses a date in a closed period', async () => {
    const c = await company();
    const periods = (await get(c.o.s, '/v1/accounting/fiscal-years').expect(200)).body[0]
      .periods as {
      id: string;
      number: number;
    }[];
    await send(
      c.o.s,
      'patch',
      `/v1/accounting/periods/${periods.find((p) => p.number === 1)!.id}`,
      {
        status: 'closed',
      },
    ).expect(200);
    const id = (await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c)).expect(201)).body
      .id;
    const res = await send(c.o.s, 'post', `/v1/inventory/adjustments/${id}/post`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PERIOD_CLOSED');
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '0' });
  });
});

describe('approval and access', () => {
  async function withPolicy() {
    const c = await company();
    const manager = (
      await send(c.o.s, 'post', '/v1/roles', {
        key: 'stock_manager',
        nameAr: 'm',
        nameEn: 'm',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const clerkRole = (
      await send(c.o.s, 'post', '/v1/roles', {
        key: 'stock_clerk',
        nameAr: 'c',
        nameEn: 'c',
        permissions: [
          'inventory.adjustments.view',
          'inventory.adjustments.create',
          'inventory.adjustments.post',
          'inventory.stock.view',
        ],
      }).expect(201)
    ).body.id as string;
    const clerk = await join(c.o.s, `clerk-${seq}@example.com`, clerkRole);
    const mgr = await join(c.o.s, `mgr-${seq}@example.com`, manager);
    await send(c.o.s, 'post', '/v1/approval-policies', {
      docType: 'inventory.adjustment',
      name: 'Big stock changes',
      conditions: [{ field: 'amount', op: 'gte', value: '100' }],
      levels: [{ approverType: 'role', approverId: manager }],
    }).expect(201);
    return { c, clerk, mgr };
  }

  it('a big document waits for approval, then posts when approved', async () => {
    const { c, clerk, mgr } = await withPolicy();
    const id = (
      await send(
        clerk,
        'post',
        '/v1/inventory/adjustments',
        body(c, {
          lines: [{ itemId: c.itemA, qty: '30', unitCost: '5' }],
        }),
      ).expect(201)
    ).body.id;
    const res = await send(clerk, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    expect(res.body.status).toBe('pending_approval');
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '0' });
    expect((await send(clerk, 'put', `/v1/inventory/adjustments/${id}`, body(c))).body.code).toBe(
      'AWAITING_APPROVAL',
    );
    await send(mgr, 'post', `/v1/approvals/requests/${res.body.requestId}/approve`, {}).expect(200);
    const doc = (await get(c.o.s, `/v1/inventory/adjustments/${id}`).expect(200)).body;
    expect(doc.status).toBe('posted');
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '30', value: '150' });
    expect(await closing(c, '1104')).toBe('150.00');
  });

  it('a small document posts at once', async () => {
    const { c, clerk } = await withPolicy();
    const id = (
      await send(
        clerk,
        'post',
        '/v1/inventory/adjustments',
        body(c, {
          lines: [{ itemId: c.itemA, qty: '2', unitCost: '5' }],
        }),
      ).expect(201)
    ).body.id;
    const res = await send(clerk, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    expect(res.body.status).toBe('posted');
  });

  it('rejecting closes the document; cancelling returns it to draft', async () => {
    const { c, clerk, mgr } = await withPolicy();
    const big = { lines: [{ itemId: c.itemA, qty: '30', unitCost: '5' }] };
    const a = (await send(clerk, 'post', '/v1/inventory/adjustments', body(c, big)).expect(201))
      .body.id;
    const ra = (await send(clerk, 'post', `/v1/inventory/adjustments/${a}/post`).expect(200)).body
      .requestId;
    await send(mgr, 'post', `/v1/approvals/requests/${ra}/reject`, { comment: 'no' }).expect(200);
    expect((await get(c.o.s, `/v1/inventory/adjustments/${a}`).expect(200)).body.status).toBe(
      'rejected',
    );
    expect((await send(clerk, 'post', `/v1/inventory/adjustments/${a}/post`)).status).toBe(409);

    const b = (await send(clerk, 'post', '/v1/inventory/adjustments', body(c, big)).expect(201))
      .body.id;
    const rb = (await send(clerk, 'post', `/v1/inventory/adjustments/${b}/post`).expect(200)).body
      .requestId;
    await send(clerk, 'post', `/v1/approvals/requests/${rb}/cancel`, {}).expect(204);
    expect((await get(c.o.s, `/v1/inventory/adjustments/${b}`).expect(200)).body.status).toBe(
      'draft',
    );
    expect(await stockOf(c, c.itemA)).toMatchObject({ qty: '0' });
  });

  it('needs its own permissions, and a company cannot see another one’s documents', async () => {
    const { c, clerk } = await withPolicy();
    const viewer = await join(
      c.o.s,
      `viewer-${seq}@example.com`,
      (
        await send(c.o.s, 'post', '/v1/roles', {
          key: 'stock_viewer',
          nameAr: 'v',
          nameEn: 'v',
          permissions: ['inventory.adjustments.view'],
        }).expect(201)
      ).body.id,
    );
    const id = (await send(clerk, 'post', '/v1/inventory/adjustments', body(c)).expect(201)).body
      .id;
    await get(viewer, `/v1/inventory/adjustments/${id}`).expect(200);
    await send(viewer, 'post', '/v1/inventory/adjustments', body(c)).expect(403);
    await send(viewer, 'post', `/v1/inventory/adjustments/${id}/post`).expect(403);

    const other = await company();
    await get(other.o.s, `/v1/inventory/adjustments/${id}`).expect(404);
    expect((await get(other.o.s, '/v1/inventory/adjustments').expect(200)).body).toEqual([]);
  });

  it('is closed to a company that switched inventory off', async () => {
    const c = await company();
    await send(c.o.s, 'put', '/v1/subscription/modules', { modules: ['sales'] }).expect(200);
    const res = await get(c.o.s, '/v1/inventory/adjustments');
    expect(res.body).toMatchObject({ code: 'MODULE_DISABLED', module: 'inventory' });
  });
});

describe('units of measure', () => {
  it('replaces the unit list and refuses the base unit, a repeat or a zero factor', async () => {
    const c = await company();
    const path = `/v1/inventory/items/${c.itemA}/units`;
    await send(c.o.s, 'put', path, { units: [{ unit: 'carton', factor: '12' }] }).expect(200);
    await send(c.o.s, 'put', path, { units: [{ unit: 'box', factor: '6' }] }).expect(200);
    expect((await get(c.o.s, path).expect(200)).body).toEqual([{ unit: 'box', factor: '6' }]);
    await send(c.o.s, 'put', path, { units: [{ unit: 'pcs', factor: '2' }] }).expect(409);
    await send(c.o.s, 'put', path, {
      units: [
        { unit: 'box', factor: '6' },
        { unit: 'box', factor: '8' },
      ],
    }).expect(409);
    await send(c.o.s, 'put', path, { units: [{ unit: 'box', factor: '0' }] }).expect(400);
  });
});

describe('stock counts', () => {
  const start = (c: Co, over: Record<string, unknown> = {}) =>
    send(c.o.s, 'post', '/v1/inventory/counts', {
      warehouseId: c.wh,
      date: '2027-01-20',
      offsetAccountId: c.expense,
      ...over,
    });
  const record = (c: Co, id: string, lines: object[]) =>
    send(c.o.s, 'put', `/v1/inventory/counts/${id}/lines`, { lines });
  const complete = (c: Co, id: string) =>
    send(c.o.s, 'post', `/v1/inventory/counts/${id}/complete`);
  async function postDoc(c: Co, over: Record<string, unknown> = {}) {
    const d = await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c, over)).expect(201);
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${d.body.id}/post`).expect(200);
  }

  it('freezes the books, counts in cartons and keeps moves made during the count', async () => {
    const c = await company();
    await postDoc(c);
    await send(c.o.s, 'put', `/v1/inventory/items/${c.itemB}/units`, {
      units: [{ unit: 'carton', factor: '6' }],
    }).expect(200);
    const id = (await start(c).expect(201)).body.id as string;
    await start(c).expect(409);

    // Three of A leave the warehouse after the freeze.
    await postDoc(c, {
      kind: 'adjustment',
      date: '2027-01-20',
      offsetAccountId: c.expense,
      lines: [{ itemId: c.itemA, qty: '-3' }],
    });

    await complete(c, id).expect(409);
    // A: 9 found where the books said 10. B: one carton where they said 4 pieces.
    await record(c, id, [
      { itemId: c.itemA, qty: '9' },
      { itemId: c.itemB, qty: '1', unit: 'carton' },
    ]).expect(204);
    const done = await complete(c, id).expect(200);
    const adj = done.body.adjustmentId as string;
    await send(c.o.s, 'put', `/v1/inventory/adjustments/${adj}`, body(c)).expect(409);
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${adj}/post`).expect(200);

    expect(Number((await stockOf(c, c.itemA)).qty)).toBe(6);
    expect(Number((await stockOf(c, c.itemB)).qty)).toBe(6);
    await record(c, id, [{ itemId: c.itemA, qty: '1' }]).expect(409);
  });

  it('writes no document when nothing differs, and lets the draft be thrown away', async () => {
    const c = await company();
    await postDoc(c);
    const same = (await start(c, { itemIds: [c.itemA] }).expect(201)).body.id as string;
    await record(c, same, [{ itemId: c.itemB, qty: '1' }]).expect(400);
    await record(c, same, [{ itemId: c.itemA, qty: '10' }]).expect(204);
    expect((await complete(c, same).expect(200)).body.adjustmentId).toBeNull();

    const off = (await start(c, { itemIds: [c.itemA] }).expect(201)).body.id as string;
    await record(c, off, [{ itemId: c.itemA, qty: '8' }]).expect(204);
    const adj = (await complete(c, off).expect(200)).body.adjustmentId as string;
    await send(c.o.s, 'delete', `/v1/inventory/adjustments/${adj}`).expect(204);
    const after = await get(c.o.s, `/v1/inventory/counts/${off}`).expect(200);
    expect(after.body).toMatchObject({ status: 'completed', adjustmentId: null });

    const dropped = (await start(c).expect(201)).body.id as string;
    await send(c.o.s, 'post', `/v1/inventory/counts/${dropped}/cancel`).expect(204);
    await complete(c, dropped).expect(409);
  });
});

describe('inventory reports', () => {
  it('lists low and idle stock and puts the valuation next to the ledger', async () => {
    const c = await company();
    await send(c.o.s, 'patch', `/v1/inventory/items/${c.itemA}`, { reorderLevel: '10' }).expect(
      200,
    );
    await send(c.o.s, 'patch', `/v1/inventory/items/${c.itemB}`, { reorderLevel: '1' }).expect(200);
    // Books open in 2027; a receipt that early is never older than `days` against today.
    const d = await send(c.o.s, 'post', '/v1/inventory/adjustments', body(c)).expect(201);
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${d.body.id}/post`).expect(200);

    const low = (await get(c.o.s, '/v1/inventory/reports/low-stock').expect(200)).body;
    expect(low.map((r: { itemId: string }) => r.itemId)).toEqual([c.itemA]);

    const idle = await get(c.o.s, '/v1/inventory/reports/slow-moving?days=1').expect(200);
    expect(idle.body).toEqual([]);

    const v = (await get(c.o.s, '/v1/inventory/valuation').expect(200)).body;
    expect(Number(v.ledger)).toBe(Number(v.total));
  });
});

describe('batches and serials', () => {
  async function tracked(c: Co, sku: string, tracking: 'batch' | 'serial') {
    const res = await send(c.o.s, 'post', '/v1/inventory/items', {
      sku,
      nameAr: sku,
      nameEn: sku,
      baseUnit: 'pcs',
      tracking,
    }).expect(201);
    return res.body.id as string;
  }
  async function post(c: Co, lines: object[], status = 200) {
    const d = await send(
      c.o.s,
      'post',
      '/v1/inventory/adjustments',
      body(c, { kind: 'adjustment', offsetAccountId: c.expense, lines }),
    ).expect(201);
    return send(c.o.s, 'post', `/v1/inventory/adjustments/${d.body.id}/post`).expect(status);
  }

  it('keeps each batch on its own balance and lists the first to expire first', async () => {
    const c = await company();
    const item = await tracked(c, 'MILK', 'batch');
    await post(c, [{ itemId: item, qty: '5', unitCost: '1' }], 409);
    await post(c, [
      { itemId: item, qty: '5', unitCost: '1', lotCode: 'LATE', expiryDate: '2027-09-01' },
      { itemId: item, qty: '3', unitCost: '1', lotCode: 'SOON', expiryDate: '2027-03-01' },
    ]);
    await post(c, [{ itemId: item, qty: '-4', lotCode: 'SOON' }], 409);
    await post(c, [{ itemId: item, qty: '-2', lotCode: 'SOON' }]);
    const lots = (await get(c.o.s, `/v1/inventory/lots?itemId=${item}`).expect(200)).body;
    expect(lots.map((l: { lotCode: string; qty: string }) => [l.lotCode, Number(l.qty)])).toEqual([
      ['SOON', 1],
      ['LATE', 5],
    ]);
    await send(c.o.s, 'patch', `/v1/inventory/items/${item}`, { tracking: 'none' }).expect(409);
  });

  it('holds a serial once and counts it, including one the books did not know', async () => {
    const c = await company();
    const item = await tracked(c, 'PHONE', 'serial');
    await post(c, [{ itemId: item, qty: '2', unitCost: '100', lotCode: 'S1' }], 409);
    await post(c, [{ itemId: item, qty: '1', unitCost: '100', lotCode: 'S1' }]);
    await post(c, [{ itemId: item, qty: '1', unitCost: '100', lotCode: 'S1' }], 409);

    const id = (
      await send(c.o.s, 'post', '/v1/inventory/counts', {
        warehouseId: c.wh,
        date: '2027-01-20',
        offsetAccountId: c.expense,
        itemIds: [item],
      }).expect(201)
    ).body.id as string;
    await send(c.o.s, 'put', `/v1/inventory/counts/${id}/lines`, {
      lines: [
        { itemId: item, qty: '0', lotCode: 'S1' },
        { itemId: item, qty: '1', lotCode: 'S2', unitCost: '100' },
      ],
    }).expect(204);
    const done = await send(c.o.s, 'post', `/v1/inventory/counts/${id}/complete`).expect(200);
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${done.body.adjustmentId}/post`).expect(
      200,
    );
    const lots = (await get(c.o.s, `/v1/inventory/lots?itemId=${item}`).expect(200)).body;
    expect(lots.map((l: { lotCode: string }) => l.lotCode)).toEqual(['S2']);
  });
});
