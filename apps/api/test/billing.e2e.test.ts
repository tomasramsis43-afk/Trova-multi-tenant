import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { effectiveStatus } from '../src/billing/subscription-status.js';
import { createApp } from '../src/bootstrap.js';
import { Prisma } from '@trova/db';
import { RemindersService } from '../src/notifications/reminders.service.js';
import { priceCents } from '../src/payments/pricing.js';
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

const PLAN = {
  key: 'starter',
  nameAr: 'المبتدئة',
  nameEn: 'Starter',
  countryCode: 'SA',
  currency: 'SAR',
  basePrice: '250.00',
  perUserPrice: '30',
  includedUsers: 2,
  maxUsers: 2,
  modules: ['accounting', 'sales'],
  billingInterval: 'month',
};

describe('trial', () => {
  it('a new company starts a 14-day trial with every module', async () => {
    const o = await ownerOf('trial@example.com', 'Trial Co');
    const sub = await get(o.s, '/v1/subscription').expect(200);
    expect(sub.body.status).toBe('trialing');
    expect(sub.body.modules).toHaveLength(18);
    expect(sub.body.deletionDueAt).toBeNull();
    const days = (new Date(sub.body.trialEndsAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(13.9);
    expect(days).toBeLessThanOrEqual(14);
  });

  it('during the trial the company picks its modules', async () => {
    const o = await ownerOf('mods@example.com', 'Mods Co');
    await send(o.s, 'put', '/v1/subscription/modules', { modules: ['nonsense'] }).expect(400);
    const res = await send(o.s, 'put', '/v1/subscription/modules', {
      modules: ['sales', 'accounting', 'sales'],
    }).expect(200);
    expect(res.body.modules).toEqual(['accounting', 'sales']);
    expect((await get(o.s, '/v1/subscription')).body.modules).toEqual(['accounting', 'sales']);
  });

  it('after the trial ends the company can read but not change data', async () => {
    const o = await ownerOf('expired@example.com', 'Expired Co');
    await sql(
      "UPDATE subscriptions SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1",
      [o.companyId],
    );
    const write = await send(o.s, 'post', '/v1/invitations', {
      email: 'late-hire@example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    });
    expect(write.status).toBe(403);
    expect(write.body).toMatchObject({ code: 'SUBSCRIPTION_INACTIVE', status: 'suspended' });
    await get(o.s, '/v1/members').expect(200);
    const sub = await get(o.s, '/v1/subscription').expect(200);
    expect(sub.body.status).toBe('suspended');
    const due = (new Date(sub.body.deletionDueAt).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(due)).toBe(89);
  });
});

describe('owner panel', () => {
  it('is invisible to everyone who is not Trova staff with MFA', async () => {
    const o = await ownerOf('curious@example.com', 'Curious Co');
    expect((await get(o.s, '/v1/platform/companies')).status).toBe(404);

    const s = await signUpAndIn('staff-nomfa@example.com');
    await sql(
      "INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = 'staff-nomfa@example.com'",
    );
    expect((await get(s, '/v1/platform/companies')).status).toBe(404);

    // Public price list needs no sign-in.
    await request(app.getHttpServer()).get('/v1/plans').expect(200);
  });

  it('lets staff read a company only while its owner allows it', async () => {
    const admin = await makePlatformAdmin('support-visit@example.com');
    const o = await ownerOf('opens@example.com', 'Open Co');
    const companyId = (await get(o.s, '/v1/me/access').expect(200)).body.access.companyId as string;
    const path = `/v1/platform/companies/${companyId}/support-access`;
    expect((await send(admin, 'post', path).expect(403)).body.code).toBe('SUPPORT_NOT_ALLOWED');
    await send(o.s, 'put', '/v1/support-access', { hours: 24 }).expect(200);
    await send(admin, 'post', path).expect(200);
    await send(admin, 'post', '/v1/session/company', { companyId }).expect(200);
    const access = (await get(admin, '/v1/me/access').expect(200)).body.access;
    expect(access).toMatchObject({ companyId, support: true, isOwner: false });
    await get(admin, '/v1/company').expect(200);
    expect((await send(admin, 'put', '/v1/support-access', { hours: 72 })).status).toBe(403);
    expect((await send(admin, 'delete', '/v1/support-access')).status).toBe(403);
    await send(o.s, 'delete', '/v1/support-access').expect(200);
    await get(admin, '/v1/company').expect(403);
    expect((await get(admin, '/v1/me').expect(200)).body.companies).toEqual([]);
    await send(admin, 'post', path).expect(403);
  });

  it('shows staff announcements to the companies of that country until ended', async () => {
    const admin = await makePlatformAdmin('announce@example.com');
    const o = await ownerOf('hears@example.com', 'Hearing Co');
    const post = (message: string, countryCode: string | null) =>
      send(admin, 'post', '/v1/platform/announcements', { message, countryCode, days: 7 });
    await send(o.s, 'post', '/v1/platform/announcements', {
      message: 'x',
      countryCode: null,
      days: 1,
    }).expect(404);
    const all = (await post('صيانة', null).expect(201)).body.id as string;
    await post('لمصر فقط', 'EG').expect(201);
    const mine = async () => (await get(o.s, '/v1/announcements').expect(200)).body;
    expect(await mine()).toEqual([{ id: all, message: 'صيانة' }]);
    await send(admin, 'post', `/v1/platform/announcements/${all}/end`).expect(200);
    expect(await mine()).toEqual([]);
    await send(admin, 'post', `/v1/platform/announcements/${all}/end`).expect(404);
  });

  it("a plan switches on only the apps of the company's line of business", async () => {
    const admin = await makePlatformAdmin('sector-staff@example.com');
    const plan = await send(admin, 'post', '/v1/platform/plans', {
      ...PLAN,
      key: 'growth',
      modules: ['accounting', 'sales', 'inventory', 'pos', 'restaurant', 'projects', 'shop'],
    }).expect(201);
    let last!: Sess;
    const activated = async (email: string, sector?: string) => {
      const o = await ownerOf(email, email);
      // Its own apps are off when it subscribes: the plan brings them.
      await send(o.s, 'put', '/v1/subscription/modules', { modules: ['accounting'] }).expect(200);
      if (sector) await send(o.s, 'patch', '/v1/company', { sector }).expect(200);
      await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
        action: 'activate',
        planId: plan.body.id,
        periodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        reason: 'bank transfer',
        paymentRef: 'TRX-9',
      }).expect(200);
      last = o.s;
      return (await get(o.s, '/v1/subscription')).body.modules;
    };
    const shared = ['accounting', 'inventory', 'sales'];
    expect(await activated('diner@example.com', 'restaurant')).toEqual(
      [...shared, 'pos', 'restaurant'].sort(),
    );
    expect(await activated('builder@example.com', 'contracting')).toEqual(
      [...shared, 'projects'].sort(),
    );
    // A new line of business brings its apps; the ones in use stay.
    await send(last, 'patch', '/v1/company', { sector: 'grocery' }).expect(200);
    expect((await get(last, '/v1/subscription')).body.modules).toEqual(
      [...shared, 'pos', 'projects', 'shop'].sort(),
    );
    expect(await activated('unknown@example.com')).toHaveLength(7);
    await send(admin, 'patch', `/v1/platform/plans/${plan.body.id}`, { isActive: false }).expect(
      200,
    );
  });

  it('activates a company by hand and the plan sets its modules and user limit', async () => {
    const admin = await makePlatformAdmin('staff@example.com');
    const o = await ownerOf('customer@example.com', 'Customer Co');

    const plan = await send(admin, 'post', '/v1/platform/plans', PLAN).expect(201);
    await send(admin, 'post', '/v1/platform/plans', PLAN).expect(409);
    const pub = await request(app.getHttpServer()).get('/v1/plans?country=SA').expect(200);
    expect(pub.body).toEqual([
      expect.objectContaining({ key: 'starter', basePrice: '250.00', perUserPrice: '30.00' }),
    ]);
    expect((await request(app.getHttpServer()).get('/v1/plans?country=EG')).body).toEqual([]);

    const list = await get(admin, '/v1/platform/companies?search=customer').expect(200);
    expect(list.body).toEqual([
      expect.objectContaining({ id: o.companyId, status: 'trialing', activeUsers: 1 }),
    ]);

    await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
      action: 'activate',
      planId: plan.body.id,
      periodEnd: new Date(Date.now() - 1000).toISOString(),
      reason: 'bank transfer',
      paymentRef: 'TRX-1',
    }).expect(400);
    const periodEnd = new Date(Date.now() + 30 * 86_400_000).toISOString();
    await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
      action: 'activate',
      planId: plan.body.id,
      periodEnd,
      reason: 'bank transfer received',
      paymentRef: 'TRX-1',
    }).expect(200);

    const sub = await get(o.s, '/v1/subscription').expect(200);
    expect(sub.body).toMatchObject({
      status: 'active',
      userLimit: 2,
      modules: ['accounting', 'sales'],
      plan: expect.objectContaining({ key: 'starter' }),
    });
    expect(sub.body.history[0]).toMatchObject({ action: 'activate', toStatus: 'active' });

    const detail = await get(admin, `/v1/platform/companies/${o.companyId}`).expect(200);
    expect(detail.body.ownerEmails).toEqual(['customer@example.com']);
    expect(detail.body.history[0]).toMatchObject({
      reason: 'bank transfer received',
      paymentRef: 'TRX-1',
    });

    // Limit 2: the owner plus one invitation.
    await send(o.s, 'post', '/v1/invitations', {
      email: 'first@example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const over = await send(o.s, 'post', '/v1/invitations', {
      email: 'second@example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    });
    expect(over.status).toBe(409);
    expect(over.body.code).toBe('USER_LIMIT_REACHED');

    // Suspend, then the company is read-only.
    await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
      action: 'suspend',
      reason: 'payment reversed',
    }).expect(200);
    expect(
      (
        await send(o.s, 'post', '/v1/roles', {
          key: 'x1',
          nameAr: 'x',
          nameEn: 'x',
          permissions: [],
        })
      ).body.code,
    ).toBe('SUBSCRIPTION_INACTIVE');
  });

  it('filters and counts companies by the same rules the company itself sees', async () => {
    const admin = await makePlatformAdmin('staff4@example.com');
    const owner = await signUpAndIn('many@example.com');
    const day = (n: number) => new Date(Date.now() + n * 86_400_000);
    // [name, stored status, trial end, period end, suspended, cancelled, status now, near deletion]
    const cases = [
      ['trial on', 'trialing', day(3), null, null, null, 'trialing', false],
      ['trial over', 'trialing', day(-3), null, null, null, 'suspended', false],
      ['trial long over', 'trialing', day(-61), null, null, null, 'suspended', true],
      ['paid', 'active', day(-90), day(5), null, null, 'active', false],
      ['in grace', 'active', null, day(-3), null, null, 'past_due', false],
      ['grace over', 'active', null, day(-8), null, null, 'suspended', false],
      ['unpaid 66 days', 'active', null, day(-66), null, null, 'suspended', false],
      ['unpaid 68 days', 'active', null, day(-68), null, null, 'suspended', true],
      ['stopped', 'suspended', day(9), null, day(-2), null, 'suspended', false],
      ['stopped long ago', 'suspended', null, day(9), day(-70), null, 'suspended', true],
      ['left', 'cancelled', null, day(9), day(-80), day(-1), 'cancelled', false],
      ['left long ago', 'cancelled', null, null, null, day(-95), 'cancelled', true],
    ] as const;
    for (const [name, status, trial, period, suspended, cancelled, now] of cases) {
      const c = await send(owner, 'post', '/v1/companies', {
        legalName: `Filter ${name}`,
        countryCode: 'SA',
      }).expect(201);
      await sql(
        `UPDATE subscriptions SET status = $2::"SubscriptionStatus", trial_ends_at = $3,
           current_period_end = $4, suspended_at = $5, cancelled_at = $6 WHERE tenant_id = $1`,
        [c.body.id, status, trial, period, suspended, cancelled],
      );
      expect(
        effectiveStatus({
          status,
          trialEndsAt: trial,
          currentPeriodEnd: period,
          suspendedAt: suspended,
          cancelledAt: cancelled,
        }),
      ).toBe(now);
    }
    const find = async (filter: string) =>
      (await get(admin, `/v1/platform/companies?search=Filter&filter=${filter}`).expect(200))
        .body as { legalName: string; status: string; deletionDueAt: string | null }[];
    const names = (rows: { legalName: string }[]) => rows.map((r) => r.legalName).sort();
    for (const st of ['trialing', 'active', 'past_due', 'suspended', 'cancelled']) {
      const rows = await find(st);
      expect(names(rows), st).toEqual(
        cases
          .filter((c) => c[6] === st)
          .map((c) => `Filter ${c[0]}`)
          .sort(),
      );
      expect(rows.every((r) => r.status === st)).toBe(true);
    }
    const soon = await find('deletion_soon');
    expect(names(soon)).toEqual(
      cases
        .filter((c) => c[7])
        .map((c) => `Filter ${c[0]}`)
        .sort(),
    );
    for (const r of soon)
      expect(new Date(r.deletionDueAt!).getTime()).toBeLessThanOrEqual(day(30).getTime());
    await get(admin, '/v1/platform/companies?filter=nope').expect(400);

    const o = (await get(admin, '/v1/platform/overview').expect(200)).body;
    expect(o.trialing + o.active + o.past_due + o.suspended + o.cancelled).toBe(o.total);
    expect(o.deletion_soon).toBe(4);
    expect(o.openTickets).toBe(0);
    await get(owner, '/v1/platform/overview').expect(404);
  });

  it('shows the background queue to staff, in numbers only', async () => {
    const admin = await makePlatformAdmin('health@example.com');
    const o = await ownerOf('nohealth@example.com', 'No Health Co');
    await sql(
      `INSERT INTO jobs (id, queue, payload, status, run_at, attempts, max_attempts, last_error, updated_at)
       VALUES (gen_random_uuid(), 'test.health', '{"secret":1}', 'dead', now(), 5, 5, 'private', now()),
              (gen_random_uuid(), 'test.health', '{}', 'queued', now() - interval '1 hour', 0, 5, NULL, now())`,
      [],
    );
    const rows = (await get(admin, '/v1/platform/health').expect(200)).body;
    const row = rows.find((r: { queue: string }) => r.queue === 'test.health');
    expect(row).toMatchObject({ dead: 1, waiting: 1, late: 1 });
    expect(row.oldestLate).not.toBeNull();
    expect(Object.keys(row).sort()).toEqual(['dead', 'late', 'oldestLate', 'queue', 'waiting']);
    await get(o.s, '/v1/platform/health').expect(404);
    // The function itself gives nothing without the panel's context.
    const direct = new pg.Client({ connectionString: db.appUrl });
    await direct.connect();
    try {
      expect((await direct.query('SELECT * FROM platform_job_health()')).rows).toEqual([]);
    } finally {
      await direct.end();
    }
  });

  it('logs every change with the staff member who made it, for staff only', async () => {
    const admin = await makePlatformAdmin('staff5@example.com');
    const o = await ownerOf('logged@example.com', 'Logged Co');
    const path = `/v1/platform/companies/${o.companyId}/subscription`;
    await send(admin, 'post', path, { action: 'extend_trial', days: 1, reason: 'first' });
    await send(admin, 'post', path, { action: 'cancel', reason: 'second' }).expect(200);
    const log = await get(admin, '/v1/platform/events?limit=2').expect(200);
    expect(log.body).toEqual([
      expect.objectContaining({
        action: 'cancel',
        reason: 'second',
        companyId: o.companyId,
        companyName: 'Logged Co',
        actorEmail: 'staff5@example.com',
      }),
      expect.objectContaining({ action: 'extend_trial', reason: 'first' }),
    ]);
    const next = await get(admin, '/v1/platform/events?limit=1&offset=1').expect(200);
    expect(next.body[0].id).toBe(log.body[1].id);
    const detail = await get(admin, `/v1/platform/companies/${o.companyId}`).expect(200);
    expect(detail.body.history[0].actorEmail).toBe('staff5@example.com');
    await get(o.s, '/v1/platform/events').expect(404);
  });

  it('keeps drafts private and refuses a user limit below the included users', async () => {
    const admin = await makePlatformAdmin('staff6@example.com');
    const bad = { ...PLAN, key: 'draft', countryCode: 'EG', includedUsers: 5, maxUsers: 4 };
    const res = await send(admin, 'post', '/v1/platform/plans', bad).expect(400);
    expect(res.body.code).toBe('PLAN_LIMITS_INVALID');
    const plan = await send(admin, 'post', '/v1/platform/plans', {
      ...bad,
      maxUsers: null,
      isActive: false,
    }).expect(201);
    const patch = (body: object) =>
      send(admin, 'patch', `/v1/platform/plans/${plan.body.id}`, body);
    await patch({ maxUsers: 4 }).expect(400);
    await patch({ maxUsers: 5 }).expect(200);
    await patch({ includedUsers: 6 }).expect(400);
    await patch({ includedUsers: 6, maxUsers: null }).expect(200);
    const pub = () => request(app.getHttpServer()).get('/v1/plans?country=EG');
    expect((await pub()).body).toEqual([]);
    await patch({ isActive: true }).expect(200);
    expect((await pub()).body).toEqual([expect.objectContaining({ key: 'draft' })]);
  });

  it('extends an expired trial', async () => {
    const admin = await makePlatformAdmin('staff2@example.com');
    const o = await ownerOf('slow@example.com', 'Slow Co');
    await sql(
      "UPDATE subscriptions SET trial_ends_at = now() - interval '2 days' WHERE tenant_id = $1",
      [o.companyId],
    );
    await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
      action: 'extend_trial',
      days: 7,
      reason: 'customer asked for more time',
    }).expect(200);
    const sub = await get(o.s, '/v1/subscription').expect(200);
    expect(sub.body.status).toBe('trialing');
  });

  it('staff see other companies only through the panel, not through the company routes', async () => {
    const admin = await makePlatformAdmin('staff3@example.com');
    await send(admin, 'post', '/v1/companies', {
      legalName: 'Staff Own Co',
      countryCode: 'SA',
    }).expect(201);
    await ownerOf('neighbour@example.com', 'Neighbour Co');
    const members = (await get(admin, '/v1/members').expect(200)).body as { email: string }[];
    expect(members.map((m) => m.email)).toEqual(['staff3@example.com']);
  });
});

