import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv, type Env } from '../src/config/env.js';
import { OutsideCallService } from '../src/integrations/outside-call.service.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { signTransaction } from '../src/payments/paymob.js';
import { addMonths } from '../src/payments/pricing.js';
import { RenewalReminder } from '../src/payments/renewal-reminder.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;
let env: Env;

// Made-up keys for a made-up Paymob. None of these belongs to an account.
const PAYMOB = {
  PAYMOB_SA_SECRET_KEY: 'sau_sk_test_fake',
  PAYMOB_SA_PUBLIC_KEY: 'sau_pk_test_fake',
  PAYMOB_SA_HMAC_SECRET: 'fake-hmac-secret',
  PAYMOB_SA_API_KEY: 'fake-api-key',
  PAYMOB_SA_INTEGRATION_IDS: '111, 222',
};

const asked: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
let nextOrder = 9000;
// What the made-up Paymob knows: the last transaction of each order.
const truth = new Map<string, Record<string, unknown>>();
let down = false;

const fakePaymob: typeof fetch = async (input, init) => {
  const url = String(input);
  const headers = new Headers(init?.headers);
  const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
  asked.push({ url, auth: headers.get('authorization'), body });
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
  if (down) return json(502, {});
  if (url.endsWith('/v1/intention/')) {
    nextOrder += 1;
    return json(201, { intention_order_id: nextOrder, client_secret: `csk_${nextOrder}` });
  }
  if (url.endsWith('/api/auth/tokens')) return json(201, { token: 'auth-token' });
  const last = truth.get(String(body.order_id));
  return last ? json(200, last) : json(404, {});
};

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
  env = loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: db.appUrl,
    FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ...PAYMOB,
  });
  app = await createApp(env);
  await app.init();
  app.get(OutsideCallService).fetcher = fakePaymob;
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
  nameAr: 'المبتدئة',
  nameEn: 'Starter',
  countryCode: 'SA',
  currency: 'SAR',
  basePrice: '250.00',
  perUserPrice: '30',
  includedUsers: 2,
  maxUsers: 5,
  modules: ['accounting', 'sales'],
  billingInterval: 'month',
};

let admin: Sess;
let planId: string;
let otherPlanId: string;

beforeAll(async () => {
  admin = await makePlatformAdmin('staff-pay@example.com');
  planId = (await send(admin, 'post', '/v1/platform/plans', { ...PLAN, key: 'pay' }).expect(201))
    .body.id;
  otherPlanId = (
    await send(admin, 'post', '/v1/platform/plans', {
      ...PLAN,
      key: 'pay_year',
      basePrice: '3000',
      billingInterval: 'year',
    }).expect(201)
  ).body.id;
}, 60_000);

beforeEach(() => {
  asked.length = 0;
  truth.clear();
  down = false;
});

/** A company that test payments are switched on for. */
async function payer(name: string) {
  const o = await ownerOf(`${name}@example.com`, `${name} Co`);
  env.PAYMOB_TEST_COMPANIES = [env.PAYMOB_TEST_COMPANIES, o.companyId].filter(Boolean).join(',');
  return o;
}

async function startPayment(s: Sess, plan = planId, seats = 3) {
  await send(s, 'post', '/v1/subscription/checkout', { planId: plan, seats }).expect(200);
  return nextOrder;
}

let nextTxn = 100;
function transaction(orderId: number, over: Record<string, unknown> = {}) {
  nextTxn += 1;
  return {
    id: nextTxn,
    amount_cents: 28000,
    created_at: '2026-12-22T10:00:00.000000',
    currency: 'SAR',
    error_occured: false,
    has_parent_transaction: false,
    integration_id: 111,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: orderId },
    owner: 5,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true,
    ...over,
  };
}

/** A callback Paymob really sent: it also knows the transaction when asked. */
function callback(
  obj: ReturnType<typeof transaction>,
  secret = PAYMOB.PAYMOB_SA_HMAC_SECRET,
  type = 'TRANSACTION',
) {
  if (secret === PAYMOB.PAYMOB_SA_HMAC_SECRET) truth.set(String(obj.order.id), obj);
  return send_(obj, secret, type);
}

