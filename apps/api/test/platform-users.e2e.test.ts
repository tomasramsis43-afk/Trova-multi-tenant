import 'reflect-metadata';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, db, enableMfa, get, ownerOf, send, signUpAndIn, useApp } from './harness.js';

useApp();

async function platformAdmin(email: string) {
  const s = await signUpAndIn(email);
  await enableMfa(s);
  const client = new pg.Client({ connectionString: db.migratorUrl });
  await client.connect();
  await client.query(
    'INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1',
    [email],
  );
  await client.end();
  return s;
}

async function sql(text: string, params: unknown[]) {
  const client = new pg.Client({ connectionString: db.migratorUrl });
  await client.connect();
  await client.query(text, params);
  await client.end();
}

describe('owner panel: all users', () => {
  it('lists every account with its companies and finds it by login, name or company', async () => {
    const a = await ownerOf('a@users.test', 'Alpha Trading');
    await ownerOf('b@users.test', 'Beta Works');
    await send(a.s, 'post', '/v1/staff-accounts', {
      code: 'alpha',
      username: 'sara',
      password: 'temporary pass 1',
      roleId: a.roles.auditor,
      scopeType: 'tenant',
    }).expect(201);
    const staff = await platformAdmin('staff@users.test');

    const all = await get(staff, '/v1/platform/users').expect(200);
    expect(all.body.map((u: { login: string }) => u.login).sort()).toEqual([
      'a@users.test',
      'b@users.test',
      'sara@alpha',
      'staff@users.test',
    ]);
    expect(JSON.stringify(all.body)).not.toMatch(/password|secret|argon|\$2[aby]\$/i);
    expect((await get(staff, '/v1/platform/overview').expect(200)).body.users).toBe(4);

    const sara = await get(staff, '/v1/platform/users?search=SARA@alpha').expect(200);
    expect(sara.body).toEqual([
      expect.objectContaining({
        login: 'sara@alpha',
        staff: true,
        status: 'active',
        companies: [
          expect.objectContaining({
            id: a.companyId,
            name: 'Alpha Trading',
            status: 'active',
            support: false,
          }),
        ],
      }),
    ]);
    expect(sara.body[0].companies[0].roles).toHaveLength(1);

    const beta = await get(staff, '/v1/platform/users?search=beta').expect(200);
    expect(beta.body.map((u: { login: string }) => u.login)).toEqual(['b@users.test']);
    const ofA = await get(staff, `/v1/platform/users?companyId=${a.companyId}`).expect(200);
    expect(ofA.body).toHaveLength(2);
    const page = await get(staff, '/v1/platform/users?limit=1&offset=1').expect(200);
    expect(page.body).toHaveLength(1);
    await get(staff, '/v1/platform/users?companyId=nope').expect(400);
  });

  it('is hidden from owners, staff without the second factor and visitors', async () => {
    const a = await ownerOf('owner@users.test', 'Gamma');
    await get(a.s, '/v1/platform/users').expect(404);
    const plain = await signUpAndIn('nomfa@users.test');
    await get(plain, '/v1/platform/users').expect(404);
    // Listed as staff, but without two-step sign-in.
    await sql('INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1', [
      'nomfa@users.test',
    ]);
    await get(plain, '/v1/platform/users').expect(404);
    await request(app.getHttpServer()).get('/v1/platform/users').expect(401);
  });

  it('shows a running support visit as such and forgets an ended one', async () => {
    const a = await ownerOf('v@users.test', 'Delta');
    const staff = await platformAdmin('visit@users.test');
    await sql(
      `INSERT INTO memberships (id, tenant_id, user_id, status, expires_at)
       SELECT gen_random_uuid(), $1, id, 'active', now() + interval '1 hour'
       FROM users WHERE email = $2`,
      [a.companyId, 'visit@users.test'],
    );
    const ofCompany = () => get(staff, `/v1/platform/users?companyId=${a.companyId}`).expect(200);
    const during = await ofCompany();
    expect(
      during.body.find((u: { login: string }) => u.login === 'visit@users.test').companies,
    ).toEqual([expect.objectContaining({ support: true })]);
    await sql(
      `UPDATE memberships SET expires_at = now() - interval '1 minute'
                WHERE tenant_id = $1 AND expires_at IS NOT NULL`,
      [a.companyId],
    );
    expect((await ofCompany()).body).toHaveLength(1);
  });
});
