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

describe('stock transfers', () => {
  it('moves stock at cost, once, and all lines or none', async () => {
    const c = await company();
    const second = (
      await send(c.o.s, 'post', '/v1/inventory/warehouses', {
        branchId: c.branch,
        code: 'W2',
        nameAr: 'الثاني',
        nameEn: 'Second',
      }).expect(201)
    ).body.id as string;
    const opening = (
      await send(c.o.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: c.wh,
        date: '2027-01-01',
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
      }).expect(201)
    ).body.id as string;
    await send(c.o.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);

    const body = {
      id: '0b9f3a52-6c1e-4f0a-9d2b-1a7c5e8f4b10',
      fromWarehouseId: c.wh,
      toWarehouseId: second,
      date: '2027-01-02',
      lines: [{ itemId: c.itemA, qty: '4' }],
    };
    const first = await send(c.o.s, 'post', '/v1/inventory/transfers', body).expect(200);
    expect(Number(first.body.lines[0].totalCost)).toBe(20);
    const again = await send(c.o.s, 'post', '/v1/inventory/transfers', body).expect(200);
    expect(again.body.number).toBe(first.body.number);
    expect(Number(again.body.lines[0].totalCost)).toBe(20);
    const others = [
      { date: '2027-01-03' },
      { fromWarehouseId: second, toWarehouseId: c.wh },
      { lines: [{ itemId: c.itemA, qty: '5' }] },
      { lines: [...body.lines, ...body.lines] },
    ];
    const reused = async (more: object) => {
      const r = await send(c.o.s, 'post', '/v1/inventory/transfers', { ...body, ...more });
      expect([r.status, r.body.code]).toEqual([409, 'REQUEST_ID_REUSED']);
    };
    for (const more of others) await reused(more);
    // Older transfers left moves and no document.
    const legacy = new pg.Client({ connectionString: db.migratorUrl });
    await legacy.connect();
    await legacy.query('TRUNCATE stock_transfer_lines, stock_transfers');
    await legacy.end();
    for (const more of others) await reused(more);
    await send(c.o.s, 'post', '/v1/inventory/transfers', body).expect(200);

    const past = (
      await request(app.getHttpServer())
        .get('/v1/inventory/transfers')
        .set('Cookie', c.o.s.cookie)
        .expect(200)
    ).body;
    expect(past).toMatchObject([
      { id: body.id, date: '2027-01-02', lineCount: 1, value: '20.000000' },
    ]);

    // itemB has no stock, so the itemA line must roll back too.
    await send(c.o.s, 'post', '/v1/inventory/transfers', {
      ...body,
      id: '5d1c7e90-2a4b-4c3d-8e6f-9b0a1c2d3e4f',
      lines: [
        { itemId: c.itemA, qty: '1' },
        { itemId: c.itemB, qty: '1' },
      ],
    }).expect(409);

    const url = new URL(process.env.TEST_DATABASE_ADMIN_URL!);
    url.pathname = `/${db.name}`;
    const admin = new pg.Client({ connectionString: url.href });
    await admin.connect();
    const moves = await admin.query(
      "SELECT count(*)::int AS n FROM stock_moves WHERE source_type = 'stock_transfer'",
    );
    await admin.end();
    expect(moves.rows[0].n).toBe(2);
  });
});
