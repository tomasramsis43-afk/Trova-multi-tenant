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
import { ApprovalsService } from '../src/approvals/approvals.service.js';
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

async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

interface Team {
  o: Awaited<ReturnType<typeof ownerOf>>;
  requester: Sess;
  m1: Sess;
  m2: Sess;
  cfo: Sess;
  ids: Record<string, string>;
  policyId: string;
}

let n = 0;
async function team(): Promise<Team> {
  n += 1;
  const o = await ownerOf(`ap-owner${n}@example.com`, `Approvals ${n}`);
  const role = async (key: string) =>
    (
      await send(o.s, 'post', '/v1/roles', {
        key,
        nameAr: key,
        nameEn: key,
        permissions: [],
      }).expect(201)
    ).body.id as string;
  const clerk = await role('clerk');
  const manager = await role('manager');
  const cfoRole = await role('cfo');
  const requester = await join(o.s, `ap-req${n}@example.com`, clerk);
  const m1 = await join(o.s, `ap-m1-${n}@example.com`, manager);
  const m2 = await join(o.s, `ap-m2-${n}@example.com`, manager);
  const cfo = await join(o.s, `ap-cfo${n}@example.com`, cfoRole);
  const members = (await get(o.s, '/v1/members').expect(200)).body as {
    userId: string;
    email: string;
  }[];
  const ids = Object.fromEntries(
    members.map((m) => [m.email.split('@')[0]!.replace(/\d+$/, ''), m.userId]),
  );
  const policy = await send(o.s, 'post', '/v1/approval-policies', {
    docType: 'payments.payment',
    name: 'Big invoices',
    conditions: [{ field: 'amount', op: 'gte', value: '10000' }],
    levels: [
      { approverType: 'role', approverId: manager },
      { approverType: 'role', approverId: cfoRole },
    ],
  }).expect(201);
  return { o, requester, m1, m2, cfo, ids, policyId: policy.body.id };
}

async function submit(t: Team, docId: string, amount: string) {
  const prisma = app.get(PrismaService);
  const svc = app.get(ApprovalsService);
  return prisma.forContext({ tenantId: t.o.companyId, userId: t.ids['ap-req']! }, (tx) =>
    svc.submit(tx, {
      tenantId: t.o.companyId,
      docType: 'payments.payment',
      docId,
      facts: { amount, currency: 'SAR' },
      requestedBy: t.ids['ap-req']!,
    }),
  );
}

const approve = (s: Sess, id: string) =>
  send(s, 'post', `/v1/approvals/requests/${id}/approve`, {});

describe('approval policies', () => {
  it('checks the approvers and who may manage policies', async () => {
    const t = await team();
    const bad = await send(t.o.s, 'post', '/v1/approval-policies', {
      docType: 'payments.payment',
      name: 'x',
      levels: [{ approverType: 'role', approverId: '00000000-0000-7000-8000-000000000000' }],
    });
    expect(bad.body.code).toBe('APPROVER_NOT_FOUND');
    await send(t.o.s, 'post', '/v1/approval-policies', {
      docType: 'not.a.doc',
      name: 'x',
      levels: [{ approverType: 'user', approverId: t.ids['ap-cfo'] }],
    }).expect(400);
    expect(
      (
        await send(t.m1, 'post', '/v1/approval-policies', {
          docType: 'payments.payment',
          name: 'x',
          levels: [{ approverType: 'user', approverId: t.ids['ap-cfo'] }],
        })
      ).status,
    ).toBe(403);
  });
});

