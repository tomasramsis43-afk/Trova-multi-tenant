import 'reflect-metadata';
import { createHash, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { safeNextPath } from '../src/auth/google.controller.js';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { loadEnv } from '../src/config/env.js';
import {
  PASSWORD,
  app,
  db,
  get,
  send,
  sessOf,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Sess,
} from './harness.js';

const CLIENT_ID = 'client-id.apps.googleusercontent.com';
const WEB = 'http://web.test';
useApp({
  WEB_ORIGIN: `${WEB}/`,
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: 'client-secret',
});

// Only Google's token endpoint is stubbed, so the claim checks run for real.
let answer: Record<string, unknown> = {};
let tokenStatus = 200;
let exchanged: URLSearchParams[] = [];
let idTokens: string[] = [];
const realFetch = globalThis.fetch;
const logged: string[] = [];

beforeAll(() => {
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== 'https://oauth2.googleapis.com/token') return realFetch(url, init);
    exchanged.push(new URLSearchParams(String(init?.body)));
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const idToken = `${part({ alg: 'RS256' })}.${part(answer)}.signature`;
    idTokens.push(idToken);
    return new Response(JSON.stringify({ id_token: idToken, access_token: 'secret-access' }), {
      status: tokenStatus,
    });
  });
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function sql<T = unknown>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: db.migratorUrl });
  await client.connect();
  const res = await client.query(text, params);
  await client.end();
  return res.rows as T[];
}

const userOf = async (email: string) =>
  (
    await sql<{
      id: string;
      google_sub: string | null;
      password_set: boolean;
      phone: string | null;
      locale: string | null;
      verified: boolean;
      mfa: boolean;
    }>(
      `SELECT id, google_sub, password_set, phone, locale, email_verified_at IS NOT NULL AS verified,
              mfa_enabled_at IS NOT NULL AS mfa FROM users WHERE email = $1`,
      [email],
    )
  )[0];

const server = () => app.getHttpServer();

async function start(query = '') {
  const res = await request(server()).get(`/v1/auth/google/start${query}`).expect(302);
  const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!;
  const url = new URL(res.headers.location!);
  return { res, cookie: cookie.split(';')[0]!, setCookie: cookie, url };
}

interface Person {
  sub?: string;
  email: string;
  claims?: Record<string, unknown>;
  next?: string;
  locale?: string;
}

/** The whole trip: start, Google's answer, and the way back. */
async function google(who: Person) {
  const query = new URLSearchParams();
  if (who.next !== undefined) query.set('next', who.next);
  if (who.locale) query.set('locale', who.locale);
  const { cookie, url } = await start(`?${query}`);
  answer = {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce: url.searchParams.get('nonce'),
    sub: who.sub ?? `sub-${who.email}`,
    email: who.email,
    email_verified: true,
    ...who.claims,
  };
  const res = await request(server())
    .get('/v1/auth/google/callback')
    .query({ state: url.searchParams.get('state'), code: 'one-time-code' })
    .set('Cookie', cookie)
    .expect(302);
  return { res, to: res.headers.location!.replace(WEB, ''), s: sessOf(res) };
}

const signedIn = (res: request.Response) =>
  ((res.headers['set-cookie'] as unknown as string[]) ?? []).some((c) =>
    c.startsWith('trova_session='),
  );

async function login(email: string, password = PASSWORD) {
  return request(server()).post('/v1/auth/login').send({ email, password });
}

async function mfa(s: Sess): Promise<string[]> {
  const setup = await send(s, 'post', '/v1/me/mfa/setup').expect(200);
  const res = await send(s, 'post', '/v1/me/mfa/enable', {
    code: totpAt(setup.body.secret, currentStep()),
  }).expect(200);
  return res.body.backupCodes as string[];
}

async function reset(email: string, password: string) {
  await request(server()).post('/v1/auth/forgot-password').send({ email }).expect(202);
  await request(server())
    .post('/v1/auth/reset-password')
    .send({ token: tokenFromLastMail(email), password })
    .expect(200);
}

