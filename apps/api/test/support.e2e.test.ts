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

type Who = Awaited<ReturnType<typeof ownerOf>>;
const open = (s: Sess, subject = 'الفاتورة لا تترحل') =>
  send(s, 'post', '/v1/support/tickets', {
    category: 'problem',
    subject,
    body: 'تظهر رسالة خطأ عند الترحيل',
  });
const mailsTo = async (to: string) => {
  await app.get(JobWorker).runOnce();
  return mailer.sent.filter((m) => m.to === to && m.subject.startsWith('Trova: '));
};

describe('support tickets', () => {
  let staff: Sess;
  let a: Who;
  let b: Who;
  let emp: Sess;

  beforeAll(async () => {
    app.get(RateLimiter).clear();
    mailer.sent.length = 0;
    staff = await makePlatformAdmin('support-staff@example.com');
    a = await ownerOf('support-a@example.com', 'Support A');
    b = await ownerOf('support-b@example.com', 'Support B');
    emp = await join(a.s, 'support-emp@example.com', a.roles.auditor!);
  }, 120_000);

  it('a member opens a ticket, staff answer, and the member is told', async () => {
    const { body } = await open(emp).expect(201);
    expect(await mailsTo('support-staff@example.com')).toHaveLength(1);

    const queue = await get(staff, '/v1/platform/support/tickets?status=open').expect(200);
    expect(queue.body).toEqual([
      expect.objectContaining({
        id: body.id,
        companyId: a.companyId,
        companyName: 'Support A',
        authorEmail: 'support-emp@example.com',
        status: 'open',
      }),
    ]);

    mailer.sent.length = 0;
    await send(staff, 'post', `/v1/platform/support/tickets/${body.id}/messages`, {
      body: 'رحّل السنة المالية أولًا',
    }).expect(201);
    expect(await mailsTo('support-emp@example.com')).toHaveLength(1);

    const seen = await get(emp, `/v1/support/tickets/${body.id}`).expect(200);
    expect(seen.body.status).toBe('answered');
    expect(seen.body.messages.map((m: { fromSupport: boolean }) => m.fromSupport)).toEqual([
      false,
      true,
    ]);
    const notices = await get(emp, '/v1/notifications').expect(200);
    expect(notices.body.items[0]).toMatchObject({
      kind: 'support.reply',
      link: `/help/tickets/${body.id}`,
    });

    // A follow-up puts it back in the queue and emails staff once, however many replies.
    mailer.sent.length = 0;
    await send(emp, 'post', `/v1/support/tickets/${body.id}/messages`, { body: 'لم ينجح' }).expect(
      201,
    );
    await send(emp, 'post', `/v1/support/tickets/${body.id}/messages`, { body: 'أيضًا' }).expect(
      201,
    );
    expect(await mailsTo('support-staff@example.com')).toHaveLength(1);

    await send(emp, 'post', `/v1/support/tickets/${body.id}/close`).expect(204);
    await send(emp, 'post', `/v1/support/tickets/${body.id}/close`).expect(409);
    await send(staff, 'post', `/v1/platform/support/tickets/${body.id}/close`).expect(409);
  });

  it('members see their own tickets, the owner sees the company, other companies see nothing', async () => {
    const own = (await open(a.s, 'سؤال المالك').expect(201)).body.id;
    const theirs = (await open(emp, 'سؤال الموظف').expect(201)).body.id;

    const ids = async (s: Sess) =>
      (await get(s, '/v1/support/tickets').expect(200)).body.map((t: { id: string }) => t.id);
    expect(await ids(a.s)).toEqual(expect.arrayContaining([own, theirs]));
    expect(await ids(emp)).not.toContain(own);
    expect(await ids(b.s)).toEqual([]);

    await get(emp, `/v1/support/tickets/${own}`).expect(404);
    await send(emp, 'post', `/v1/support/tickets/${own}/messages`, { body: 'x' }).expect(404);
    await send(emp, 'post', `/v1/support/tickets/${own}/close`).expect(404);
    await get(b.s, `/v1/support/tickets/${theirs}`).expect(404);
    await send(b.s, 'post', `/v1/support/tickets/${theirs}/messages`, { body: 'x' }).expect(404);
  });

  it('only Trova staff reach the support desk', async () => {
    await get(a.s, '/v1/platform/support/tickets').expect(404);
    const id = (await open(a.s, 'تذكرة أخرى').expect(201)).body.id;
    await send(a.s, 'post', `/v1/platform/support/tickets/${id}/messages`, { body: 'x' }).expect(
      404,
    );
  });

  it('a removed member gets no more mail; the owner hears instead', async () => {
    const gone = await join(a.s, 'support-gone@example.com', a.roles.auditor!);
    const id = (await open(gone, 'سؤال قبل الإيقاف').expect(201)).body.id;
    const members = await get(a.s, '/v1/members').expect(200);
    const row = members.body.find((m: { email: string }) => m.email === 'support-gone@example.com');
    await send(a.s, 'post', `/v1/members/${row.id}/disable`).expect(200);
    await app.get(JobWorker).runOnce();
    mailer.sent.length = 0;
    await send(staff, 'post', `/v1/platform/support/tickets/${id}/messages`, { body: 'رد' }).expect(
      201,
    );
    await app.get(JobWorker).runOnce();
    const to = mailer.sent.map((m) => m.to);
    expect(to).not.toContain('support-gone@example.com');
    expect(to).toContain('support-a@example.com');
  });

  it('help stays available when the subscription is suspended', async () => {
    await send(staff, 'post', `/v1/platform/companies/${b.companyId}/subscription`, {
      action: 'suspend',
      reason: 'test',
    }).expect(200);
    await open(b.s, 'كيف أجدد الاشتراك').expect(201);
  });

  it('refuses bad input and too many new tickets', async () => {
    await send(a.s, 'post', '/v1/support/tickets', {
      category: 'other',
      subject: 'abc',
      body: 'x',
    }).expect(400);
    await send(a.s, 'post', '/v1/support/tickets', {
      category: 'question',
      subject: 'abc',
      body: ' ',
    }).expect(400);
    app.get(RateLimiter).clear();
    for (let i = 0; i < 10; i += 1) await open(a.s).expect(201);
    await open(a.s).expect(429);
  });

  it('the database stops a company writing as support or into another company', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      app.get(RateLimiter).clear();
      const t = {
        id: (await open(a.s, 'تذكرة للقاعدة').expect(201)).body.id as string,
        tenant_id: a.companyId,
        created_by: (await get(a.s, '/v1/me').expect(200)).body.user.id as string,
      };
      const asUser = async (tenant: string, fromSupport: boolean) => {
        await c.query('BEGIN');
        try {
          await c.query(
            "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
            [tenant, t.created_by],
          );
          await c.query(
            `INSERT INTO support_messages (id, tenant_id, ticket_id, author_id, from_support, body)
             VALUES (gen_random_uuid(), $1, $2, $3, $4, 'x')`,
            [t.tenant_id, t.id, t.created_by, fromSupport],
          );
        } finally {
          await c.query('ROLLBACK');
        }
      };
      await asUser(t.tenant_id, false);
      await expect(asUser(t.tenant_id, true)).rejects.toThrow(/row-level security/);
      await expect(asUser(b.companyId, false)).rejects.toThrow(/row-level security/);
      await expect(c.query('DELETE FROM support_messages')).rejects.toThrow(/permission denied/);
      await expect(c.query("UPDATE support_tickets SET subject = 'x'")).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await c.end();
    }
  });
});
