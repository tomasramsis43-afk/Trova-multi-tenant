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

describe('company settings', () => {
  it('the owner edits names and numbers; country and currency stay fixed', async () => {
    const o = await ownerOf('settings@example.com', 'Settings Co');
    const before = await get(o.s, '/v1/company').expect(200);
    expect(before.body).toMatchObject({
      countryCode: 'SA',
      baseCurrency: 'SAR',
      timezone: 'Asia/Riyadh',
    });

    await send(o.s, 'patch', '/v1/company', { baseCurrency: 'USD' }).expect(400);
    await send(o.s, 'patch', '/v1/company', {}).expect(400);
    const after = await send(o.s, 'patch', '/v1/company', {
      tradeName: 'Settings',
      vatNumber: '300000000000003',
    }).expect(200);
    expect(after.body).toMatchObject({
      tradeName: 'Settings',
      vatNumber: '300000000000003',
      baseCurrency: 'SAR',
    });
  });

  it('keeps a small logo, refuses anything that is not a picture, and logs no bytes', async () => {
    const o = await ownerOf('logo@example.com', 'Logo Co');
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    const after = await send(o.s, 'patch', '/v1/company', { logo }).expect(200);
    expect(after.body.logo).toBe(logo);
    for (const bad of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=']) {
      await send(o.s, 'patch', '/v1/company', { logo: bad }).expect(400);
    }
    const log = await get(o.s, '/v1/audit-log?action=company.update').expect(200);
    expect(JSON.stringify(log.body)).not.toContain('iVBOR');
    await send(o.s, 'patch', '/v1/company', { logo: null }).expect(200);
  });

  it('a view-only member can read but not change the settings', async () => {
    const o = await ownerOf('settings2@example.com', 'Settings Two');
    const viewer = await join(o.s, 'settings-viewer@example.com', o.roles.auditor!);
    await get(viewer, '/v1/company').expect(200);
    expect((await send(viewer, 'patch', '/v1/company', { tradeName: 'x' })).status).toBe(403);
  });
});

describe('branches', () => {
  it('creates branches with unique codes and refuses stale edits', async () => {
    const o = await ownerOf('branches@example.com', 'Branch Co');
    const list = await get(o.s, '/v1/branches').expect(200);
    expect(list.body).toEqual([
      expect.objectContaining({ code: 'HQ', isActive: true, version: 1 }),
    ]);

    const jed = await send(o.s, 'post', '/v1/branches', {
      code: 'jed',
      nameAr: 'جدة',
      nameEn: 'Jeddah',
    }).expect(201);
    expect(jed.body.code).toBe('JED');
    await send(o.s, 'post', '/v1/branches', { code: 'JED', nameAr: 'x', nameEn: 'x' }).expect(409);

    const v2 = await send(o.s, 'patch', `/v1/branches/${jed.body.id}`, {
      version: 1,
      nameEn: 'Jeddah branch',
    }).expect(200);
    expect(v2.body.version).toBe(2);
    const stale = await send(o.s, 'patch', `/v1/branches/${jed.body.id}`, {
      version: 1,
      nameEn: 'old',
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT', current: 2 });
  });

  it('keeps at least one active branch', async () => {
    const o = await ownerOf('lastbranch@example.com', 'Last Branch Co');
    const [hq] = (await get(o.s, '/v1/branches').expect(200)).body as { id: string }[];
    const res = await send(o.s, 'patch', `/v1/branches/${hq!.id}`, { version: 1, isActive: false });
    expect(res.body.code).toBe('LAST_ACTIVE_BRANCH');
  });

  it("cannot touch another company's branch", async () => {
    const a = await ownerOf('branch-a@example.com', 'Branch A');
    const b = await ownerOf('branch-b@example.com', 'Branch B');
    const [hqA] = (await get(a.s, '/v1/branches').expect(200)).body as { id: string }[];
    await send(b.s, 'patch', `/v1/branches/${hqA!.id}`, { version: 1, nameEn: 'mine' }).expect(404);
  });
});

describe('audit log', () => {
  it('records changes with who did them, newest first, page by page', async () => {
    const o = await ownerOf('audit@example.com', 'Audit Co');
    for (const code of ['A1', 'A2', 'A3']) {
      await send(o.s, 'post', '/v1/branches', { code, nameAr: code, nameEn: code }).expect(201);
    }
    const p1 = await get(o.s, '/v1/audit-log?entity=branch&limit=2').expect(200);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.items[0]).toMatchObject({
      action: 'branch.create',
      actorEmail: 'audit@example.com',
      after: expect.objectContaining({ code: 'A3' }),
    });
    expect(p1.body.nextCursor).toEqual(expect.any(String));
    const p2 = await get(
      o.s,
      `/v1/audit-log?entity=branch&limit=2&cursor=${p1.body.nextCursor}`,
    ).expect(200);
    expect(p2.body.items.map((i: { after: { code: string } }) => i.after.code)).toEqual(['A1']);
    expect(p2.body.nextCursor).toBeNull();
    await get(o.s, '/v1/audit-log?cursor=nonsense').expect(400);
  });

  it("one company never sees another company's audit log", async () => {
    const a = await ownerOf('audit-a@example.com', 'Audit A');
    const b = await ownerOf('audit-b@example.com', 'Audit B');
    await send(a.s, 'post', '/v1/branches', { code: 'SECRET', nameAr: 'س', nameEn: 'S' }).expect(
      201,
    );
    const seen = (await get(b.s, '/v1/audit-log?limit=100').expect(200)).body.items as {
      entityId: string;
    }[];
    expect(seen.every((i) => i.entityId !== a.companyId)).toBe(true);
    expect(JSON.stringify(seen)).not.toContain('SECRET');
  });
});

describe('my access in the active company', () => {
  it('is empty before a company, then tells the owner when MFA is due', async () => {
    const s = await signUpAndIn('access-owner@example.com');
    expect((await get(s, '/v1/me/access').expect(200)).body).toEqual({ access: null });

    await send(s, 'post', '/v1/companies', { legalName: 'Access Co', countryCode: 'EG' }).expect(
      201,
    );
    const before = (await get(s, '/v1/me/access').expect(200)).body.access;
    expect(before).toMatchObject({
      isOwner: true,
      mfaSetupRequired: false,
      mfaDueAt: expect.any(String),
      company: { legalName: 'Access Co', countryCode: 'EG', baseCurrency: 'EGP' },
      subscription: { status: 'trialing', writable: true },
    });
    expect(before.modules).toContain('accounting');
    expect(before.permissions).toContain('accounting.journal.post');

    await enableMfa(s);
    const after = (await get(s, '/v1/me/access').expect(200)).body.access;
    expect(after.mfaSetupRequired).toBe(false);
  });

  it('lists only what a member was given', async () => {
    const o = await ownerOf('access-o2@example.com', 'Access Two');
    const viewer = await join(o.s, 'access-viewer@example.com', o.roles.auditor!);
    const a = (await get(viewer, '/v1/me/access').expect(200)).body.access;
    expect(a.isOwner).toBe(false);
    expect(a.mfaSetupRequired).toBe(false);
    expect(a.permissions.every((p: string) => /\.view(_all)?$/.test(p))).toBe(true);
    expect(a.permissions).not.toContain('accounting.journal.post');
  });
});