/** Only the request, signed: Paymob knows nothing more about it. */
function send_(obj: object, secret = PAYMOB.PAYMOB_SA_HMAC_SECRET, type = 'TRANSACTION') {
  return request(app.getHttpServer())
    .post(`/v1/payments/paymob/webhook?hmac=${signTransaction(obj, secret)}`)
    .send({ type, obj });
}

const subscription = async (s: Sess) => (await get(s, '/v1/subscription').expect(200)).body;
const checkoutOptions = async (s: Sess) =>
  (await get(s, '/v1/subscription/checkout').expect(200)).body;

describe('offering payment', () => {
  it('test keys are offered only to the companies named for testing', async () => {
    const o = await ownerOf('not-listed@example.com', 'Not Listed Co');
    expect(await checkoutOptions(o.s)).toMatchObject({ available: false, plans: [] });
    const res = await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 2 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PAYMENT_UNAVAILABLE');
    expect(asked).toHaveLength(0);
  });

  it('asks Paymob for the price worked out here and returns its payment page', async () => {
    const o = await payer('buyer');
    const options = await checkoutOptions(o.s);
    expect(options).toMatchObject({ available: true, test: true, blocked: null, payments: [] });
    expect(options.plans.find((p: { id: string }) => p.id === planId)).toMatchObject({
      minSeats: 2,
      maxSeats: 5,
    });
    await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 6 }).expect(400);
    await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 1 }).expect(400);
    await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 3, amount: 1 }).expect(
      400,
    );

    const res = await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 3 }).expect(
      200,
    );
    expect(res.body.url).toBe(
      `https://ksa.checkout.paymob.com/?publicKey=sau_pk_test_fake&clientSecret=csk_${nextOrder}`,
    );
    expect(asked[0]).toMatchObject({
      url: 'https://ksa.paymob.com/v1/intention/',
      auth: 'Token sau_sk_test_fake',
      body: { amount: 28000, currency: 'SAR', payment_methods: [111, 222] },
    });
    // Nothing changes until Paymob says the money moved.
    expect((await subscription(o.s)).status).toBe('trialing');
  });

  it('reports a Paymob outage without creating a payment', async () => {
    const o = await payer('outage');
    down = true;
    const res = await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 2 });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PAYMENT_PROVIDER_ERROR');
    expect((await checkoutOptions(o.s)).payments).toEqual([]);
  });

  it('staff-stopped companies go to support', async () => {
    const o = await payer('stopped');
    await sql("UPDATE subscriptions SET status = 'suspended' WHERE tenant_id = $1", [o.companyId]);
    expect(await checkoutOptions(o.s)).toMatchObject({ blocked: 'CONTACT_SUPPORT', plans: [] });
    await send(o.s, 'post', '/v1/subscription/checkout', { planId, seats: 2 }).expect(409);
  });
});

