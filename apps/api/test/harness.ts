import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import pg from 'pg';
import { ADMIN_URL, createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

export let db: TestDb;
export let app: INestApplication;
export let mailer: MemoryMailer;

export const PASSWORD = 'correct horse battery';
export type Sess = { cookie: string; csrf: string };

export function tokenFromLastMail(to: string): string {
  const mail = [...mailer.sent].reverse().find((m) => m.to === to);
  const m = mail?.text.match(/token=([A-Za-z0-9_%-]+)/);
  if (!m?.[1]) throw new Error(`no mail with a token for ${to}`);
  return decodeURIComponent(m[1]);
}

export function sessOf(res: request.Response): Sess {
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

export const get = (s: Sess, path: string) =>
  request(app.getHttpServer()).get(path).set('Cookie', s.cookie);
export function send(
  s: Sess,
  method: 'post' | 'put' | 'patch' | 'delete',
  path: string,
  body?: object,
) {
  const agent = request(app.getHttpServer());
  const req = agent[method](path);
  return req.set('Cookie', s.cookie).set('x-csrf-token', s.csrf).send(body);
}

export async function signUpAndIn(email: string): Promise<Sess> {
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

export async function enableMfa(s: Sess): Promise<void> {
  const setup = await send(s, 'post', '/v1/me/mfa/setup').expect(200);
  await send(s, 'post', '/v1/me/mfa/enable', {
    code: totpAt(setup.body.secret, currentStep()),
  }).expect(200);
}

export async function ownerOf(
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

/** Clinic invoices whose billed lines do not add up to their total. */
async function unsplit(): Promise<string[]> {
  if (!db) return [];
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const { rows } = await client.query<{ bad: string }>(`
      WITH clinic AS (
        SELECT invoice_id AS id FROM bookings UNION SELECT invoice_id FROM clinic_claims
        UNION SELECT invoice_id FROM clinic_orders UNION SELECT invoice_id FROM clinic_admissions
        UNION SELECT invoice_id FROM clinic_extra_claims
        UNION SELECT invoice_id FROM clinic_billed_lines)
      SELECT i.number || ' ' || i.total || ' <> ' || coalesce(sum(l.amount), 0) AS bad
        FROM clinic c JOIN sales_invoices i ON i.id = c.id
        LEFT JOIN clinic_billed_lines l ON l.invoice_id = i.id
       GROUP BY i.id, i.number, i.total HAVING coalesce(sum(l.amount), 0) <> i.total`);
    return rows.map((r) => r.bad);
  } finally {
    await client.end();
  }
}

/** Call once at the top of a test file. */
export function useApp(env: Record<string, string> = {}): void {
  beforeAll(async () => {
    db = await createTestDb();
    app = await createApp(
      loadEnv({
        NODE_ENV: 'test',
        DATABASE_URL: db.appUrl,
        FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        ...env,
      }),
    );
    await app.init();
    mailer = app.get(MemoryMailer);
  }, 120_000);

  afterAll(async () => {
    // Every clinic invoice the file made splits into lines that add up to it.
    expect(await unsplit()).toEqual([]);
    await app?.close();
    await db?.drop();
  });

  beforeEach(() => {
    mailer.sent.length = 0;
    app.get(RateLimiter).clear();
  });
}

export async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

let seq = 0;
/** A company with a chart of accounts, one warehouse and two stock items. */
export async function company(firstYearStart = '2027-01-01') {
  seq += 1;
  const o = await ownerOf(`own${seq}-${randomBytes(3).toString('hex')}@example.com`, `Co ${seq}`);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const pick = (type: string) =>
    accounts.find((a) => a.type === type && a.isPostable && !a.controlKind)!.id;
  const branch = ((await get(s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const warehouse = async (code: string) =>
    (
      await send(s, 'post', '/v1/inventory/warehouses', {
        branchId: branch,
        code,
        nameAr: code,
        nameEn: code,
      }).expect(201)
    ).body.id as string;
  const item = async (sku: string) =>
    (
      await send(s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
      }).expect(201)
    ).body.id as string;
  const wh = await warehouse('MAIN');
  return { o, s, acc, pick, branch, wh, warehouse, itemA: await item('A') };
}

export type Co = Awaited<ReturnType<typeof company>>;

/** A member whose only role holds these permissions. */
export async function member(c: Co, email: string, permissions: string[]): Promise<Sess> {
  const role = (
    await send(c.s, 'post', '/v1/roles', {
      key: `r_${randomBytes(4).toString('hex')}`,
      nameAr: email,
      nameEn: email,
      permissions,
    }).expect(201)
  ).body.id as string;
  return join(c.s, email, role);
}
