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
import { EXCLUDED_COLUMNS, EXCLUDED_TABLES } from '../src/companies/export-tables.js';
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

async function exportAll(s: Sess) {
  const names = (await get(s, '/v1/company/export').expect(200)).body.tables as string[];
  const out = new Map<string, { columns: string[]; rows: (string | null)[][] }>();
  for (const name of names) {
    out.set(name, (await get(s, `/v1/company/export/${name}`).expect(200)).body);
  }
  return out;
}

describe('company data export', () => {
  it('gives every table of this company and nothing of another', async () => {
    const a = await ownerOf('export-a@example.com', 'شركة التصدير');
    const b = await ownerOf('export-b@example.com', 'شركة تانية');
    for (const [s, code] of [
      [a.s, 'AAA'],
      [b.s, 'BBB'],
    ] as const) {
      await send(s, 'post', '/v1/branches', { code, nameAr: code, nameEn: code }).expect(201);
    }
    const data = await exportAll(a.s);

    expect([...data.keys()]).toEqual(expect.arrayContaining(['company', 'branches', 'accounts']));
    for (const table of EXCLUDED_TABLES) expect(data.has(table)).toBe(false);
    for (const [name, t] of data) {
      expect(t.columns, name).not.toContain('tenant_id');
      for (const hidden of EXCLUDED_COLUMNS[name] ?? []) expect(t.columns).not.toContain(hidden);
    }
    expect(data.get('members_users')!.columns).toEqual(['user_id', 'email', 'status']);
    expect(data.get('subscription_events')!.columns).not.toContain('reason');
    expect(data.get('support_messages')!.columns).not.toContain('author_id');
    const text = JSON.stringify([...data.values()]);
    expect(text).toContain('AAA');
    expect(text).toContain('export-a@example.com');
    expect(text).not.toContain('BBB');
    expect(text).not.toContain('export-b@example.com');
    expect(text).not.toContain(b.companyId);
  });

  it('resumes from the key, records each page, and refuses what it does not list', async () => {
    const a = await ownerOf('export-c@example.com', 'شركة');
    const roles = (await get(a.s, '/v1/company/export/roles').expect(200)).body;
    expect(roles.next).toBeNull();
    const id = roles.rows[0][roles.columns.indexOf('id')];
    const rest = await get(
      a.s,
      `/v1/company/export/roles?after=${encodeURIComponent(JSON.stringify([id]))}`,
    ).expect(200);
    expect(rest.body.rows).toEqual(roles.rows.slice(1));
    // A key of two columns.
    await get(
      a.s,
      `/v1/company/export/role_permissions?after=${encodeURIComponent(JSON.stringify([id, 'a']))}`,
    ).expect(200);
    await get(a.s, '/v1/company/export/roles?after=nope').expect(400);
    const log = (await get(a.s, '/v1/company/export/audit_logs').expect(200)).body;
    expect(log.rows.filter((r: string[]) => r.includes('company.export')).length).toBeGreaterThan(
      2,
    );
    for (const table of ['users', 'sessions', 'zatca_units', 'pg_authid', 'roles%22--']) {
      await get(a.s, `/v1/company/export/${table}`).expect(404);
    }
  });

  it('is closed to someone without the permission', async () => {
    const a = await ownerOf('export-d@example.com', 'شركة');
    await send(a.s, 'post', '/v1/invitations', {
      email: 'auditor@example.com',
      roleId: a.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const token = tokenFromLastMail('auditor@example.com');
    const other = await signUpAndIn('auditor@example.com');
    await send(other, 'post', '/v1/invitations/accept', { token }).expect(200);
    await get(other, '/v1/company/export').expect(403);
    await get(other, '/v1/company/export/accounts').expect(403);
  });

  it('every column that looks like a secret is left out', async () => {
    const c = new pg.Client({ connectionString: db.migratorUrl });
    await c.connect();
    const { rows } = await c.query<{ table: string; column: string }>(`
      SELECT c.relname AS table, a.attname AS column
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute t ON t.attrelid = c.oid AND t.attname = 'tenant_id'
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
         AND a.attname ~ '(_enc|hash|token|secret|private|signature|password)'
       ORDER BY 1, 2`);
    await c.end();
    const open = rows.filter(
      (r) => !EXCLUDED_TABLES.includes(r.table) && !EXCLUDED_COLUMNS[r.table]?.includes(r.column),
    );
    // The chain hash of an e-invoice is printed in its QR code, not a secret. A consent's
    // signature is who signed and who witnessed: the hospital's own record, so it is exported.
    expect(open.map((r) => `${r.table}.${r.column}`)).toEqual([
      'clinic_consents.signature',
      'einvoice_documents.hash',
      'einvoice_documents.previous_hash',
    ]);
  });
});
