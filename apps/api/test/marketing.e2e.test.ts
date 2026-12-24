import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { JobWorker } from '../src/jobs/worker.service.js';
import { MailError, MemoryMailer } from '../src/mail/mailer.js';
import { CampaignSender } from '../src/marketing/sender.js';
import { fill, normalizeEmail, normalizePhone } from '../src/marketing/addresses.js';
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
      MARKETING_PLATFORM_PER_DAY: '1000',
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

async function join(o: Sess, email: string, permissions: string[]): Promise<Sess> {
  const role = await send(o, 'post', '/v1/roles', {
    key: email.split('@')[0]!.replace(/[^a-z0-9]/g, '_'),
    nameAr: 'دور',
    nameEn: 'Role',
    permissions,
  }).expect(201);
  await send(o, 'post', '/v1/invitations', {
    email,
    roleId: role.body.id,
    scopeType: 'tenant',
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

const API = '/v1/marketing';
const code = async (r: request.Test, status: number) => (await r.expect(status)).body.code;
const run = () => app.get(JobWorker).runOnce();
const tenantOf = async (s: Sess) =>
  (await get(s, '/v1/me').expect(200)).body.activeCompanyId as string;
const linkToken = (text: string) => /\/u\/([A-Za-z0-9_-]{43})/.exec(text)![1]!;

let seq = 0;
async function company(customers: { nameAr: string; email?: string; phone?: string }[]) {
  seq += 1;
  const o = await ownerOf(`owner${seq}@mkt.example.com`, `Shop ${seq}`);
  const s = o.s;
  for (const [i, c] of customers.entries()) {
    await send(s, 'post', '/v1/sales/customers', { code: `C${i}`, nameEn: 'x', ...c }).expect(201);
  }
  const draft = async (more: object = {}) =>
    (
      await send(s, 'post', `${API}/campaigns`, {
        name: 'عرض',
        channel: 'email',
        subject: 'خصم من {{الشركة}}',
        body: 'أهلاً {{الاسم}}',
        audience: { source: 'customers' },
        ...more,
      }).expect(201)
    ).body.id as string;
  const one = async (id: string) => (await get(s, `${API}/campaigns/${id}`).expect(200)).body;
  const recipients = async (id: string) =>
    (await get(s, `${API}/campaigns/${id}/recipients`).expect(200)).body.recipients as {
      id: string;
      address: string;
      status: string;
    }[];
  mailer.sent.length = 0;
  return { o, s, draft, one, recipients };
}

const PEOPLE = [
  { nameAr: 'سارة', email: 'Sara@Example.com', phone: '0500000001' },
  { nameAr: 'سارة مكرر', email: 'sara@example.com' },
  { nameAr: 'خالد', email: 'khaled@example.com', phone: '+966 50 000 0002' },
  { nameAr: 'بدون', phone: '0500000003' },
];

describe('addresses', () => {
  it('normalizes what people type', () => {
    expect(normalizeEmail(' A@B.co ')).toBe('a@b.co');
    expect(normalizeEmail('a@b')).toBeNull();
    expect(normalizeEmail('a@b.co,c@d.co')).toBeNull();
    expect(normalizePhone('050 000 0001', 'SA')).toBe('966500000001');
    expect(normalizePhone('٠٥٠٠٠٠٠٠٠١', 'SA')).toBe('966500000001');
    expect(normalizePhone('01000000001', 'EG')).toBe('201000000001');
    expect(normalizePhone('00201000000001', 'SA')).toBe('201000000001');
    expect(normalizePhone('abc', 'SA')).toBeNull();
  });

  it('fills the placeholders without reading $ in names', () => {
    expect(fill('{{الاسم}} من {{ الشركة }}', 'a$&b', 'c')).toBe('a$&b من c');
  });
});

describe('email campaigns', () => {
  it('sends once per address, with a working unsubscribe link that later sends honour', async () => {
    const { s, draft, one, recipients } = await company(PEOPLE);
    const preview = await send(s, 'post', `${API}/audience`, {
      channel: 'email',
      audience: { source: 'customers' },
    }).expect(200);
    expect(preview.body).toMatchObject({ count: 2, noAddress: 1, duplicates: 1, optedOut: 0 });

    const id = await draft({ replyTo: 'me@shop.example.com' });
    await send(s, 'post', `${API}/campaigns/${id}/send`, {}).expect(200);
    expect((await one(id)).status).toBe('sending');
    expect(await code(send(s, 'post', `${API}/campaigns/${id}/send`, {}), 409)).toBe(
      'CAMPAIGN_NOT_DRAFT',
    );
    await run();
    expect((await one(id)).status).toBe('sent');
    expect((await one(id)).counts).toMatchObject({ sent: 2, pending: 0, failed: 0 });
    expect(mailer.sent.map((m) => m.to).sort()).toEqual(['khaled@example.com', 'sara@example.com']);
    const mail = mailer.sent.find((m) => m.to === 'sara@example.com')!;
    expect(mail.subject).toBe(`خصم من Shop ${seq}`);
    expect(mail.text).toContain('أهلاً سارة');
    expect(mail.replyTo).toBe('me@shop.example.com');

    const token = linkToken(mail.text);
    const server = app.getHttpServer();
    const view = await request(server).get(`/v1/public/unsubscribe/${token}`).expect(200);
    expect(view.body).toMatchObject({ address: 'sa***@example.com', done: false });
    const stop = await request(server).post(`/v1/public/unsubscribe/${token}`).expect(200);
    expect(stop.body.done).toBe(true);
    await request(server).post(`/v1/public/unsubscribe/${token}`).expect(200);
    await request(server)
      .get(`/v1/public/unsubscribe/${'a'.repeat(43)}`)
      .expect(404);

    mailer.sent.length = 0;
    const second = await draft();
    await send(s, 'post', `${API}/campaigns/${second}/send`, {}).expect(200);
    await run();
    expect(mailer.sent.map((m) => m.to)).toEqual(['khaled@example.com']);
    expect(await recipients(second)).toHaveLength(1);
  });

  it('skips who opts out while the campaign waits, and stops when cancelled', async () => {
    const { s, draft, one, recipients } = await company(PEOPLE);
    const id = await draft();
    await send(s, 'post', `${API}/campaigns/${id}/send`, {}).expect(200);
    await send(s, 'post', `${API}/optouts`, {
      channel: 'email',
      address: 'SARA@example.com',
    }).expect(200);
    await run();
    expect(mailer.sent.map((m) => m.to)).toEqual(['khaled@example.com']);
    expect((await recipients(id)).map((r) => r.status).sort()).toEqual(['sent', 'skipped']);
    expect((await one(id)).status).toBe('sent');

    mailer.sent.length = 0;
    const second = await draft();
    await send(s, 'post', `${API}/campaigns/${second}/send`, {}).expect(200);
    await send(s, 'post', `${API}/campaigns/${second}/cancel`, {}).expect(200);
    await run();
    expect(mailer.sent).toHaveLength(0);
    expect((await one(second)).status).toBe('cancelled');
  });

  it('keeps a trial company inside its daily limit', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      nameAr: `ع${i}`,
      email: `c${i}@example.com`,
    }));
    const { draft, one, s } = await company(many);
    const id = await draft();
    await send(s, 'post', `${API}/campaigns/${id}/send`, {}).expect(200);
    await run();
    await run();
    expect(mailer.sent).toHaveLength(20);
    expect((await one(id)).status).toBe('sending');
    const list = await get(s, `${API}/campaigns`).expect(200);
    expect(list.body.email).toEqual({ limit: 20, left: 0 });
  });

  it('does not burn the list when the provider is down or refuses the sender', async () => {
    const { s, draft, one, recipients } = await company(PEOPLE);
    const id = await draft();
    await send(s, 'post', `${API}/campaigns/${id}/send`, {}).expect(200);
    const spy = vi.spyOn(mailer, 'send').mockRejectedValueOnce(new MailError(503));
    await run();
    expect((await one(id)).status).toBe('sending');
    expect((await recipients(id)).map((r) => r.status)).toEqual(['pending', 'pending']);

    spy.mockRejectedValueOnce(new MailError(403));
    await app.get(CampaignSender).run(await tenantOf(s), id);
    expect(await one(id)).toMatchObject({ status: 'paused', pausedReason: 'MAIL_REJECTED' });
    expect((await recipients(id)).map((r) => r.status)).toEqual(['pending', 'pending']);

    spy.mockRejectedValueOnce(new MailError(422));
    await send(s, 'post', `${API}/campaigns/${id}/resume`, {}).expect(200);
    await app.get(CampaignSender).run(await tenantOf(s), id);
    expect((await one(id)).counts).toMatchObject({ sent: 1, failed: 1, pending: 0 });
    spy.mockRestore();
  });

  it('sends a scheduled campaign when its time comes', async () => {
    const { s, draft, one } = await company(PEOPLE);
    const id = await draft();
    const later = { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() };
    await send(s, 'post', `${API}/campaigns/${id}/send`, later).expect(200);
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(later.scheduledAt).getTime());
    await app.get(CampaignSender).run(await tenantOf(s), id);
    now.mockRestore();
    expect((await one(id)).status).toBe('sent');
    expect(mailer.sent).toHaveLength(2);
  });

  it('holds a scheduled campaign until its time', async () => {
    const { s, draft, one } = await company(PEOPLE);
    const id = await draft();
    const past = { scheduledAt: new Date(Date.now() - 1000).toISOString() };
    expect(await code(send(s, 'post', `${API}/campaigns/${id}/send`, past), 400)).toBe(
      'SCHEDULE_IN_PAST',
    );
    const later = { scheduledAt: new Date(Date.now() + 3_600_000).toISOString() };
    await send(s, 'post', `${API}/campaigns/${id}/send`, later).expect(200);
    await run();
    expect(mailer.sent).toHaveLength(0);
    expect((await one(id)).status).toBe('scheduled');
    await send(s, 'post', `${API}/campaigns/${id}/cancel`, {}).expect(200);
    expect((await one(id)).status).toBe('draft');
  });

  it('mails a test only to the person asking', async () => {
    const { s, draft } = await company(PEOPLE);
    const id = await draft();
    await send(s, 'post', `${API}/campaigns/${id}/test`, {}).expect(200);
    expect(mailer.sent.map((m) => m.to)).toEqual([`owner${seq}@mkt.example.com`]);
  });
});