describe('owner panel extras', () => {
  it('keeps price history, a special discount, templates, usage and retries a job', async () => {
    const admin = await makePlatformAdmin('extras@example.com');
    const o = await ownerOf('extra-co@example.com', 'Extra Co');
    const plan = (
      await send(admin, 'post', '/v1/platform/plans', { ...PLAN, key: 'history' }).expect(201)
    ).body.id as string;
    await send(admin, 'patch', `/v1/platform/plans/${plan}`, { nameAr: 'اسم' }).expect(200);
    await send(admin, 'patch', `/v1/platform/plans/${plan}`, { basePrice: '300' }).expect(200);
    const prices = (await get(admin, `/v1/platform/plans/${plan}/prices`).expect(200)).body;
    expect(prices.map((p: { basePrice: string }) => p.basePrice)).toEqual(['300.00', '250.00']);

    const company = `/v1/platform/companies/${o.companyId}`;
    await send(admin, 'post', `${company}/subscription`, {
      action: 'discount',
      percent: '10',
      reason: 'launch partner',
    }).expect(200);
    const detail = (await get(admin, company).expect(200)).body;
    expect(detail.subscription).toMatchObject({ discountPercent: '10', status: 'trialing' });
    expect(
      priceCents(
        {
          basePrice: new Prisma.Decimal(250),
          perUserPrice: new Prisma.Decimal(30),
          includedUsers: 2,
        },
        3,
        new Prisma.Decimal(10),
      ),
    ).toBe(25_200);

    expect((await get(admin, `${company}/usage`).expect(200)).body).toEqual({
      salesInvoices: 0,
      purchaseInvoices: 0,
      journalEntries: 0,
      storageBytes: 0,
    });
    await get(o.s, `${company}/usage`).expect(404);

    const templates = '/v1/platform/support/templates';
    const made = await send(admin, 'post', templates, { title: 'ترحيب', body: 'أهلًا' }).expect(201);
    expect((await get(admin, templates).expect(200)).body).toHaveLength(1);
    await get(o.s, templates).expect(404);
    await send(admin, 'delete', `${templates}/${made.body.id}`).expect(204);

    await sql(
      `INSERT INTO jobs (id, tenant_id, queue, payload, status, run_at, attempts, max_attempts, last_error, updated_at)
       VALUES (gen_random_uuid(), $1, 'test.retry', '{}', 'dead', now(), 5, 5, 'private', now())`,
      [o.companyId],
    );
    const dead = (await get(admin, '/v1/platform/jobs/dead').expect(200)).body.find(
      (j: { queue: string }) => j.queue === 'test.retry',
    );
    expect(dead).toMatchObject({ companyName: 'Extra Co', attempts: 5 });
    expect(Object.keys(dead)).not.toContain('payload');
    await send(o.s, 'post', `/v1/platform/jobs/${dead.id}/retry`).expect(404);
    await send(admin, 'post', `/v1/platform/jobs/${dead.id}/retry`).expect(204);
    await send(admin, 'post', `/v1/platform/jobs/${dead.id}/retry`).expect(404);
    const after = await sql('SELECT status, attempts FROM jobs WHERE id = $1', [dead.id]);
    expect(after.rows[0]).toEqual({ status: 'queued', attempts: 0 });
  });

  it('warns a stopped company before its data falls due, once per step', async () => {
    const admin = await makePlatformAdmin('warn@example.com');
    const o = await ownerOf('warned@example.com', 'Warned Co');
    await send(admin, 'post', `/v1/platform/companies/${o.companyId}/subscription`, {
      action: 'cancel',
      reason: 'left us',
    }).expect(200);
    const reminders = app.get(RemindersService);
    const warned = async () =>
      ((await get(o.s, '/v1/notifications').expect(200)).body.items as { kind: string }[]).filter(
        (n) => n.kind === 'subscription.deletion_warning',
      ).length;
    const at = (days: number) => new Date(Date.now() + days * 86_400_000);
    for (const [day, total] of [
      [10, 0],
      [61, 1],
      [62, 1],
      [77, 2],
      [84, 3],
      [89.5, 4],
      [95, 4],
    ] as const) {
      await reminders.remind(o.companyId, at(day));
      expect([day, await warned()]).toEqual([day, total]);
    }
  });
});