describe('approval requests', () => {
  it('small amounts pass at once; big ones go level by level', async () => {
    const t = await team();
    expect(await submit(t, 'INV-1', '5000')).toEqual({ status: 'approved', requestId: null });
    const { status, requestId } = await submit(t, 'INV-2', '15000.00');
    expect(status).toBe('pending');
    await expect(submit(t, 'INV-2', '15000.00')).rejects.toMatchObject({ status: 409 });

    expect(
      (await get(t.m1, '/v1/approvals/inbox').expect(200)).body.map((r: { id: string }) => r.id),
    ).toEqual([requestId]);
    expect((await get(t.cfo, '/v1/approvals/inbox').expect(200)).body).toEqual([]);
    expect((await approve(t.requester, requestId!)).body.code).toBe('NOT_AN_APPROVER');
    expect((await approve(t.cfo, requestId!)).body.code).toBe('NOT_AN_APPROVER');

    expect((await approve(t.m1, requestId!).expect(200)).body).toEqual({
      status: 'pending',
      currentLevel: 2,
    });
    // M1 already acted; M2 is not an approver at level 2.
    expect((await approve(t.m1, requestId!)).status).toBe(403);
    expect((await approve(t.m2, requestId!)).status).toBe(403);
    expect((await approve(t.cfo, requestId!).expect(200)).body.status).toBe('approved');
    expect((await approve(t.cfo, requestId!)).body.code).toBe('REQUEST_CLOSED');

    const mine = (await get(t.requester, '/v1/notifications').expect(200)).body.items;
    expect(mine[0]).toMatchObject({ kind: 'approval.approved', link: `/approvals/${requestId}` });
    const detail = (await get(t.requester, `/v1/approvals/requests/${requestId}`).expect(200)).body;
    expect(detail.actions.map((a: { decision: string }) => a.decision)).toEqual([
      'approve',
      'approve',
    ]);
  });

  it('a rejection needs a reason and closes the request', async () => {
    const t = await team();
    const { requestId } = await submit(t, 'INV-R', '20000');
    await send(t.m1, 'post', `/v1/approvals/requests/${requestId}/reject`, {}).expect(400);
    const r = await send(t.m1, 'post', `/v1/approvals/requests/${requestId}/reject`, {
      comment: 'Price is wrong',
    }).expect(200);
    expect(r.body.status).toBe('rejected');
    expect((await approve(t.m2, requestId!)).body.code).toBe('REQUEST_CLOSED');
    // A new request for the same document can start once the old one is closed.
    expect((await submit(t, 'INV-R', '20000')).status).toBe('pending');
  });

  it('a delegate approves for someone away, but never twice and never their own request', async () => {
    const t = await team();
    const start = new Date(Date.now() - 60_000).toISOString();
    const end = new Date(Date.now() + 86_400_000).toISOString();
    await send(t.cfo, 'post', '/v1/approval-delegations', {
      toUserId: t.ids['ap-m2-'],
      startsAt: start,
      endsAt: end,
    }).expect(201);

    const { requestId } = await submit(t, 'INV-D', '30000');
    await approve(t.m1, requestId!).expect(200);
    const done = await approve(t.m2, requestId!).expect(200);
    expect(done.body.status).toBe('approved');
    const detail = (await get(t.cfo, `/v1/approvals/requests/${requestId}`).expect(200)).body;
    expect(detail.actions[1]).toMatchObject({
      actorId: t.ids['ap-m2-'],
      onBehalfOf: t.ids['ap-cfo'],
    });

    // M2 approved level 1 in person, so cannot also approve level 2 for the CFO.
    const second = await submit(t, 'INV-D2', '30000');
    await approve(t.m2, second.requestId!).expect(200);
    expect((await approve(t.m2, second.requestId!)).body.code).toBe('NOT_AN_APPROVER');

    // The CFO delegating to the requester does not let them approve their own request.
    await send(t.cfo, 'post', '/v1/approval-delegations', {
      toUserId: t.ids['ap-req'],
      startsAt: start,
      endsAt: end,
    }).expect(201);
    expect((await approve(t.requester, second.requestId!)).body.code).toBe('NOT_AN_APPROVER');

    // At most 90 days.
    await send(t.cfo, 'post', '/v1/approval-delegations', {
      toUserId: t.ids['ap-m1-'],
      startsAt: start,
      endsAt: new Date(Date.now() + 100 * 86_400_000).toISOString(),
    }).expect(400);
  });

  it('names the active colleagues anyone may delegate to, and only the giver can cancel', async () => {
    const t = await team();
    const people = async (s: Sess) =>
      (await get(s, '/v1/approval-delegations/candidates').expect(200)).body as {
        userId: string;
        email: string;
      }[];
    // The CFO's role has no permissions at all, and may still delegate.
    const list = await people(t.cfo);
    expect(list).toHaveLength(4);
    expect(list).toContainEqual({ userId: t.ids['ap-m1-'], email: `ap-m1-${n}@example.com` });
    expect(list.map((p) => p.userId)).not.toContain(t.ids['ap-cfo']);

    const members = (await get(t.o.s, '/v1/members').expect(200)).body as {
      id: string;
      userId: string;
    }[];
    const m1 = members.find((m) => m.userId === t.ids['ap-m1-'])!;
    await send(t.o.s, 'post', `/v1/members/${m1.id}/disable`).expect(200);
    expect((await people(t.cfo)).map((p) => p.userId)).not.toContain(t.ids['ap-m1-']);
    const other = await ownerOf(`ap-other${n}@example.com`, 'Other Co');
    expect(await people(other.s)).toEqual([]);

    const made = await send(t.cfo, 'post', '/v1/approval-delegations', {
      toUserId: t.ids['ap-m2-'],
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    }).expect(201);
    const mine = async (s: Sess) =>
      ((await get(s, '/v1/approval-delegations').expect(200)).body as { id: string }[]).map(
        (d) => d.id,
      );
    expect(await mine(t.m2)).toEqual([made.body.id]);
    await send(t.m2, 'delete', `/v1/approval-delegations/${made.body.id}`).expect(404);
    await send(t.cfo, 'delete', `/v1/approval-delegations/${made.body.id}`).expect(204);
    expect(await mine(t.cfo)).toEqual([]);
  });

  it('only people involved can see a request; only the requester can withdraw it', async () => {
    const t = await team();
    const other = await ownerOf('ap-outsider@example.com', 'Outsider Co');
    const { requestId } = await submit(t, 'INV-V', '12000');
    await get(t.cfo, `/v1/approvals/requests/${requestId}`).expect(404); // not their level yet
    await get(t.m1, `/v1/approvals/requests/${requestId}`).expect(200);
    await get(t.o.s, `/v1/approvals/requests/${requestId}`).expect(200); // owner sees all
    await get(other.s, `/v1/approvals/requests/${requestId}`).expect(404);
    await approve(other.s, requestId!).expect(404);

    await send(t.m1, 'post', `/v1/approvals/requests/${requestId}/cancel`).expect(403);
    await send(t.requester, 'post', `/v1/approvals/requests/${requestId}/cancel`).expect(204);
    expect((await approve(t.m1, requestId!)).body.code).toBe('REQUEST_CLOSED');
  });

  it('editing a policy does not change requests already open', async () => {
    const t = await team();
    const { requestId } = await submit(t, 'INV-E', '50000');
    const p = (await get(t.o.s, '/v1/approval-policies').expect(200)).body[0];
    await send(t.o.s, 'patch', `/v1/approval-policies/${t.policyId}`, {
      version: p.version,
      levels: [{ approverType: 'user', approverId: t.ids['ap-cfo'] }],
    }).expect(200);
    await send(t.o.s, 'patch', `/v1/approval-policies/${t.policyId}`, {
      version: p.version,
      name: 'stale',
    }).expect(409);
    // Still two levels for the open request: the CFO cannot act first.
    expect((await approve(t.cfo, requestId!)).body.code).toBe('NOT_AN_APPROVER');
    await approve(t.m1, requestId!).expect(200);
    await approve(t.cfo, requestId!).expect(200);
  });
});