describe('switched off', () => {
  it.each([
    ['both keys missing', {}],
    ['only the id', { GOOGLE_CLIENT_ID: CLIENT_ID }],
    ['only the secret', { GOOGLE_CLIENT_SECRET: 'x', GOOGLE_CLIENT_ID: '  ' }],
  ])('%s: boots, says so and goes nowhere', async (_name, keys) => {
    const off = await createApp(
      loadEnv({
        NODE_ENV: 'test',
        DATABASE_URL: db.appUrl,
        FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        WEB_ORIGIN: WEB,
        ...keys,
      }),
    );
    await off.init();
    try {
      const http = off.getHttpServer();
      expect((await request(http).get('/v1/auth/providers').expect(200)).body).toEqual({
        google: false,
      });
      const res = await request(http).get('/v1/auth/google/start').expect(302);
      expect(res.headers.location).toBe(`${WEB}/login?error=google_off`);
      expect(res.headers['set-cookie']).toBeUndefined();
      const back = await request(http).get('/v1/auth/google/callback?code=a&state=b').expect(302);
      expect(back.headers.location).toBe(`${WEB}/login?error=google_off`);
    } finally {
      await off.close();
    }
  });
});

describe('the trip to Google and back', () => {
  it('starts with a bound cookie, PKCE, state and nonce', async () => {
    expect((await request(server()).get('/v1/auth/providers').expect(200)).body).toEqual({
      google: true,
    });
    const { res, url, setCookie, cookie } = await start('?next=/notifications&locale=en');
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${WEB}/v1/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email',
      prompt: 'select_account',
      code_challenge_method: 'S256',
    });
    expect(setCookie).toMatch(/^trova_google=/);
    expect(setCookie).toMatch(/Path=\/v1\/auth\/google/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Max-Age=600/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    const flow = JSON.parse(decodeURIComponent(cookie.slice('trova_google='.length)));
    expect(flow).toMatchObject({ next: '/notifications', locale: 'en' });
    expect(url.searchParams.get('state')).toBe(flow.state);
    expect(url.searchParams.get('nonce')).toBe(flow.nonce);
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(flow.verifier).digest('base64url'),
    );
  });

  it('sends the verifier and secret with the code', async () => {
    exchanged = [];
    await google({ email: 'pkce@gmail.com' });
    expect(Object.fromEntries(exchanged[0]!)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'one-time-code',
      client_id: CLIENT_ID,
      client_secret: 'client-secret',
      redirect_uri: `${WEB}/v1/auth/google/callback`,
    });
    expect(exchanged[0]!.get('code_verifier')!.length).toBeGreaterThanOrEqual(43);
  });

  it('refuses a wrong state, a missing or broken cookie, and tells a cancel apart', async () => {
    const { cookie, url } = await start();
    const state = url.searchParams.get('state')!;
    const back = (query: Record<string, string>, c?: string) => {
      const r = request(server()).get('/v1/auth/google/callback').query(query);
      return (c ? r.set('Cookie', c) : r).expect(302);
    };
    exchanged = [];
    for (const res of [
      await back({ state: 'x'.repeat(43), code: 'c' }, cookie),
      await back({ state, code: 'c' }),
      await back({ state, code: 'c' }, 'trova_google=nonsense'),
      await back({ state, code: 'c' }, 'trova_google=j%3A%7B%22state%22%3A1%7D'),
      await back({ state, code: 'c' }, 'trova_google=%7B%22state%22%3A%22a%22%7D'),
      await back({ state }, cookie),
      await back({ state, error: 'server_error' }, cookie),
    ]) {
      expect(res.headers.location).toBe(`${WEB}/login?error=google_failed`);
      expect(res.headers['set-cookie']).toEqual([expect.stringMatching(/^trova_google=;/)]);
      expect(res.headers['cache-control']).toBe('no-store');
    }
    const cancelled = await back({ state, error: 'access_denied' }, cookie);
    expect(cancelled.headers.location).toBe(`${WEB}/login?error=google_cancelled`);
    expect(exchanged).toEqual([]);
  });

  it.each([
    ['audience', { aud: 'someone-else' }],
    ['audience list', { aud: [CLIENT_ID] }],
    ['authorised party', { azp: 'someone-else' }],
    ['issuer', { iss: 'https://evil.example' }],
    ['nonce', { nonce: 'x'.repeat(43) }],
    ['expiry', { exp: Math.floor(Date.now() / 1000) - 1 }],
    ['subject', { sub: '' }],
    ['address', { email: undefined }],
    ['verification', { email_verified: false }],
    ['verification text', { email_verified: 'false' }],
  ])('refuses a wrong %s', async (_name, claims) => {
    const r = await google({ email: 'claims@gmail.com', claims });
    expect(r.to).toBe('/login?error=google_failed');
    expect(signedIn(r.res)).toBe(false);
    expect(await userOf('claims@gmail.com')).toBeUndefined();
  });

  it('accepts the other spellings Google uses', async () => {
    const r = await google({
      email: 'other@gmail.com',
      claims: { iss: 'accounts.google.com', email_verified: 'true', azp: CLIENT_ID },
    });
    expect(r.to).toBe('/');
  });

  it('fails when Google refuses the code', async () => {
    tokenStatus = 400;
    const r = await google({ email: 'bad-code@gmail.com' });
    tokenStatus = 200;
    expect(r.to).toBe('/login?error=google_failed');
    expect(signedIn(r.res)).toBe(false);
  });

  it('refuses a reserved staff address', async () => {
    const r = await google({ email: 'ali@shop.staff.invalid' });
    expect(r.to).toBe('/login?error=google_failed');
    expect(await userOf('ali@shop.staff.invalid')).toBeUndefined();
  });

  it('keeps next on this site', () => {
    const next = (v: unknown) => safeNextPath(v, WEB);
    expect(next('/notifications?a=1#b')).toBe('/notifications?a=1#b');
    expect(next('/accept-invitation?token=a%2Fb')).toBe('/accept-invitation?token=a%2Fb');
    for (const bad of [
      undefined,
      ['/a', '/b'],
      '',
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/a\\b',
      '/\t/evil.example',
      '/a\nb',
      '/.//evil.example',
      '/%2e%2e//evil.example',
      '/v1/auth/logout',
      '/V1/me',
      '/a/../v1/me',
      `/${'a'.repeat(500)}`,
      `/${'ب'.repeat(100)}`,
    ]) {
      expect(next(bad), String(bad)).toBe('/');
    }
    // What would not fit a header is encoded.
    expect(next('/بحث')).toBe(`/${encodeURIComponent('بحث')}`);
  });

  it('follows next after sign-in, and drops an outside one', async () => {
    expect((await google({ email: 'next@gmail.com', next: '/notifications' })).to).toBe(
      '/notifications',
    );
    expect((await google({ email: 'next@gmail.com', next: '//evil.example' })).to).toBe('/');
  });
});

