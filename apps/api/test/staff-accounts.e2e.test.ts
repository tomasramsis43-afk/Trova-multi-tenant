import 'reflect-metadata';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, db, get, mailer, ownerOf, PASSWORD, send, sessOf, useApp } from './harness.js';

useApp();

const TEMP = 'temporary pass 1';
const OWN = 'my own password 2';

const login = (company: string, username: string, password: string) =>
  request(app.getHttpServer()).post('/v1/auth/login').send({ company, username, password });

async function employee(code: string, username: string) {
  const res = await login(code, username, TEMP).expect(200);
  const s = sessOf(res);
  await send(s, 'post', '/v1/me/password', { currentPassword: TEMP, newPassword: OWN }).expect(200);
  return s;
}

describe('employee accounts without an email', () => {
  it('signs in with company code and username, forced to change the password first', async () => {
    const { s: owner, roles, companyId } = await ownerOf('boss@staff.test', 'Alpha');
    // The first account needs a company code.
    const body = { username: 'Sara', password: TEMP, roleId: roles.auditor, scopeType: 'tenant' };
    await send(owner, 'post', '/v1/staff-accounts', body).expect(400);
    const made = await send(owner, 'post', '/v1/staff-accounts', { ...body, code: 'alpha' }).expect(
      201,
    );
    expect(made.body).toMatchObject({ code: 'alpha', username: 'sara' });
    expect(mailer.sent.filter((m) => m.to.endsWith('.invalid'))).toEqual([]);

    const s = sessOf(await login('ALPHA', 'sara', TEMP).expect(200));
    const me = await get(s, '/v1/me').expect(200);
    expect(me.body.activeCompanyId).toBe(companyId);
    expect(me.body.user).toMatchObject({
      email: 'sara@alpha',
      staff: true,
      mustChangePassword: true,
    });
    const blocked = await get(s, '/v1/me/access').expect(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await send(s, 'post', '/v1/me/password', { currentPassword: TEMP, newPassword: TEMP }).expect(
      400,
    );
    await send(s, 'post', '/v1/me/password', { currentPassword: TEMP, newPassword: OWN }).expect(
      200,
    );
    await get(s, '/v1/me/access').expect(200);
    // Never an owner of another company.
    const own = await send(s, 'post', '/v1/companies', { legalName: 'Mine', countryCode: 'SA' });
    expect(own.body.code).toBe('STAFF_ACCOUNT');
    const members = await get(owner, '/v1/members').expect(200);
    expect(members.body.find((m: { email: string }) => m.email === 'sara@alpha').staff).toBe(true);
  });

  it('keeps usernames per company and codes unique', async () => {
    const a = await ownerOf('a@staff.test', 'Aaa');
    const b = await ownerOf('b@staff.test', 'Bbb');
    const add = (o: typeof a, code: string) =>
      send(o.s, 'post', '/v1/staff-accounts', {
        code,
        username: 'ali',
        password: TEMP,
        roleId: o.roles.auditor,
        scopeType: 'tenant',
      });
    await add(a, 'first').expect(201);
    expect((await add(a, 'first').expect(409)).body.code).toBe('USERNAME_TAKEN');
    expect((await add(b, 'first').expect(409)).body.code).toBe('LOGIN_CODE_TAKEN');
    await add(b, 'second').expect(201);
    expect((await get(b.s, '/v1/staff-accounts/code').expect(200)).body).toEqual({
      code: 'second',
    });
    // The owner role stays with email accounts, and reserved addresses cannot be typed.
    const owner = await send(a.s, 'post', '/v1/staff-accounts', {
      username: 'root',
      password: TEMP,
      roleId: a.roles.owner,
      scopeType: 'tenant',
    });
    expect(owner.body.code).toBe('OWNER_NEEDS_EMAIL');
    await request(app.getHttpServer())
      .post('/v1/auth/register')
      .send({ email: 'zed@first.staff.invalid', password: PASSWORD })
      .expect(400);
    await request(app.getHttpServer())
      .post('/v1/auth/forgot-password')
      .send({ email: 'ali@first.staff.invalid' })
      .expect(400);
  });

  it('lets a manager switch an account off, on, and reset its password', async () => {
    const o = await ownerOf('c@staff.test', 'Ccc');
    const made = await send(o.s, 'post', '/v1/staff-accounts', {
      code: 'gamma',
      username: 'omar',
      password: TEMP,
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const s = await employee('gamma', 'omar');
    const id = made.body.id as string;

    await send(o.s, 'post', `/v1/members/${id}/disable`).expect(200);
    await get(s, '/v1/me').expect(401);
    await login('gamma', 'omar', OWN).expect(401);

    await send(o.s, 'post', `/v1/members/${id}/enable`).expect(200);
    await get(s, '/v1/me').expect(401);
    const again = sessOf(await login('gamma', 'omar', OWN).expect(200));

    await send(o.s, 'post', `/v1/members/${id}/reset-password`, { password: TEMP }).expect(200);
    await get(again, '/v1/me').expect(401);
    await login('gamma', 'omar', OWN).expect(401);
    const fresh = sessOf(await login('gamma', 'omar', TEMP).expect(200));
    expect((await get(fresh, '/v1/me').expect(200)).body.user.mustChangePassword).toBe(true);
  });

  it('leaves employee accounts to the owner, and keeps them in one company', async () => {
    const o = await ownerOf('d@staff.test', 'Ddd');
    const limited = await send(o.s, 'post', '/v1/roles', {
      key: 'hr_clerk',
      nameAr: 'موظف',
      nameEn: 'Clerk',
      permissions: ['members.view', 'members.invite', 'members.manage'],
    }).expect(201);
    await send(o.s, 'post', '/v1/staff-accounts', {
      code: 'delta',
      username: 'clerk',
      password: TEMP,
      roleId: limited.body.id,
      scopeType: 'tenant',
    }).expect(201);
    const other = await send(o.s, 'post', '/v1/staff-accounts', {
      username: 'other',
      password: TEMP,
      roleId: o.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const clerk = await employee('delta', 'clerk');
    for (const [path, body] of [
      [`/v1/members/${other.body.id}/reset-password`, { password: TEMP }],
      [`/v1/members/${other.body.id}/enable`, {}],
      [
        '/v1/staff-accounts',
        { username: 'sneaky', password: TEMP, roleId: o.roles.auditor, scopeType: 'tenant' },
      ],
    ] as const) {
      const res = await send(clerk, 'post', path, body);
      expect(res.body.code).toBe('ONLY_OWNER_MANAGES_STAFF');
    }
    // An email account is its owner's, not the company's.
    const members = await get(o.s, '/v1/members').expect(200);
    const boss = members.body.find((m: { email: string }) => m.email === 'd@staff.test');
    const foreign = await send(o.s, 'post', `/v1/members/${boss.id}/reset-password`, {
      password: TEMP,
    });
    expect(foreign.body.code).toBe('NOT_A_STAFF_ACCOUNT');
    // A second company cannot take the account in, and the code stays.
    const b = await ownerOf('e@staff.test', 'Eee');
    const su = new pg.Client({ connectionString: db.migratorUrl });
    await su.connect();
    try {
      await su.query(`SELECT set_config('app.tenant_id', $1, false)`, [o.companyId]);
      await expect(
        su.query(
          `INSERT INTO memberships (id, tenant_id, user_id, status)
           SELECT gen_random_uuid(), $1, id, 'active' FROM users WHERE email = $2`,
          [b.companyId, 'clerk@delta.staff.invalid'],
        ),
      ).rejects.toThrow('STAFF_ACCOUNT');
      await expect(
        su.query(`UPDATE tenants SET login_code = 'other-code' WHERE id = $1`, [o.companyId]),
      ).rejects.toThrow('LOGIN_CODE_FIXED');
    } finally {
      await su.end();
    }
    // Losing the phone: the owner clears the second factor with the password.
    await send(o.s, 'post', `/v1/members/${other.body.id}/reset-password`, {
      password: TEMP,
      resetMfa: true,
    }).expect(200);
  });
});
