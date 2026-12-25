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
import { JobWorker } from '../src/jobs/worker.service.js';
import { enqueue } from '../src/jobs/queue.js';
import { PrismaService } from '../src/database/prisma.service.js';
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

async function sql(text: string, params: unknown[] = []): Promise<pg.QueryResult> {
  const c = new pg.Client({ connectionString: db.migratorUrl });
  await c.connect();
  try {
    return await c.query(text, params);
  } finally {
    await c.end();
  }
}

async function makePlatformAdmin(email: string): Promise<Sess> {
  const s = await signUpAndIn(email);
  await enableMfa(s);
  await sql('INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1', [email]);
  return s;
}

async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

describe('notifications', () => {
  it('the owner hears when someone joins, in the app and by queued email', async () => {
    const o = await ownerOf('notify-owner@example.com', 'Notify Co');
    const emp = await join(o.s, 'notify-emp@example.com', o.roles.auditor!);

    const mine = await get(o.s, '/v1/notifications').expect(200);
    expect(mine.body.unreadCount).toBe(1);
    expect(mine.body.items[0]).toMatchObject({
      kind: 'member.joined',
      link: '/settings/members',
      readAt: null,
    });
    expect(mine.body.items[0].bodyEn).toContain('notify-emp@example.com');

    // The email waits in the queue until the worker runs.
    const joinedMail = (m: { to: string; subject: string }) =>
      m.to === 'notify-owner@example.com' && m.subject.startsWith('Trova: ');
    expect(mailer.sent.some(joinedMail)).toBe(false);
    await app.get(JobWorker).runOnce();
    const mail = mailer.sent.find(joinedMail);
    expect(mail?.subject).toBe('Trova: انضم مستخدم جديد');
    // The queued job carries the designed version to the mailer, next to the text.
    expect(mail?.html).toContain('<html lang="ar" dir="rtl">');
    expect(mail?.html).toContain('/settings/members"');
    expect(mail?.text).toContain('/settings/members');

    // Each user sees only their own.
    expect((await get(emp, '/v1/notifications').expect(200)).body.items).toEqual([]);
    await send(emp, 'post', `/v1/notifications/${mine.body.items[0].id}/read`).expect(404);

    await send(o.s, 'post', `/v1/notifications/${mine.body.items[0].id}/read`).expect(204);
    expect((await get(o.s, '/v1/notifications?unread=true')).body).toEqual({
      unreadCount: 0,
      items: [],
    });
  });

  it('owners are told when Trova staff suspend the subscription', async () => {
    const admin = await makePlatformAdmin('notify-staff@example.com');
    const o = await ownerOf('notify-sus@example.com', 'Notify Suspend Co');
    await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
      action: 'suspend',
      reason: 'test',
    }).expect(200);
    const n = await get(o.s, '/v1/notifications').expect(200);
    expect(n.body.items[0]).toMatchObject({
      kind: 'subscription.suspend',
      titleEn: 'Your subscription is suspended',
    });
    // Marking as read still works while suspended.
    await send(o.s, 'post', '/v1/notifications/read-all').expect(200);
    await app.get(JobWorker).runOnce();
    expect(
      mailer.sent.some((m) => m.to === 'notify-sus@example.com' && m.subject.includes('إيقاف')),
    ).toBe(true);
  });
});

describe('job queue', () => {
  it('retries a failing job, then gives up', async () => {
    const worker = app.get(JobWorker);
    let calls = 0;
    worker.register('test.fail', async () => {
      calls += 1;
      throw new Error('boom');
    });
    const prisma = app.get(PrismaService);
    const id = await prisma.forContext({}, (tx) =>
      enqueue(tx, 'test.fail', { n: 1 }, { maxAttempts: 2 }),
    );
    await worker.runOnce();
    let row = (await sql('SELECT status, attempts, last_error FROM jobs WHERE id = $1', [id]))
      .rows[0];
    expect(row).toMatchObject({ status: 'queued', attempts: 1, last_error: 'boom' });

    await sql('UPDATE jobs SET run_at = now() WHERE id = $1', [id]);
    await worker.runOnce();
    row = (await sql('SELECT status, attempts FROM jobs WHERE id = $1', [id])).rows[0];
    expect(row).toMatchObject({ status: 'dead', attempts: 2 });
    expect(calls).toBe(2);
  });

  it('queues a deduplicated job once and takes the company from the context', async () => {
    const o = await ownerOf('dedupe@example.com', 'Dedupe Co');
    const prisma = app.get(PrismaService);
    const first = await prisma.forContext({ tenantId: o.companyId }, (tx) =>
      enqueue(tx, 'test.noop', {}, { dedupeKey: `dedupe-${o.companyId}` }),
    );
    const second = await prisma.forContext({ tenantId: o.companyId }, (tx) =>
      enqueue(tx, 'test.noop', {}, { dedupeKey: `dedupe-${o.companyId}` }),
    );
    expect(first).toEqual(expect.any(String));
    expect(second).toBeNull();
    const row = (await sql('SELECT tenant_id FROM jobs WHERE id = $1', [first])).rows[0];
    expect(row.tenant_id).toBe(o.companyId);
  });

  it('a job that is rolled back with its change is never queued', async () => {
    const prisma = app.get(PrismaService);
    await expect(
      prisma.forContext({}, async (tx) => {
        await enqueue(tx, 'test.noop', {}, { dedupeKey: 'rolled-back' });
        throw new Error('change failed');
      }),
    ).rejects.toThrow('change failed');
    expect(
      (await sql("SELECT count(*)::int AS n FROM jobs WHERE dedupe_key = 'rolled-back'")).rows[0].n,
    ).toBe(0);
  });
});