describe('accounts', () => {
  it('signs up a new person, and the same Google id comes back to it', async () => {
    const first = await google({ email: 'New@Gmail.com', sub: 'new-1', locale: 'en' });
    expect(first.to).toBe('/');
    expect(first.res.headers['referrer-policy']).toBe('no-referrer');
    expect(await userOf('new@gmail.com')).toMatchObject({
      google_sub: 'new-1',
      password_set: false,
      verified: true,
      locale: 'en',
    });
    const me = (await get(first.s, '/v1/me').expect(200)).body.user;
    expect(me).toMatchObject({ email: 'new@gmail.com', hasPassword: false });
    // Writing works: the CSRF cookie came with the session.
    await send(first.s, 'put', '/v1/me/locale', { locale: 'ar' }).expect(204);

    const again = await google({ email: 'new@gmail.com', sub: 'new-1' });
    expect((await get(again.s, '/v1/me').expect(200)).body.user.id).toBe(me.id);

    // The address changed at Google: still the same account, and none is made.
    const renamed = await google({ email: 'renamed@gmail.com', sub: 'new-1' });
    expect((await get(renamed.s, '/v1/me').expect(200)).body.user.id).toBe(me.id);
    expect(await userOf('renamed@gmail.com')).toBeUndefined();

    // Another Google id does not take over an account that has one.
    const other = await google({ email: 'new@gmail.com', sub: 'new-2' });
    expect(other.to).toBe('/login?error=google_refused');
    expect(signedIn(other.res)).toBe(false);
  });

  it.each([
    ['the same Google id', 'race-1', 'race-1'],
    ['the same address', 'race-2', 'race-3'],
  ])('makes one account for two sign-ins at once with %s', async (_name, one, two) => {
    const email = `${one}@gmail.com`;
    const open = async () => {
      const client = new pg.Client({ connectionString: db.appUrl });
      await client.connect();
      return client;
    };
    const call = (client: pg.Client, sub: string) =>
      client.query<{ r: string }>(
        `SELECT auth_google_sign_in(gen_random_uuid(), $1, $2, true, 'x', 'ar', gen_random_uuid(),
                $3, now() + interval '1 day', NULL) AS r`,
        [sub, email, randomBytes(32).toString('hex')],
      );
    const [a, b] = [await open(), await open()];
    try {
      await a.query('BEGIN');
      expect((await call(a, one)).rows[0]!.r).toBe('signed_in');
      // Waits on the first one's row, then reads what it wrote.
      const second = call(b, two);
      await new Promise((done) => setTimeout(done, 200));
      await a.query('COMMIT');
      expect((await second).rows[0]!.r).toBe(one === two ? 'signed_in' : 'refused');
    } finally {
      await a.end();
      await b.end();
    }
    expect(await sql('SELECT 1 FROM users WHERE email = $1', [email])).toHaveLength(1);
  });

  it('takes over an account whose mailbox was never proved', async () => {
    const email = 'squatted@corp.example';
    await request(server())
      .post('/v1/auth/register')
      .send({ email, password: PASSWORD, phone: '+201000000000' })
      .expect(202);
    const link = tokenFromLastMail(email);
    const before = (await userOf(email))!;
    await sql(
      `UPDATE users SET mfa_enabled_at = now(), mfa_secret_enc = 'x', mfa_at_login = false
        WHERE id = $1`,
      [before.id],
    );
    await sql(
      `INSERT INTO mfa_backup_codes (id, user_id, code_hash) VALUES (gen_random_uuid(), $1, $2)`,
      [before.id, 'a'.repeat(64)],
    );

    // No `hd`: an address Google does not run is enough here, as Google verified it.
    const r = await google({ email });
    expect(r.to).toBe('/');
    expect(await userOf(email)).toMatchObject({
      id: before.id,
      password_set: false,
      phone: null,
      verified: true,
      mfa: false,
      google_sub: `sub-${email}`,
    });
    expect(await sql('SELECT 1 FROM mfa_backup_codes WHERE user_id = $1', [before.id])).toEqual([]);
    await login(email).then((res) => expect(res.status).toBe(401));
    await request(server()).post('/v1/auth/verify-email').send({ token: link }).expect(400);
  });

  it('links a Gmail account that already exists, keeping its password', async () => {
    const s = await signUpAndIn('old@gmail.com');
    const id = (await get(s, '/v1/me').expect(200)).body.user.id;
    const r = await google({ email: 'old@gmail.com' });
    expect((await get(r.s, '/v1/me').expect(200)).body.user).toMatchObject({
      id,
      hasPassword: true,
    });
    expect((await userOf('old@gmail.com'))!.google_sub).toBe('sub-old@gmail.com');
    expect((await login('old@gmail.com')).status).toBe(200);
  });

  it('links a Workspace account only when the hosted domain is the address domain', async () => {
    await signUpAndIn('a@work.example');
    const other = await google({ email: 'a@work.example', claims: { hd: 'else.example' } });
    expect(other.to).toBe('/login?error=google_use_password');
    const none = await google({ email: 'a@work.example' });
    expect(none.to).toBe('/login?error=google_use_password');
    expect(signedIn(none.res)).toBe(false);
    expect((await userOf('a@work.example'))!.google_sub).toBeNull();
    const own = await google({ email: 'a@work.example', claims: { hd: 'work.example' } });
    expect(own.to).toBe('/');
    expect((await userOf('a@work.example'))!.google_sub).toBe('sub-a@work.example');
  });

  it('asks for the code before linking, even where sign-in skips it', async () => {
    const email = 'two@gmail.com';
    const s = await signUpAndIn(email);
    const codes = await mfa(s);
    await send(s, 'post', '/v1/me/mfa/at-login', {
      password: PASSWORD,
      code: codes[0],
      ask: false,
    }).expect(200);

    const first = await google({ email, next: '/notifications' });
    expect(first.to).toBe('/login/mfa?next=%2Fnotifications');
    expect((await get(first.s, '/v1/me').expect(401)).body.code).toBe('MFA_REQUIRED');
    // Left there: nothing is linked.
    expect((await userOf(email))!.google_sub).toBeNull();

    const second = await google({ email });
    await send(second.s, 'post', '/v1/auth/mfa/verify', { code: '000000' }).expect(401);
    expect((await userOf(email))!.google_sub).toBeNull();
    await send(second.s, 'post', '/v1/auth/mfa/verify', { code: codes[1] }).expect(200);
    await get(second.s, '/v1/me').expect(200);
    expect((await userOf(email))!.google_sub).toBe(`sub-${email}`);

    // Linked: now the account's own choice applies, and the panel still asks.
    await sql('INSERT INTO platform_admins (user_id) SELECT id FROM users WHERE email = $1', [
      email,
    ]);
    const third = await google({ email });
    expect(third.to).toBe('/');
    await get(third.s, '/v1/me').expect(200);
    expect((await get(third.s, '/v1/platform/users').expect(401)).body.code).toBe('MFA_REQUIRED');
    await send(third.s, 'post', '/v1/auth/mfa/verify', { code: codes[2] }).expect(200);
    await get(third.s, '/v1/platform/users').expect(200);

    // With the code asked at sign-in, Google sign-in asks too.
    await send(third.s, 'post', '/v1/me/mfa/at-login', {
      password: PASSWORD,
      code: codes[3],
      ask: true,
    }).expect(200);
    expect((await google({ email })).to).toBe('/login/mfa?next=%2F');
  });

  it('refuses a disabled account, linked or not', async () => {
    await google({ email: 'off@gmail.com' });
    await signUpAndIn('off2@gmail.com');
    await sql("UPDATE users SET status = 'disabled' WHERE email LIKE 'off%'");
    for (const email of ['off@gmail.com', 'off2@gmail.com']) {
      const r = await google({ email });
      expect(r.to).toBe('/login?error=google_refused');
      expect(signedIn(r.res)).toBe(false);
    }
  });

  it('is unlinked by a password reset', async () => {
    const email = 'reset@corp.example';
    await google({ email });
    await reset(email, 'another pass phrase');
    expect(await userOf(email)).toMatchObject({ google_sub: null, password_set: true });
    expect((await google({ email })).to).toBe('/login?error=google_use_password');
  });

  it('forgets a waiting link when the password is reset', async () => {
    const email = 'waiting@gmail.com';
    const codes = await mfa(await signUpAndIn(email));
    const waiting = await google({ email });
    await reset(email, 'another pass phrase');
    await send(waiting.s, 'post', '/v1/auth/mfa/verify', { code: codes[0] }).expect(401);
    expect(
      await sql('SELECT 1 FROM sessions WHERE google_sub IS NOT NULL AND user_id = $1', [
        (await userOf(email))!.id,
      ]),
    ).toEqual([]);
    expect((await userOf(email))!.google_sub).toBeNull();
  });
});