describe('WhatsApp', () => {
  it('is sent by hand, one link at a time', async () => {
    const { s, draft, one, recipients } = await company(PEOPLE);
    const id = await draft({ channel: 'whatsapp', subject: null });
    await send(s, 'post', `${API}/campaigns/${id}/send`, {}).expect(200);
    await run();
    expect(mailer.sent).toHaveLength(0);
    const list = await recipients(id);
    expect(list.map((r) => r.address).sort()).toEqual([
      '966500000001',
      '966500000002',
      '966500000003',
    ]);
    const path = (r: string) => `${API}/campaigns/${id}/recipients/${r}`;
    const msg = await send(s, 'post', `${path(list[0]!.id)}/whatsapp`, {}).expect(200);
    expect(msg.body.url).toMatch(/^https:\/\/wa\.me\/\d+\?text=/);
    const token = linkToken(decodeURIComponent(msg.body.url));
    // Opening the chat again writes the same link, so the one already sent keeps working.
    const again = await send(s, 'post', `${path(list[0]!.id)}/whatsapp`, {}).expect(200);
    expect(again.body.url).toBe(msg.body.url);
    await request(app.getHttpServer()).post(`/v1/public/unsubscribe/${token}`).expect(200);
    for (const r of list) await send(s, 'post', `${path(r.id)}/sent`, {}).expect(200);
    expect((await one(id)).status).toBe('sent');
  });
});

