import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { PERMISSION_KEYS } from '../src/authz/permissions.js';
import { PRESET_ROLES } from '../src/authz/preset-roles.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { ADMIN_URL, createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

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

async function owner(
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

/** Owner invites `email` with `roleId`; the invitee signs up and accepts. */
async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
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

/** A superuser statement in the test database, past row level security. */
async function admin(sql: string, values: unknown[]): Promise<void> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  try {
    await c.query(sql, values);
  } finally {
    await c.end();
  }
}

const age = (companyId: string, days: number) =>
  admin(`UPDATE tenants SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [
    companyId,
    days,
  ]);

async function newCompany(email: string): Promise<{ s: Sess; companyId: string }> {
  const s = await signUpAndIn(email);
  const res = await send(s, 'post', '/v1/companies', {
    legalName: email,
    countryCode: 'SA',
  }).expect(201);
  return { s, companyId: res.body.id };
}

const accessOf = async (s: Sess) => (await get(s, '/v1/me/access').expect(200)).body.access;

describe('owner and system roles', () => {
  it('a new owner works without MFA for three days, but lets nobody in', async () => {
    const { s, companyId } = await newCompany('nomfa@example.com');
    const roles = await get(s, '/v1/roles').expect(200);
    const list = roles.body as { key: string; isSystem: boolean }[];
    expect(
      list
        .filter((r) => r.isSystem)
        .map((r) => r.key)
        .sort(),
    ).toEqual(['auditor', 'owner']);
    expect(list.filter((r) => !r.isSystem).map((r) => r.key)).toEqual(
      PRESET_ROLES.map((r) => r.key),
    );
    const access = await accessOf(s);
    expect(access.mfaSetupRequired).toBe(false);
    const days = (Date.parse(access.mfaDueAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThanOrEqual(3);

    const auditor = (roles.body as { key: string; id: string }[]).find((r) => r.key === 'auditor')!;
    for (const res of [
      await send(s, 'post', '/v1/invitations', {
        email: 'early@example.com',
        roleId: auditor.id,
        scopeType: 'tenant',
      }),
      await send(s, 'put', '/v1/support-access', { hours: 1 }),
      await get(s, '/v1/company/export'),
      await get(s, '/v1/company/export/company'),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MFA_SETUP_REQUIRED');
    }

    await age(companyId, 3);
    const blocked = await get(s, '/v1/roles');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('MFA_SETUP_REQUIRED');
    expect(await accessOf(s)).toMatchObject({ mfaSetupRequired: true, mfaDueAt: null });

    await enableMfa(s);
    await get(s, '/v1/roles').expect(200);
    await get(s, '/v1/company/export').expect(200);
    expect(await accessOf(s)).toMatchObject({ mfaSetupRequired: false, mfaDueAt: null });
  });

  it('the grace ends as soon as somebody else is invited or in the company', async () => {
    const o = await owner('grace-two@example.com', 'Grace Two');
    await send(o.s, 'post', '/v1/invitations', {
      email: 'grace-second@example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const token = tokenFromLastMail('grace-second@example.com');
    await admin(`UPDATE users SET mfa_enabled_at = NULL WHERE email = $1`, [
      'grace-two@example.com',
    ]);
    expect((await get(o.s, '/v1/roles')).body.code).toBe('MFA_SETUP_REQUIRED');

    const second = await signUpAndIn('grace-second@example.com');
    await send(second, 'post', '/v1/invitations/accept', { token }).expect(200);
    // The member needs no MFA; the owner now does, on day one.
    await get(second, '/v1/roles').expect(200);
    expect((await get(o.s, '/v1/roles')).body.code).toBe('MFA_SETUP_REQUIRED');
    expect(await accessOf(o.s)).toMatchObject({ mfaSetupRequired: true, mfaDueAt: null });
  });

  it('a route needing a company answers NO_ACTIVE_COMPANY without one', async () => {
    const s = await signUpAndIn('nocompany@example.com');
    const res = await get(s, '/v1/members');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_ACTIVE_COMPANY');
  });

  it('system roles cannot be edited or deleted', async () => {
    const o = await owner('sys-owner@example.com', 'Sys Co');
    expect(
      (await send(o.s, 'patch', `/v1/roles/${o.roles.auditor}`, { nameEn: 'X' })).body.code,
    ).toBe('SYSTEM_ROLE_LOCKED');
    expect((await send(o.s, 'delete', `/v1/roles/${o.roles.owner}`)).status).toBe(403);
  });
});

describe('invitations', () => {
  it('only the invited email can accept, and a link works once', async () => {
    const o = await owner('inv-owner@example.com', 'Invite Co');
    await send(o.s, 'post', '/v1/invitations', {
      email: 'Emp@Example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const token = tokenFromLastMail('emp@example.com');

    const stranger = await signUpAndIn('stranger@example.com');
    const wrong = await send(stranger, 'post', '/v1/invitations/accept', { token });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('INVITATION_INVALID');

    const emp = await signUpAndIn('emp@example.com');
    const ok = await send(emp, 'post', '/v1/invitations/accept', { token }).expect(200);
    expect(ok.body.companyId).toBe(o.companyId);
    await send(emp, 'post', '/v1/invitations/accept', { token }).expect(400);

    const members = await get(emp, '/v1/members').expect(200);
    expect((members.body as { email: string }[]).map((m) => m.email).sort()).toEqual([
      'emp@example.com',
      'inv-owner@example.com',
    ]);
  });

  it('a revoked invitation cannot be used', async () => {
    const o = await owner('rev-owner@example.com', 'Revoke Co');
    const inv = await send(o.s, 'post', '/v1/invitations', {
      email: 'late@example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const token = tokenFromLastMail('late@example.com');
    await send(o.s, 'delete', `/v1/invitations/${inv.body.id}`).expect(204);
    const late = await signUpAndIn('late@example.com');
    await send(late, 'post', '/v1/invitations/accept', { token }).expect(400);
  });
});

describe('permissions', () => {
  it('a view-only member cannot invite, manage members or create roles', async () => {
    const o = await owner('perm-owner@example.com', 'Perm Co');
    const viewer = await join(o.s, 'viewer@example.com', o.roles.auditor!);
    const inv = await send(viewer, 'post', '/v1/invitations', {
      email: 'x@example.com',
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    });
    expect(inv.status).toBe(403);
    expect(inv.body).toMatchObject({ code: 'PERMISSION_DENIED', permission: 'members.invite' });
    expect(
      (
        await send(viewer, 'post', '/v1/roles', {
          key: 'x',
          nameAr: 'x',
          nameEn: 'x',
          permissions: [],
        })
      ).status,
    ).toBe(403);
  });

  it('nobody hands out a permission they lack, and only an owner makes an owner', async () => {
    const o = await owner('hr-owner@example.com', 'HR Co');
    const unknown = await send(o.s, 'post', '/v1/roles', {
      key: 'bad',
      nameAr: 'خطأ',
      nameEn: 'Bad',
      permissions: ['everything.all'],
    });
    expect(unknown.status).toBe(400);

    const hrRole = await send(o.s, 'post', '/v1/roles', {
      key: 'hr',
      nameAr: 'موارد بشرية',
      nameEn: 'HR',
      permissions: ['members.view', 'members.invite', 'members.manage', 'roles.view'],
    }).expect(201);
    const hr = await join(o.s, 'hr@example.com', hrRole.body.id);
    const emp = await join(o.s, 'hr-emp@example.com', hrRole.body.id);
    const members = (await get(hr, '/v1/members').expect(200)).body as {
      id: string;
      email: string;
    }[];
    const empId = members.find((m) => m.email === 'hr-emp@example.com')!.id;

    const toOwner = await send(hr, 'put', `/v1/members/${empId}/roles`, {
      roles: [{ roleId: o.roles.owner, scopeType: 'tenant' }],
    });
    expect(toOwner.body.code).toBe('ONLY_OWNER_CAN_GRANT_OWNER');

    const toAuditor = await send(hr, 'put', `/v1/members/${empId}/roles`, {
      roles: [{ roleId: o.roles.auditor, scopeType: 'tenant' }],
    });
    expect(toAuditor.status).toBe(403);
    expect(toAuditor.body.code).toBe('CANNOT_GRANT_PERMISSION');

    const inviteOwner = await send(hr, 'post', '/v1/invitations', {
      email: 'boss@example.com',
      roleId: o.roles.owner,
      scopeType: 'tenant',
    });
    expect(inviteOwner.body.code).toBe('ONLY_OWNER_CAN_GRANT_OWNER');

    // A branch that is not this company's is refused.
    const badBranch = await send(o.s, 'put', `/v1/members/${empId}/roles`, {
      roles: [
        {
          roleId: o.roles.auditor,
          scopeType: 'branch',
          scopeId: '00000000-0000-7000-8000-000000000000',
        },
      ],
    });
    expect(badBranch.body.code).toBe('BRANCH_NOT_FOUND');
    void emp;

    // HR cannot strip or disable the owner.
    const ownerId = members.find((m) => m.email === 'hr-owner@example.com')!.id;
    const strip = await send(hr, 'put', `/v1/members/${ownerId}/roles`, {
      roles: [{ roleId: hrRole.body.id, scopeType: 'tenant' }],
    });
    expect(strip.body.code).toBe('ONLY_OWNER_CAN_CHANGE_OWNER');
    const off = await send(hr, 'post', `/v1/members/${ownerId}/disable`);
    expect(off.body.code).toBe('ONLY_OWNER_CAN_CHANGE_OWNER');
  });

  it('the company always keeps an owner', async () => {
    const o = await owner('last-owner@example.com', 'Last Co');
    const me = (await get(o.s, '/v1/members').expect(200)).body as { id: string }[];
    const myId = me[0]!.id;
    const demote = await send(o.s, 'put', `/v1/members/${myId}/roles`, {
      roles: [{ roleId: o.roles.auditor, scopeType: 'tenant' }],
    });
    expect(demote.status).toBe(409);
    expect(demote.body.code).toBe('LAST_OWNER');
    expect((await send(o.s, 'post', `/v1/members/${myId}/disable`)).body.code).toBe(
      'CANNOT_DISABLE_SELF',
    );
  });

  it('two owners cannot disable each other at the same moment', async () => {
    const o = await owner('duel-a@example.com', 'Duel Co');
    const b = await join(o.s, 'duel-b@example.com', o.roles.owner!);
    await enableMfa(b);
    const list = (await get(o.s, '/v1/members').expect(200)).body as {
      id: string;
      email: string;
    }[];
    const idOf = (email: string) => list.find((m) => m.email === email)!.id;
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      // The first owner's request, half way: b is disabled but not committed yet.
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [o.companyId]);
      await c.query("UPDATE memberships SET status = 'disabled' WHERE id = $1", [
        idOf('duel-b@example.com'),
      ]);
      const second = send(b, 'post', `/v1/members/${idOf('duel-a@example.com')}/disable`).then(
        (r) => r,
      );
      await new Promise((r) => setTimeout(r, 700));
      await c.query('COMMIT');
      expect((await second).body).toMatchObject({ code: 'LAST_OWNER' });
    } finally {
      await c.end();
    }
  });

  it('inviting a disabled owner back gives only the invited role', async () => {
    const o = await owner('back-a@example.com', 'Back Co');
    const email = 'back-b@example.com';
    await join(o.s, email, o.roles.owner!);
    const find = async () =>
      ((await get(o.s, '/v1/members').expect(200)).body as { id: string; email: string }[]).find(
        (m) => m.email === email,
      )!;
    await send(o.s, 'post', `/v1/members/${(await find()).id}/disable`).expect(200);
    await send(o.s, 'post', '/v1/invitations', {
      email,
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const token = tokenFromLastMail(email);
    const back = sessOf(
      await request(app.getHttpServer())
        .post('/v1/auth/login')
        .send({ email, password: PASSWORD })
        .expect(200),
    );
    await send(back, 'post', '/v1/invitations/accept', { token }).expect(200);
    expect(await find()).toMatchObject({ status: 'active', roles: [{ roleKey: 'auditor' }] });
  });

  it('a disabled member loses access at once', async () => {
    const o = await owner('dis-owner@example.com', 'Disable Co');
    const emp = await join(o.s, 'dis-emp@example.com', o.roles.auditor!);
    await get(emp, '/v1/members').expect(200);
    const list = (await get(o.s, '/v1/members').expect(200)).body as {
      id: string;
      email: string;
    }[];
    const empId = list.find((m) => m.email === 'dis-emp@example.com')!.id;
    await send(o.s, 'post', `/v1/members/${empId}/disable`).expect(200);
    const after = await get(emp, '/v1/members');
    expect(after.status).toBe(403);
    expect(after.body.code).toBe('NOT_A_MEMBER');
  });
});

describe('isolation between companies', () => {
  it("lists and counts only this company's members for someone who owns several", async () => {
    const o = await owner('two-cos@example.com', 'First Co');
    await send(o.s, 'post', '/v1/companies', {
      legalName: 'Second Co',
      countryCode: 'SA',
    }).expect(201);

    const members = (await get(o.s, '/v1/members').expect(200)).body as { email: string }[];
    expect(members.map((m) => m.email)).toEqual(['two-cos@example.com']);
    const sub = await get(o.s, '/v1/subscription').expect(200);
    expect(sub.body.activeUsers).toBe(1);
    // Both companies are still offered in the switcher.
    expect((await get(o.s, '/v1/me').expect(200)).body.companies).toHaveLength(2);
  });

  it("one company cannot see or change another company's members, roles or invitations", async () => {
    const a = await owner('iso-a@example.com', 'Iso A');
    const b = await owner('iso-b@example.com', 'Iso B');
    const aMember = ((await get(a.s, '/v1/members').expect(200)).body as { id: string }[])[0]!.id;
    const aInv = await send(a.s, 'post', '/v1/invitations', {
      email: 'iso-x@example.com',
      roleId: a.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);

    const bMembers = (await get(b.s, '/v1/members').expect(200)).body as { email: string }[];
    expect(bMembers.map((m) => m.email)).toEqual(['iso-b@example.com']);
    expect((await get(b.s, '/v1/invitations').expect(200)).body).toEqual([]);

    await send(b.s, 'put', `/v1/members/${aMember}/roles`, {
      roles: [{ roleId: b.roles.auditor, scopeType: 'tenant' }],
    }).expect(404);
    await send(b.s, 'delete', `/v1/invitations/${aInv.body.id}`).expect(404);
    await send(b.s, 'patch', `/v1/roles/${a.roles.auditor}`, { nameEn: 'hijack' }).expect(404);
    // B cannot invite into its own company with A's role.
    await send(b.s, 'post', '/v1/invitations', {
      email: 'iso-y@example.com',
      roleId: a.roles.auditor,
      scopeType: 'tenant',
    }).expect(400);
  });
});

describe('ready roles', () => {
  it('name real permissions and leave salaries to HR', () => {
    for (const r of PRESET_ROLES) {
      expect(r.permissions.filter((p) => !PERMISSION_KEYS.has(p))).toEqual([]);
      expect(r.permissions.some((p) => p.startsWith('payroll.'))).toBe(r.key === 'std_hr');
    }
  });

  it("lists only the roles of the company's apps, and keeps one that someone holds", async () => {
    const s = await signUpAndIn('shop-only@example.com');
    await send(s, 'post', '/v1/companies', {
      legalName: 'Till Only',
      countryCode: 'EG',
      modules: ['pos'],
    }).expect(201);
    await enableMfa(s);
    const listed = async () =>
      (await get(s, '/v1/roles').expect(200)).body as { id: string; key: string }[];
    const roles = await listed();
    expect(roles.map((r) => r.key).sort()).toEqual(['auditor', 'owner', 'std_cashier']);

    const cashier = await join(
      s,
      'till@example.com',
      roles.find((r) => r.key === 'std_cashier')!.id,
    );
    const access = (await get(cashier, '/v1/me/access').expect(200)).body.access;
    expect(access.permissions).toEqual(['pos.sales.create']);
    await get(cashier, '/v1/payroll/runs').expect(403);
    await get(cashier, '/v1/members').expect(403);

    // The app is switched off later: the held role stays listed.
    const c = new pg.Client({ connectionString: db.migratorUrl });
    await c.connect();
    await c.query('ALTER TABLE tenant_modules NO FORCE ROW LEVEL SECURITY');
    await c.query(`DELETE FROM tenant_modules WHERE module_key = 'pos' AND tenant_id = $1`, [
      access.companyId,
    ]);
    await c.query('ALTER TABLE tenant_modules FORCE ROW LEVEL SECURITY');
    await c.end();
    expect((await listed()).map((r) => r.key).sort()).toEqual(['auditor', 'owner', 'std_cashier']);
  });

  it('are given to older companies by the migration, once and as the code lists them', async () => {
    const o = await owner('older@example.com', 'Older Co');
    const sql = [
      '20270102000000_preset_roles',
      '20270103000000_accountant_projects',
      '20270105000000_maintenance_reception',
      '20270110010000_clinic_roles',
      '20270115010000_distribution_roles',
      '20270116010000_distribution_load_role',
      '20270118010000_distribution_settle_role',
      '20270111010000_clinic_collect_role',
      '20270113010000_clinic_lab_role',
      '20270114010000_clinic_inpatient_roles',
      '20270115010000_clinic_nurse_role',
      '20270121010000_pharmacy_role',
      '20270123010000_pharmacy_insurance_role',
      '20270125010000_real_estate_role',
      '20270126010000_real_estate_payouts_role',
      '20270127010000_real_estate_sales_role',
      '20270128010000_hotel_role',
      '20270129010000_school_role',
      '20270130010000_fleet_role',
      '20270131010000_fleet_rentals_role',
      '20270201000000_role_names',
      '20270202010000_clinic_lab_verify_role',
      '20270203010000_clinic_emergency_role',
      '20270211000000_reports_permissions',
      '20270211010000_clinic_prescriptions_role',
      '20270212000000_reports_permissions_2',
      '20270215010000_clinic_payouts_role',
      '20270305010000_clinic_equipment_quality_roles',
      '20270501010000_clinic_blood_cssd_roles',
      '20270801010000_pharmacy_register_role',
      '20270802010000_pharmacy_patients_role',
      '20270901010000_restaurant_waste_role',
      '20271001010000_mfg_quality_roles',
      '20271005010000_mfg_shop_floor_roles',
      '20271101010000_school_classes_permission',
    ]
      .map((m) =>
        readFileSync(
          new URL(`../../../packages/db/prisma/migrations/${m}/migration.sql`, import.meta.url),
          'utf8',
        ),
      )
      .join('\n');
    const c = new pg.Client({ connectionString: db.migratorUrl });
    await c.connect();
    const snapshot = async () =>
      (await get(o.s, '/v1/roles').expect(200)).body.map(
        (r: { key: string; nameAr: string; nameEn: string; permissions: string[] }) => ({
          key: r.key,
          nameAr: r.nameAr,
          nameEn: r.nameEn,
          permissions: [...r.permissions].sort(),
        }),
      );
    const fresh = await snapshot();
    // Back to a company from before, which had made its own cashier role.
    for (const table of ['roles', 'role_permissions']) {
      await c.query(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY`);
    }
    await c.query(`DELETE FROM roles WHERE key LIKE 'std\\_%' AND tenant_id = $1`, [o.companyId]);
    for (const table of ['roles', 'role_permissions']) {
      await c.query(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }
    await send(o.s, 'post', '/v1/roles', {
      key: 'std_cashier',
      nameAr: 'كاشيري',
      nameEn: 'My cashier',
      permissions: [],
    }).expect(201);

    await c.query(sql);
    await c.query(sql);
    await c.end();

    const after = await snapshot();
    const byKey = (rows: { key: string }[]) => [...rows].sort((a, b) => a.key.localeCompare(b.key));
    const mine = { key: 'std_cashier', nameAr: 'كاشيري', nameEn: 'My cashier', permissions: [] };
    expect(byKey(after)).toEqual(
      byKey(fresh.map((r: { key: string }) => (r.key === mine.key ? mine : r))),
    );
  });
});
