import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

// Release-blocking sweep over every route the server has, so a new one cannot ship
// without sign-in, CSRF and permission checks. A route that is meant to be open goes
// in one of the lists below, with a reason.

/**
 * Anyone on the internet: signing in, health checks, published sites and shops, and the
 * unsubscribe link in a campaign (a signed token).
 */
const PUBLIC = [
  'GET /health/live',
  'GET /health/ready',
  'GET /v1/plans',
  // Paymob's servers have no session; the HMAC signature is checked instead.
  'POST /v1/payments/paymob/webhook',
  'POST /v1/auth/forgot-password',
  // Sign in with Google: before there is a session. The way back is bound to a cookie.
  'GET /v1/auth/google/callback',
  'GET /v1/auth/google/start',
  'GET /v1/auth/providers',
  'POST /v1/auth/login',
  'POST /v1/auth/register',
  'POST /v1/auth/resend-verification',
  'POST /v1/auth/reset-password',
  'POST /v1/auth/verify-email',
  // The waiting-room screen: the secret of its link, in a header, is the credential.
  'GET /v1/public/queue-display',
  // A tenant's own page: the secret of their link, in a header, is the credential; rate limited.
  'GET /v1/public/table-menu',
  'GET /v1/public/table-menu/requests/:id',
  'POST /v1/public/table-menu/requests',
  'GET /v1/public/tenant-portal',
  'POST /v1/public/tenant-portal/requests',
  'GET /v1/public/guardian-portal',
  'POST /v1/public/guardian-portal/messages',
  'GET /v1/public/sites/:slug',
  // Only while the clinic takes requests; rate limited, with a honeypot.
  'GET /v1/public/sites/:slug/appointments',
  'GET /v1/public/sites/:slug/booking',
  'POST /v1/public/sites/:slug/booking-requests',
  'POST /v1/public/sites/:slug/appointment-requests',
  'GET /v1/public/sites/:slug/checkout',
  'GET /v1/public/sites/:slug/images/:id',
  'GET /v1/public/sites/:slug/orders/:key',
  'GET /v1/public/sites/:slug/pages/:page',
  'GET /v1/public/sites/:slug/products',
  'GET /v1/public/sites/:slug/products/:id',
  'POST /v1/public/sites/:slug/cart',
  'POST /v1/public/sites/:slug/messages',
  'POST /v1/public/sites/:slug/orders',
  'GET /v1/public/unsubscribe/:token',
  'POST /v1/public/unsubscribe/:token',
];

/**
 * Signed in, but no single permission: the user's own account, or the service
 * decides per record (an approver's inbox, a technician's own orders).
 */
const ANY_MEMBER = [
  // The user's own account, sessions, notifications, companies and invitations.
  'DELETE /v1/me/sessions/:id',
  'POST /v1/me/password',
  // Attachments of a maintenance order: the order's reporter or assignee, checked per record.
  'DELETE /v1/attachments/maintenance-orders/:parentId/:id',
  'GET /v1/attachments/maintenance-orders/:parentId',
  'GET /v1/attachments/maintenance-orders/:parentId/:id',
  'POST /v1/attachments/maintenance-orders/:parentId',
  // Incident reports: the writer, the reviewer or quality, decided per record.
  'GET /v1/clinic/incidents',
  'GET /v1/clinic/incidents/:id',
  // A corrective action belongs to the person it was given to.
  'GET /v1/clinic/quality-actions/mine',
  'POST /v1/clinic/quality-actions/:id/done',
  // Checks in the handler for any of the sales, purchase or journal permissions.
  'GET /v1/accounting/fx-rates/latest',
  // Lists or runs a report only with that report's own permissions, checked in the handler.
  'GET /v1/reports',
  'GET /v1/reports/:id',
  // Messages from Trova staff, for everyone in the company.
  'GET /v1/announcements',
  'GET /v1/me',
  'GET /v1/me/access',
  'GET /v1/me/sessions',
  'GET /v1/notifications',
  'POST /v1/auth/logout',
  'POST /v1/auth/mfa/verify',
  'POST /v1/companies',
  'POST /v1/invitations/accept',
  'POST /v1/me/mfa/at-login',
  'POST /v1/me/mfa/disable',
  'POST /v1/me/mfa/enable',
  'POST /v1/me/mfa/setup',
  'POST /v1/me/sessions/revoke-others',
  'PUT /v1/me/locale',
  'POST /v1/notifications/:id/read',
  'POST /v1/notifications/read-all',
  'POST /v1/session/company',
  // An approver or a delegate acts by name, not by permission.
  'DELETE /v1/approval-delegations/:id',
  'GET /v1/approval-delegations',
  'GET /v1/approval-delegations/candidates',
  'GET /v1/approvals/inbox',
  'GET /v1/approvals/requests/:id',
  'POST /v1/approval-delegations',
  'POST /v1/approvals/requests/:id/approve',
  'POST /v1/approvals/requests/:id/cancel',
  'POST /v1/approvals/requests/:id/reject',
  // A technician sees and works on the orders they reported or were given.
  'GET /v1/maintenance/orders',
  'GET /v1/maintenance/orders/:id',
  'PATCH /v1/maintenance/orders/:id',
  // Needs one of three rights, checked in the handler once the body is read.
  'POST /v1/maintenance/equipment/:id/readings',
  'POST /v1/maintenance/orders',
  // Visits: own orders only without the view right, and only the assignee signs.
  'GET /v1/maintenance/calendar',
  'POST /v1/maintenance/orders/:id/signature',
  'POST /v1/maintenance/orders/:id/finish',
  'POST /v1/maintenance/orders/:id/start',
  // Every member can write to support and read their own tickets.
  'GET /v1/support/tickets',
  'GET /v1/support/tickets/:id',
  'POST /v1/support/tickets',
  'POST /v1/support/tickets/:id/close',
  'POST /v1/support/tickets/:id/messages',
  // Checks its permission in the handler, after the body is validated.
  'PUT /v1/restaurant/sold-out',
];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Route {
  method: Method;
  path: string;
  name: string;
}
type Sess = { cookie: string; csrf: string };

