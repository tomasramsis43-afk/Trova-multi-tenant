import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;

const PASSWORD = 'correct horse battery';

function tokenFromLastMail(to: string): string {
  const mail = [...mailer.sent].reverse().find((m) => m.to === to);
  const m = mail?.text.match(/token=([A-Za-z0-9_-]+)/);
  if (!m?.[1]) throw new Error(`no verification mail for ${to}`);
  return decodeURIComponent(m[1]);
}

function cookiesOf(res: request.Response): Record<string, string> {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const out: Record<string, string> = {};
  for (const c of raw ?? []) {
    const [pair] = c.split(';');
    const [k, ...v] = pair!.split('=');
    out[k!] = v.join('=');
  }
  return out;
}

async function signUpAndIn(email: string): Promise<{ cookie: string; csrf: string }> {
  const server = app.getHttpServer();
  await request(server).post('/v1/auth/register').send({ email, password: PASSWORD }).expect(202);
  await request(server)
    .post('/v1/auth/verify-email')
    .send({ token: tokenFromLastMail(email) })
    .expect(200);
  const res = await request(server)
    .post('/v1/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);
  const c = cookiesOf(res);
  return {
    cookie: `trova_session=${c.trova_session}; trova_csrf=${c.trova_csrf}`,
    csrf: c.trova_csrf!,
  };
}

beforeAll(async () => {
  db = await createTestDb();
  app = await createApp(loadEnv({ NODE_ENV: 'test', DATABASE_URL: db.appUrl }));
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

describe('register and verify', () => {
  it('sends a verification link and does not reveal whether the email exists', async () => {
    const server = app.getHttpServer();
    const a = await request(server)
      .post('/v1/auth/register')
      .send({ email: 'Dup@Example.com', password: PASSWORD });
    const b = await request(server)
      .post('/v1/auth/register')
      .send({ email: 'dup@example.com', password: PASSWORD });
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(b.body).toEqual(a.body);
    expect(mailer.sent.filter((m) => m.to === 'dup@example.com')).toHaveLength(1);
  });

  it('rejects short passwords and unknown fields', async () => {
    const server = app.getHttpServer();
    await request(server)
      .post('/v1/auth/register')
      .send({ email: 'x@example.com', password: 'short' })
      .expect(400);
    await request(server)
      .post('/v1/auth/register')
      .send({ email: 'x@example.com', password: PASSWORD, role: 'admin' })
      .expect(400);
  });

  it('blocks login until the email is verified, and a token works only once', async () => {
    const server = app.getHttpServer();
    const email = 'verify@example.com';
    await request(server).post('/v1/auth/register').send({ email, password: PASSWORD }).expect(202);
    const login = await request(server).post('/v1/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.code).toBe('EMAIL_NOT_VERIFIED');

    const token = tokenFromLastMail(email);
    await request(server).post('/v1/auth/verify-email').send({ token }).expect(200);
    await request(server).post('/v1/auth/verify-email').send({ token }).expect(400);
    await request(server).post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
  });

  it('never puts the raw token in the database', async () => {
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: db.migratorUrl });
    await c.connect();
    try {
      const r = await c.query('SELECT token_hash FROM email_verification_tokens');
      for (const row of r.rows as { token_hash: string }[])
        expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await c.end();
    }
  });
});

describe('login and sessions', () => {
  it('gives the same answer for a wrong password and an unknown email', async () => {
    const server = app.getHttpServer();
    await signUpAndIn('known@example.com');
    const wrong = await request(server)
      .post('/v1/auth/login')
      .send({ email: 'known@example.com', password: 'wrong password!' });
    const unknown = await request(server)
      .post('/v1/auth/login')
      .send({ email: 'nobody@example.com', password: 'wrong password!' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('sets a HttpOnly session cookie', async () => {
    const server = app.getHttpServer();
    const email = 'cookie@example.com';
    await request(server).post('/v1/auth/register').send({ email, password: PASSWORD });
    await request(server)
      .post('/v1/auth/verify-email')
      .send({ token: tokenFromLastMail(email) });
    const res = await request(server).post('/v1/auth/login').send({ email, password: PASSWORD });
    const raw = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('trova_session='),
    );
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Lax/);
  });

  it('limits sign-ups from one address', async () => {
    const server = app.getHttpServer();
    for (let i = 0; i < 10; i++) {
      await request(server)
        .post('/v1/auth/register')
        .send({ email: `bulk${i}@example.com`, password: PASSWORD })
        .expect(202);
    }
    await request(server)
      .post('/v1/auth/register')
      .send({ email: 'bulk10@example.com', password: PASSWORD })
      .expect(429);
  });

  it('locks the account after repeated failures', async () => {
    const server = app.getHttpServer();
    await signUpAndIn('locked@example.com');
    for (let i = 0; i < 5; i++) {
      await request(server)
        .post('/v1/auth/login')
        .send({ email: 'locked@example.com', password: 'nope nope nope' });
    }
    const res = await request(server)
      .post('/v1/auth/login')
      .send({ email: 'locked@example.com', password: PASSWORD });
    expect(res.status).toBe(429);
  });

  it('requires a session for /me and rejects writes without the CSRF header', async () => {
    const server = app.getHttpServer();
    await request(server).get('/v1/me').expect(401);
    const { cookie } = await signUpAndIn('csrf@example.com');
    await request(server).get('/v1/me').set('Cookie', cookie).expect(200);
    await request(server).post('/v1/auth/logout').set('Cookie', cookie).expect(403);
  });

  it('logout kills the session', async () => {
    const server = app.getHttpServer();
    const { cookie, csrf } = await signUpAndIn('logout@example.com');
    await request(server)
      .post('/v1/auth/logout')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf)
      .expect(204);
    await request(server).get('/v1/me').set('Cookie', cookie).expect(401);
  });

  it('a made-up session token is refused', async () => {
    await request(app.getHttpServer())
      .get('/v1/me')
      .set('Cookie', 'trova_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')
      .expect(401);
  });
});

describe('companies', () => {
  it('a new user creates a company, becomes its member and it becomes active', async () => {
    const server = app.getHttpServer();
    const { cookie, csrf } = await signUpAndIn('owner@example.com');
    const before = await request(server).get('/v1/me').set('Cookie', cookie).expect(200);
    expect(before.body.companies).toEqual([]);
    expect(before.body.activeCompanyId).toBeNull();

    const created = await request(server)
      .post('/v1/companies')
      .set('Cookie', cookie)
      .set('x-csrf-token', csrf)
      .send({ legalName: 'شركة الاختبار', countryCode: 'SA' })
      .expect(201);

    const after = await request(server).get('/v1/me').set('Cookie', cookie).expect(200);
    expect(after.body.activeCompanyId).toBe(created.body.id);
    expect(after.body.companies).toEqual([
      { id: created.body.id, legalName: 'شركة الاختبار', tradeName: null, countryCode: 'SA' },
    ]);
  });

  it('a user cannot switch to a company they do not belong to', async () => {
    const server = app.getHttpServer();
    const a = await signUpAndIn('a-owner@example.com');
    const b = await signUpAndIn('b-owner@example.com');
    const companyA = await request(server)
      .post('/v1/companies')
      .set('Cookie', a.cookie)
      .set('x-csrf-token', a.csrf)
      .send({ legalName: 'Company A', countryCode: 'EG' })
      .expect(201);

    const res = await request(server)
      .post('/v1/session/company')
      .set('Cookie', b.cookie)
      .set('x-csrf-token', b.csrf)
      .send({ companyId: companyA.body.id });
    expect(res.status).toBe(403);

    const meB = await request(server).get('/v1/me').set('Cookie', b.cookie).expect(200);
    expect(meB.body.companies).toEqual([]);
    expect(meB.body.activeCompanyId).toBeNull();
  });
});