describe('the first password', () => {
  const NEW = 'my own pass phrase';
  const set = (s: Sess, body: object) => send(s, 'post', '/v1/me/password', body);

  it('needs a fresh sign-in, then no current password', async () => {
    const email = 'first@gmail.com';
    const old = await google({ email });
    await sql(
      `UPDATE sessions SET created_at = now() - interval '16 minutes'
        WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
      [email],
    );
    const late = await set(old.s, { newPassword: NEW }).expect(403);
    expect(late.body.code).toBe('RECENT_SIGN_IN_REQUIRED');

    const fresh = await google({ email });
    await set(fresh.s, { newPassword: NEW }).expect(200);
    expect((await get(fresh.s, '/v1/me').expect(200)).body.user.hasPassword).toBe(true);
    // Other devices are signed out, and the password works.
    await get(old.s, '/v1/me').expect(401);
    expect((await login(email, NEW)).status).toBe(200);

    const without = await set(fresh.s, { newPassword: 'yet another phrase' }).expect(400);
    expect(without.body.code).toBe('CURRENT_PASSWORD_WRONG');
    await set(fresh.s, { currentPassword: NEW, newPassword: 'yet another phrase' }).expect(200);
  });

  it('is not skipped by an account that has one', async () => {
    const s = await signUpAndIn('has@gmail.com');
    const res = await set(s, { newPassword: NEW }).expect(400);
    expect(res.body.code).toBe('CURRENT_PASSWORD_WRONG');
    expect((await login('has@gmail.com')).status).toBe(200);
  });
});

describe('logs', () => {
  it('never hold a code, a token or an address', async () => {
    logged.length = 0;
    idTokens = [];
    await google({ email: 'quiet@gmail.com', claims: { aud: 'someone-else' } });
    await google({ email: 'quiet@gmail.com', claims: { email_verified: false } });
    tokenStatus = 500;
    await google({ email: 'quiet@gmail.com' });
    tokenStatus = 200;
    expect(logged.length).toBe(3);
    const all = logged.join('\n');
    for (const secret of ['quiet@', 'one-time-code', 'secret-access', 'client-secret', ...idTokens])
      expect(all).not.toContain(secret);
  });
});