describe('who may do what', () => {
  it('keeps companies and roles apart', async () => {
    const a = await company(PEOPLE);
    const b = await company(PEOPLE);
    const id = await a.draft();
    await get(b.s, `${API}/campaigns/${id}`).expect(404);
    await send(b.s, 'post', `${API}/campaigns/${id}/send`, {}).expect(404);
    expect((await get(b.s, `${API}/campaigns`).expect(200)).body.campaigns).toEqual([]);

    const viewer = await join(a.s, `viewer${seq}@mkt.example.com`, ['marketing.campaigns.view']);
    await get(viewer, `${API}/campaigns/${id}`).expect(200);
    await get(viewer, `${API}/campaigns/${id}/recipients`).expect(403);
    await send(viewer, 'post', `${API}/campaigns/${id}/send`, {}).expect(403);
    await get(viewer, `${API}/optouts`).expect(403);
  });

  it('takes the right to see every opportunity to mail opportunities', async () => {
    const c = await company(PEOPLE);
    await send(c.s, 'post', '/v1/crm/leads', { title: 'x', email: 'lead@example.com' }).expect(201);
    const base = ['marketing.campaigns.view', 'marketing.campaigns.manage'];
    const own = await join(c.s, `own${seq}@mkt.example.com`, [...base, 'marketing.campaigns.send']);
    const audience = { source: 'leads' };
    const body = { name: 'n', channel: 'email', subject: 's', body: 'b', audience };
    const preview = { channel: 'email', audience };
    await send(own, 'post', `${API}/audience`, preview).expect(403);
    await send(own, 'post', `${API}/campaigns`, body).expect(403);
    const id = await c.draft({ audience });
    await send(own, 'put', `${API}/campaigns/${id}`, body).expect(403);
    await send(own, 'post', `${API}/campaigns/${id}/send`, {}).expect(403);

    // Scheduled by someone who holds the right, then loses it before the hour.
    const all = await join(c.s, `all${seq}@mkt.example.com`, [
      ...base,
      'marketing.campaigns.send',
      'crm.leads.view_all',
    ]);
    const at = new Date(Date.now() + 120_000).toISOString();
    await send(all, 'post', `${API}/campaigns/${id}/send`, { scheduledAt: at }).expect(200);
    const admin = new pg.Client({ connectionString: db.migratorUrl });
    await admin.connect();
    await admin.query('ALTER TABLE role_permissions NO FORCE ROW LEVEL SECURITY');
    await admin.query(`DELETE FROM role_permissions WHERE permission_key = 'crm.leads.view_all'`);
    await admin.query('ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY');
    await admin.end();
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(at).getTime());
    await app.get(CampaignSender).run(await tenantOf(c.s), id);
    now.mockRestore();
    expect(await c.one(id)).toMatchObject({ status: 'draft', pausedReason: 'PERMISSION_DENIED' });
  });
});