describe('the callback', () => {
  it('refuses a wrong signature and a changed amount', async () => {
    const o = await payer('forger');
    const order = await startPayment(o.s);
    await callback(transaction(order), 'guessed-secret').expect(401);
    const signed = transaction(order);
    await request(app.getHttpServer())
      .post(
        `/v1/payments/paymob/webhook?hmac=${signTransaction(signed, PAYMOB.PAYMOB_SA_HMAC_SECRET)}`,
      )
      .send({ type: 'TRANSACTION', obj: { ...signed, amount_cents: 1 } })
      .expect(401);
    await request(app.getHttpServer()).post('/v1/payments/paymob/webhook').send({}).expect(401);
    expect((await subscription(o.s)).status).toBe('trialing');
  });

  it('activates the plan once, after the trial, however often it is repeated', async () => {
    const o = await payer('happy');
    const trialEnd = new Date((await subscription(o.s)).trialEndsAt);
    const txn = transaction(await startPayment(o.s));
    await callback(txn).expect(200);
    await callback(txn).expect(200);
    const sub = await subscription(o.s);
    expect(sub).toMatchObject({
      status: 'active',
      userLimit: 3,
      modules: ['accounting', 'sales'],
      plan: expect.objectContaining({ key: 'pay' }),
    });
    expect(new Date(sub.currentPeriodEnd)).toEqual(addMonths(trialEnd, 1));
    expect(sub.history.filter((h: { action: string }) => h.action === 'payment')).toHaveLength(1);
    expect((await checkoutOptions(o.s)).payments).toEqual([
      expect.objectContaining({ status: 'paid', amount: '280.00', isTest: true }),
    ]);

    const detail = await get(admin, `/v1/platform/companies/${o.companyId}`).expect(200);
    expect(detail.body.payments).toEqual([expect.objectContaining({ status: 'paid' })]);
    expect(detail.body.history[0]).toMatchObject({
      action: 'payment',
      paymentRef: `paymob:${txn.id}`,
    });
  });

  it("paying keeps the apps in use and leaves out other lines of business's", async () => {
    const plan = await send(admin, 'post', '/v1/platform/plans', {
      ...PLAN,
      key: 'pay_wide',
      modules: ['accounting', 'sales', 'pos', 'projects'],
    }).expect(201);
    const o = await payer('clinic');
    await send(o.s, 'patch', '/v1/company', { sector: 'clinic' }).expect(200);
    await send(o.s, 'put', '/v1/subscription/modules', {
      modules: ['accounting', 'projects'],
    }).expect(200);
    await callback(transaction(await startPayment(o.s, plan.body.id))).expect(200);
    expect((await subscription(o.s)).modules).toEqual(['accounting', 'projects', 'sales']);
    await send(admin, 'patch', `/v1/platform/plans/${plan.body.id}`, { isActive: false }).expect(
      200,
    );
  });

  it('renewing while paid adds a period to the same plan only', async () => {
    const o = await payer('renewer');
    await callback(transaction(await startPayment(o.s))).expect(200);
    const first = new Date((await subscription(o.s)).currentPeriodEnd);
    const options = await checkoutOptions(o.s);
    expect(options.plans).toEqual([
      expect.objectContaining({ id: planId, minSeats: 3, maxSeats: 3 }),
    ]);
    await send(o.s, 'post', '/v1/subscription/checkout', { planId: otherPlanId, seats: 3 }).expect(
      400,
    );
    await callback(transaction(await startPayment(o.s))).expect(200);
    expect(new Date((await subscription(o.s)).currentPeriodEnd)).toEqual(addMonths(first, 1));
  });

  it('a suspended trial can pay, and can then write again', async () => {
    const o = await payer('lapsed');
    await sql(
      "UPDATE subscriptions SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1",
      [o.companyId],
    );
    await callback(transaction(await startPayment(o.s))).expect(200);
    const sub = await subscription(o.s);
    expect(sub.status).toBe('active');
    const days = (new Date(sub.currentPeriodEnd).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(27);
    expect(days).toBeLessThan(32);
  });

  it('a failure then a success on the same page pays; a late failure changes nothing', async () => {
    const o = await payer('retry');
    const order = await startPayment(o.s);
    const failed = transaction(order, { success: false });
    await callback(failed).expect(200);
    expect((await checkoutOptions(o.s)).payments[0].status).toBe('failed');
    await callback(transaction(order, { pending: true, success: false })).expect(200);
    await callback(transaction(order)).expect(200);
    await callback(failed).expect(200);
    expect((await checkoutOptions(o.s)).payments[0].status).toBe('paid');
  });

  it('a second payment of one order is flagged, not added', async () => {
    const o = await payer('twice');
    const order = await startPayment(o.s);
    await callback(transaction(order)).expect(200);
    const end = (await subscription(o.s)).currentPeriodEnd;
    await callback(transaction(order)).expect(200);
    expect((await subscription(o.s)).currentPeriodEnd).toBe(end);
    expect((await checkoutOptions(o.s)).payments[0].needsReview).toBe(true);
  });

  it('a wrong amount, currency or payment method does not activate', async () => {
    const o = await payer('mismatch');
    const order = await startPayment(o.s);
    for (const over of [{ amount_cents: 100 }, { currency: 'EGP' }, { integration_id: 999 }]) {
      await callback(transaction(order, over)).expect(200);
    }
    await callback(transaction(order, { is_auth: true })).expect(200);
    await callback(transaction(order, { has_parent_transaction: true })).expect(200);
    expect((await subscription(o.s)).status).toBe('trialing');
    expect((await checkoutOptions(o.s)).payments[0]).toMatchObject({
      status: 'pending',
      needsReview: true,
    });
  });

  it('a refund marks the payment for review; arriving first, it blocks activation', async () => {
    const o = await payer('refund');
    const order = await startPayment(o.s);
    const paid = transaction(order);
    await callback(paid).expect(200);
    await callback({ ...paid, is_refunded: true }).expect(200);
    expect((await checkoutOptions(o.s)).payments[0]).toMatchObject({
      status: 'refunded',
      needsReview: true,
    });

    const early = await payer('refund-first');
    const txn = transaction(await startPayment(early.s));
    await callback({ ...txn, is_voided: true }).expect(200);
    await callback(txn).expect(200);
    expect((await subscription(early.s)).status).toBe('trialing');
  });

  it('money for a company that staff stopped meanwhile waits for them', async () => {
    const o = await payer('stopped-later');
    const order = await startPayment(o.s);
    await sql("UPDATE subscriptions SET status = 'cancelled' WHERE tenant_id = $1", [o.companyId]);
    await callback(transaction(order)).expect(200);
    expect((await subscription(o.s)).status).toBe('cancelled');
    expect((await checkoutOptions(o.s)).payments[0]).toMatchObject({
      status: 'paid',
      needsReview: true,
    });
  });

  it('answers 200 for an order it does not know and for other callback types', async () => {
    await callback(transaction(1)).expect(200);
    await callback(transaction(2), PAYMOB.PAYMOB_SA_HMAC_SECRET, 'TOKEN').expect(200);
  });
});

describe('what a signed callback cannot do on its own', () => {
  it('refuses a paid callback reshaped so that unsigned values are read', async () => {
    const o = await payer('reshaper');
    const cheap = await startPayment(o.s);
    const paid = transaction(cheap);
    const hmac = signTransaction(paid, PAYMOB.PAYMOB_SA_HMAC_SECRET);
    const dear = await startPayment(o.s, planId, 5);
    const forged = {
      ...paid,
      order: String(dear),
      owner: `${cheap}${paid.owner}`,
      amount_cents: [34000],
      created_at: `${paid.amount_cents}${paid.created_at}`,
    };
    // Same signature: the joined text did not change.
    expect(signTransaction(forged, PAYMOB.PAYMOB_SA_HMAC_SECRET)).toBe(hmac);
    await request(app.getHttpServer())
      .post(`/v1/payments/paymob/webhook?hmac=${hmac}`)
      .send({ type: 'TRANSACTION', obj: forged })
      .expect(401);
    expect((await subscription(o.s)).status).toBe('trialing');
  });

  it('activates nothing that Paymob does not confirm, and waits while it is down', async () => {
    const o = await payer('unconfirmed');
    const order = await startPayment(o.s);
    await send_(transaction(order)).expect(200);
    expect((await subscription(o.s)).status).toBe('trialing');
    down = true;
    await send_(transaction(order)).expect(503);
    expect((await checkoutOptions(o.s)).payments[0].status).toBe('pending');
  });

  it('flags a signed success when Paymob reports a different last transaction', async () => {
    const o = await payer('other-last');
    const order = await startPayment(o.s);
    truth.set(String(order), transaction(order, { success: false }));
    await send_(transaction(order)).expect(200);
    expect((await subscription(o.s)).status).toBe('trialing');
    expect((await checkoutOptions(o.s)).payments[0]).toMatchObject({
      status: 'failed',
      needsReview: true,
    });
  });

  it('a second open page with another plan cannot stretch a paid one', async () => {
    const o = await payer('two-pages');
    const year = await startPayment(o.s, otherPlanId, 2);
    const month = await startPayment(o.s, planId, 5);
    await callback(transaction(year, { amount_cents: 300000 })).expect(200);
    const before = await subscription(o.s);
    await callback(transaction(month, { amount_cents: 34000 })).expect(200);
    const after = await subscription(o.s);
    expect(after).toMatchObject({ currentPeriodEnd: before.currentPeriodEnd, userLimit: 2 });
    expect((await checkoutOptions(o.s)).payments[0]).toMatchObject({
      status: 'paid',
      needsReview: true,
    });
  });

  it('flags a refund sent as its own transaction, and a partial one', async () => {
    const o = await payer('child-refund');
    const order = await startPayment(o.s);
    await callback(transaction(order)).expect(200);
    await callback(transaction(order, { has_parent_transaction: true })).expect(200);
    expect((await checkoutOptions(o.s)).payments[0]).toMatchObject({
      status: 'paid',
      needsReview: true,
    });

    const p = await payer('partial');
    const paid = transaction(await startPayment(p.s));
    await callback(paid).expect(200);
    await callback({ ...paid, is_refunded: true, refunded_amount_cents: 100 } as never).expect(200);
    expect((await checkoutOptions(p.s)).payments[0]).toMatchObject({
      status: 'paid',
      needsReview: true,
    });
  });
});

describe('checking a payment whose callback never came', () => {
  it('the hourly sweep queues open payments once', async () => {
    const o = await payer('swept');
    await startPayment(o.s);
    // The table's owner is bound by its policies too: lifted for this one change.
    await sql('ALTER TABLE payment_orders NO FORCE ROW LEVEL SECURITY');
    await sql(
      `UPDATE payment_orders SET created_at = now() - interval '10 minutes' WHERE tenant_id = $1`,
      [o.companyId],
    );
    await sql('ALTER TABLE payment_orders FORCE ROW LEVEL SECURITY');
    const reminder = app.get(RenewalReminder);
    expect(await reminder.sweepChecks()).toBe(1);
    expect(await reminder.sweepChecks()).toBe(0);
  });

  it('asks Paymob and applies the answer', async () => {
    const o = await payer('lost');
    const order = await startPayment(o.s);
    const id = (await checkoutOptions(o.s)).payments[0].id;
    const none = await send(o.s, 'post', `/v1/subscription/payments/${id}/check`).expect(200);
    expect(none.body.status).toBe('pending');
    truth.set(String(order), transaction(order));
    const done = await send(o.s, 'post', `/v1/subscription/payments/${id}/check`).expect(200);
    expect(done.body.status).toBe('paid');
    expect((await subscription(o.s)).status).toBe('active');
    expect(asked.at(-1)).toMatchObject({
      url: 'https://ksa.paymob.com/api/ecommerce/orders/transaction_inquiry',
      body: { auth_token: 'auth-token', order_id: String(order) },
    });
  });

  it('another company cannot see or check it', async () => {
    const o = await payer('mine');
    await startPayment(o.s);
    const id = (await checkoutOptions(o.s)).payments[0].id;
    const other = await payer('theirs');
    expect((await checkoutOptions(other.s)).payments).toEqual([]);
    await send(other.s, 'post', `/v1/subscription/payments/${id}/check`).expect(404);
  });
});

describe('renewal reminder', () => {
  it('queues one reminder per period, a week ahead', async () => {
    const o = await payer('remind');
    await sql(
      `UPDATE subscriptions SET status = 'active', current_period_end = now() + interval '3 days'
        WHERE tenant_id = $1`,
      [o.companyId],
    );
    const reminder = app.get(RenewalReminder);
    expect(await reminder.sweep()).toBe(1);
    expect(await reminder.sweep()).toBe(0);
    await reminder.remind(o.companyId);
    const notices = await get(o.s, '/v1/notifications').expect(200);
    expect(JSON.stringify(notices.body)).toContain('subscription.renewal_due');
  });
});
