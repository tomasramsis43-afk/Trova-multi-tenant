import 'reflect-metadata';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import {
  PASSWORD,
  app,
  db,
  get,
  ownerOf,
  send,
  sessOf,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Sess,
} from './harness.js';

useApp();

async function sql<T = unknown>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: db.migratorUrl });
  await client.connect();
  const res = await client.query(text, params);
  await client.end();
  return res.rows as T[];
}

/** Turns MFA on; backup codes are used afterwards so no test waits for a new time step. */
async function mfa(s: Sess): Promise<string[]> {
  const setup = await send(s, 'post', '/v1/me/mfa/setup').expect(200);
  const res = await send(s, 'post', '/v1/me/mfa/enable', {
    code: totpAt(setup.body.secret, currentStep()),
  }).expect(200);
  return res.body.backupCodes as string[];
}

async function signIn(email: string, password = PASSWORD) {
  const res = await request(app.getHttpServer())
    .post('/v1/auth/login')
    .send({ email, password })
    .expect(200);
  return { s: sessOf(res), status: res.body.status as string };
}

const choose = (s: Sess, ask: boolean, code: string, password = PASSWORD) =>
  send(s, 'post', '/v1/me/mfa/at-login', { password, code, ask });

const platformAdmin = (email: string) =>
  sql('INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1', [email]);

describe('two-step code at sign-in as a choice', () => {
  it('needs the password and a code, and is asked by default', async () => {
    const s = await signUpAndIn('a@skip.test');
    const codes = await mfa(s);
    expect((await signIn('a@skip.test')).status).toBe('mfa_required');
    await choose(s, false, codes[0]!, 'wrong password 1').expect(401);
    await choose(s, false, '000000').expect(401);
    expect((await get(s, '/v1/me').expect(200)).body.user.mfaAtLogin).toBe(true);
    await choose(s, false, codes[0]!).expect(200);
    expect((await get(s, '/v1/me').expect(200)).body.user.mfaAtLogin).toBe(false);
    const next = await signIn('a@skip.test');
    expect(next.status).toBe('signed_in');
    await get(next.s, '/v1/me').expect(200);
  });

  it('still asks before the owner panel, once per session', async () => {
    const s = await signUpAndIn('staff@skip.test');
    const codes = await mfa(s);
    await platformAdmin('staff@skip.test');
    await choose(s, false, codes[0]!).expect(200);
    const next = (await signIn('staff@skip.test')).s;
    const blocked = await get(next, '/v1/platform/users').expect(401);
    expect(blocked.body.code).toBe('MFA_REQUIRED');
    await send(next, 'post', '/v1/auth/mfa/verify', { code: '000000' }).expect(401);
    // Long after sign-in the code can still be given.
    await sql("UPDATE sessions SET created_at = now() - interval '2 hours'");
    await send(next, 'post', '/v1/auth/mfa/verify', { code: codes[1] }).expect(200);
    await get(next, '/v1/platform/users').expect(200);
  });

  it('keeps the panel hidden from others who skip the code', async () => {
    const s = await signUpAndIn('b@skip.test');
    const codes = await mfa(s);
    await choose(s, false, codes[0]!).expect(200);
    await get((await signIn('b@skip.test')).s, '/v1/platform/users').expect(404);
  });

  it('asks before a support visit inside a customer company', async () => {
    const customer = await ownerOf('owner@skip.test', 'Customer Co');
    const s = await signUpAndIn('support@skip.test');
    const codes = await mfa(s);
    await platformAdmin('support@skip.test');
    await send(customer.s, 'put', '/v1/support-access', { hours: 1 }).expect(200);
    await send(s, 'post', `/v1/platform/companies/${customer.companyId}/support-access`).expect(
      200,
    );
    await choose(s, false, codes[0]!).expect(200);

    const next = (await signIn('support@skip.test')).s;
    await send(next, 'post', '/v1/session/company', { companyId: customer.companyId }).expect(200);
    const blocked = await get(next, '/v1/me').expect(401);
    expect(blocked.body.code).toBe('MFA_REQUIRED');
    await send(next, 'post', '/v1/auth/mfa/verify', { code: codes[1] }).expect(200);
    await get(next, '/v1/me').expect(200);
  });

  it('comes back after a password reset, and turning it on signs out other devices', async () => {
    const s = await signUpAndIn('c@skip.test');
    const codes = await mfa(s);
    await choose(s, false, codes[0]!).expect(200);
    const other = (await signIn('c@skip.test')).s;
    await choose(s, true, codes[1]!).expect(200);
    await get(other, '/v1/me').expect(401);

    await choose(s, false, codes[2]!).expect(200);
    const server = app.getHttpServer();
    await request(server)
      .post('/v1/auth/forgot-password')
      .send({ email: 'c@skip.test' })
      .expect(202);
    await request(server)
      .post('/v1/auth/reset-password')
      .send({ token: tokenFromLastMail('c@skip.test'), password: 'another pass phrase' })
      .expect(200);
    expect((await signIn('c@skip.test', 'another pass phrase')).status).toBe('mfa_required');
  });

  it('ends a sign-in whose code was not given within ten minutes', async () => {
    const s = await signUpAndIn('late@skip.test');
    const codes = await mfa(s);
    const waiting = (await signIn('late@skip.test')).s;
    expect((await get(waiting, '/v1/me').expect(401)).body.code).toBe('MFA_REQUIRED');
    await sql("UPDATE sessions SET created_at = now() - interval '11 minutes' WHERE mfa_pending");
    expect((await get(waiting, '/v1/me').expect(401)).body.code).toBe('SESSION_EXPIRED');
    const late = await send(waiting, 'post', '/v1/auth/mfa/verify', { code: codes[0] });
    expect(late.body.code).toBe('SESSION_EXPIRED');
    // The backup code was not spent on it.
    const again = (await signIn('late@skip.test')).s;
    await send(again, 'post', '/v1/auth/mfa/verify', { code: codes[0] }).expect(200);
  });
});