const PASSWORD = 'correct horse battery';
let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;
let routes: Route[];
let owner: Sess;
let nobody: Sess;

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

function call(r: Route, s?: Sess, csrf = true) {
  const path = r.path.replace(/:[A-Za-z]+/g, () => randomUUID());
  const req = request(app.getHttpServer())[r.method](path);
  if (s) req.set('Cookie', s.cookie);
  if (s && csrf) req.set('x-csrf-token', s.csrf);
  return r.method === 'get' ? req : req.send({});
}

const post = (s: Sess, path: string, body?: object) =>
  request(app.getHttpServer())
    .post(path)
    .set('Cookie', s.cookie)
    .set('x-csrf-token', s.csrf)
    .send(body);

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

const isPublic = (r: Route) => PUBLIC.includes(r.name);

/** `METHOD path → status` for every route whose answer is not the expected one. */
async function failures(
  list: Route[],
  run: (r: Route) => Promise<request.Response>,
  ok: (res: request.Response, r: Route) => boolean,
): Promise<string[]> {
  const bad: string[] = [];
  for (const r of list) {
    app.get(RateLimiter).clear();
    try {
      const res = await run(r);
      if (!ok(res, r)) bad.push(`${r.name} → ${res.status} ${res.body?.code ?? ''}`.trim());
    } catch (err) {
      bad.push(`${r.name} → ${(err as Error).message}`);
    }
  }
  return bad;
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
  // One listening server for the whole sweep, not one per request.
  await app.listen(0);
  mailer = app.get(MemoryMailer);

  const stack = (app.getHttpAdapter().getInstance() as { router: { stack: unknown[] } }).router
    .stack as { route?: { path: string; methods: Record<string, boolean> } }[];
  routes = stack
    .flatMap(({ route }) =>
      route
        ? Object.keys(route.methods)
            .filter((m) => ['get', 'post', 'put', 'patch', 'delete'].includes(m))
            .map((method) => ({
              method: method as Method,
              path: route.path,
              name: `${method.toUpperCase()} ${route.path}`,
            }))
        : [],
    )
    // The health routes are mounted for every verb; only GET does anything.
    .filter((r) => !r.path.startsWith('/health') || r.method === 'get');

  owner = await signUpAndIn('owner@sweep.test');
  const company = await post(owner, '/v1/companies', {
    legalName: 'Sweep Co',
    countryCode: 'SA',
  }).expect(201);
  const setup = await post(owner, '/v1/me/mfa/setup').expect(200);
  await post(owner, '/v1/me/mfa/enable', {
    code: totpAt(setup.body.secret, currentStep()),
  }).expect(200);

  const role = await post(owner, '/v1/roles', {
    key: 'nothing',
    nameAr: 'بلا صلاحيات',
    nameEn: 'Nothing',
    permissions: [],
  }).expect(201);
  await post(owner, '/v1/invitations', {
    email: 'nobody@sweep.test',
    roleId: role.body.id,
    scopeType: 'tenant',
  }).expect(201);
  const invite = tokenFromLastMail('nobody@sweep.test');
  nobody = await signUpAndIn('nobody@sweep.test');
  await post(nobody, '/v1/invitations/accept', { token: invite }).expect(200);
  await post(nobody, '/v1/session/company', { companyId: company.body.id }).expect(200);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

beforeEach(() => app.get(RateLimiter).clear());

describe('every route', () => {
  it('is found', () => {
    expect(routes.length).toBeGreaterThan(300);
    // A stale entry would quietly exempt a route added later under the same name.
    for (const name of [...PUBLIC, ...ANY_MEMBER]) {
      expect(routes.map((r) => r.name)).toContain(name);
    }
  });

  it('refuses a visitor unless it is meant to be public', async () => {
    expect(
      await failures(
        routes.filter((r) => !isPublic(r)),
        (r) => call(r),
        (res) => res.status === 401,
      ),
    ).toEqual([]);
  }, 120_000);

  it('refuses a write that carries the cookie but no CSRF header', async () => {
    expect(
      await failures(
        routes.filter((r) => r.method !== 'get' && !isPublic(r)),
        (r) => call(r, owner, false),
        (res) => res.status === 403 && res.body.code === 'CSRF_CHECK_FAILED',
      ),
    ).toEqual([]);
  }, 120_000);

  it('refuses a member whose role grants nothing', async () => {
    expect(
      await failures(
        routes.filter((r) => !isPublic(r) && !ANY_MEMBER.includes(r.name)),
        (r) => call(r, nobody),
        // The owner panel answers 404 so that it does not reveal itself.
        (res, r) =>
          r.path.startsWith('/v1/platform')
            ? // The guard's 404 carries no code; a missing record's 404 does.
              res.status === 404 && res.body.code === undefined
            : res.status === 403 && res.body.code === 'PERMISSION_DENIED',
      ),
    ).toEqual([]);
  }, 120_000);
});
