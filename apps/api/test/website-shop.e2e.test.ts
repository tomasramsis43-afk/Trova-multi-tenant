import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

type Owner = Awaited<ReturnType<typeof ownerOf>>;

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

/** Someone in the company whose role holds only these permissions. */
async function member(o: Owner, email: string, permissions: string[]): Promise<Sess> {
  const role = await send(o.s, 'post', '/v1/roles', {
    key: email.split('@')[0]!.replace(/[^a-z0-9]/g, '_'),
    nameAr: 'دور',
    nameEn: 'Role',
    permissions,
  }).expect(201);
  await send(o.s, 'post', '/v1/invitations', {
    email,
    roleId: role.body.id,
    scopeType: 'tenant',
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

const YEAR = new Date().getUTCFullYear();
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3]);
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);

const anon = () => request(app.getHttpServer());

const siteBody = (slug: string, more: object = {}) => ({
  slug,
  isPublished: true,
  name: 'متجرنا',
  tagline: null,
  about: null,
  accent: '#112233',
  logoId: null,
  coverId: null,
  services: [],
  phone: null,
  whatsapp: null,
  email: null,
  address: null,
  mapUrl: null,
  hours: null,
  social: {},
  showLegal: true,
  contactForm: true,
  ...more,
});

let seq = 0;

/** An open shop: A is stocked (10 on hand, 10 + 15%), B is a service. Delivery 20, free over 100. */
async function shop() {
  seq += 1;
  const o = await ownerOf(`owner${seq}@shop.example.com`, `Shop Co ${seq}`);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: `${YEAR}-01-01` }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const plain = (type: string) =>
    accounts.find((a) => a.type === type && a.isPostable && !a.controlKind)!.id;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: plain('revenue'),
    returnsAccountId: plain('revenue'),
    cogsAccountId: plain('expense'),
  }).expect(200);
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const branch = ((await get(s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const wh = (
    await send(s, 'post', '/v1/inventory/warehouses', {
      branchId: branch,
      code: 'MAIN',
      nameAr: 'الرئيسي',
      nameEn: 'Main',
    }).expect(201)
  ).body.id as string;
  const item = async (sku: string, price: string | null, more: object = {}) =>
    (
      await send(s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: `صنف ${sku}`,
        nameEn: sku,
        baseUnit: 'pcs',
        salePrice: price,
        saleTaxCodeId: price === null ? null : tax,
        ...more,
      }).expect(201)
    ).body.id as string;
  const itemA = await item('A', '10');
  const itemB = await item('B', '3.333333', { isStocked: false });
  const bare = await item('C', null);
  const opening = (
    await send(s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: wh,
      date: `${YEAR}-01-01`,
      offsetAccountId: accounts.find((a) => a.code === '3101')!.id,
      lines: [{ itemId: itemA, qty: '10', unitCost: '5' }],
    }).expect(201)
  ).body.id as string;
  await send(s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);

  const slug = `shop-${seq}-co`;
  await send(s, 'put', '/v1/site', siteBody(slug)).expect(200);
  const settings = {
    isOpen: false,
    warehouseId: wh,
    cod: true,
    bankTransfer: true,
    bankDetails: 'IBAN SA00 0000',
    minOrder: null,
    note: null,
  };
  await send(s, 'put', '/v1/shop/settings', settings).expect(200);
  const method = async (body: object) =>
    (await send(s, 'post', '/v1/shop/delivery-methods', body).expect(201)).body.id as string;
  const delivery = await method({ name: 'توصيل', kind: 'delivery', fee: '20', freeOver: '100' });
  const pickup = await method({ name: 'استلام', kind: 'pickup' });
  await send(s, 'put', '/v1/shop/settings', { ...settings, isOpen: true }).expect(200);

  await send(s, 'post', '/v1/shop/products', { itemIds: [itemA, itemB, bare] }).expect(201);
  const rows = (await get(s, '/v1/shop/products').expect(200)).body.rows as {
    id: string;
    itemId: string;
  }[];
  const of = (itemId: string) => rows.find((r) => r.itemId === itemId)!.id;
  const [a, b, c] = [of(itemA), of(itemB), of(bare)];
  for (const id of [a, b]) {
    await send(s, 'patch', `/v1/shop/products/${id}`, { isPublished: true }).expect(200);
  }
  const base = `/v1/public/sites/${slug}`;
  const settingsOpen = { ...settings, isOpen: true };
  const extra = { wh, tax, delivery, pickup, itemA, itemB, bare, a, b, c };
  return { o, s, slug, base, settings: settingsOpen, ...extra };
}

type Shop = Awaited<ReturnType<typeof shop>>;

const orderBody = (c: Shop, more: object = {}) => ({
  key: randomUUID(),
  lines: [{ productId: c.a, qty: 3 }],
  deliveryMethodId: c.delivery,
  paymentMethod: 'cod',
  name: 'سارة أحمد',
  phone: '+966 50 123 4567',
  email: null,
  city: 'الرياض',
  address: 'شارع ١',
  notes: null,
  expectedTotal: '57.50',
  ...more,
});

const place = (c: Shop, more: object = {}) =>
  anon().post(`${c.base}/orders`).send(orderBody(c, more));

async function orderId(c: Shop, number: number): Promise<string> {
  const res = await get(c.s, `/v1/shop/orders?q=${number}`).expect(200);
  return res.body.rows.find((r: { number: number }) => r.number === number).id;
}

async function available(c: Shop): Promise<string> {
  const res = await get(c.s, '/v1/shop/products').expect(200);
  return res.body.rows.find((r: { id: string }) => r.id === c.a).available;
}

const upload = async (c: Shop, bytes: Buffer, path = 'shop') =>
  (await send(c.s, 'post', `/v1/${path}/images`, { data: bytes.toString('base64') }).expect(201))
    .body.id as string;

async function asMigrator(tenantId: string, q: string) {
  const c = new pg.Client({ connectionString: db.migratorUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await c.query(q, [tenantId]);
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
}

describe('website', () => {
  it('checks the slug, links and images, and serves only what is published', async () => {
    const c = await shop();
    const other = await shop();
    const put = (more: object, slug = c.slug) => send(c.s, 'put', '/v1/site', siteBody(slug, more));
    expect((await put({}, 'admin')).body.code).toBe('SITE_SLUG_RESERVED');
    const taken = await put({}, other.slug).expect(409);
    expect(taken.body).toEqual({ code: 'SITE_SLUG_TAKEN' });
    await put({ mapUrl: 'https://evil.example/maps' }).expect(400);
    await put({ social: { instagram: 'https://instagram.com@evil.example/x' } }).expect(400);
    await put({ social: { instagram: 'http://instagram.com/x' } }).expect(400);
    expect((await put({ logoId: randomUUID() })).body.code).toBe('IMAGE_NOT_FOUND');
    await put({
      social: { instagram: 'https://www.instagram.com/x' },
      mapUrl: 'https://maps.app.goo.gl/abc',
    }).expect(200);

    const home = (await anon().get(c.base).expect(200)).body;
    expect(home.legal.legalName).toContain('Shop Co');
    expect(home.shop.currency).toBe('SAR');
    expect(home.shop.featured).toHaveLength(2);
    expect(JSON.stringify(home)).not.toContain(c.o.companyId);

    await send(c.s, 'post', '/v1/site/pages', {
      slug: 'about',
      title: 'من نحن',
      body: 'نص',
      isPublished: false,
    }).expect(201);
    await anon().get(`${c.base}/pages/about`).expect(404);
    const dup = await send(c.s, 'post', '/v1/site/pages', { slug: 'about', title: 'x' });
    expect(dup.body.code).toBe('PAGE_SLUG_TAKEN');
    const pages = (await get(c.s, '/v1/site/pages').expect(200)).body;
    await send(c.s, 'patch', `/v1/site/pages/${pages[0].id}`, { isPublished: true }).expect(200);
    await anon().get(`${c.base}/pages/about`).expect(200);
    await anon().get(`${other.base}/pages/about`).expect(404);

    await put({ isPublished: false }).expect(200);
    expect((await anon().get(c.base).expect(404)).body.code).toBe('SITE_NOT_FOUND');
    await anon().get(`${c.base}/products`).expect(404);
    await anon().get('/v1/public/sites/no-such-site').expect(404);
  });

  it('gives 404 when the module is off or the company is suspended', async () => {
    const c = await shop();
    const modules = (await get(c.s, '/v1/subscription').expect(200)).body.modules as string[];
    const set = (list: string[]) =>
      send(c.s, 'put', '/v1/subscription/modules', { modules: list }).expect(200);
    await set(modules.filter((m) => m !== 'shop'));
    expect((await anon().get(c.base).expect(200)).body.shop).toBeNull();
    expect((await anon().get(`${c.base}/products`).expect(404)).body.code).toBe('SHOP_CLOSED');
    await get(c.s, '/v1/shop/orders').expect(403);
    await set(modules.filter((m) => m !== 'website'));
    await anon().get(c.base).expect(404);
    await set(modules);
    await anon().get(c.base).expect(200);
    await asMigrator(
      c.o.companyId,
      "UPDATE subscriptions SET status = 'suspended' WHERE tenant_id = $1",
    );
    expect((await anon().get(c.base).expect(404)).body.code).toBe('SITE_NOT_FOUND');
    await place(c).expect(404);
  });

  it('decides an image type from its bytes and hides unpublished uploads', async () => {
    const c = await shop();
    const bad = await send(c.s, 'post', '/v1/shop/images', {
      data: Buffer.from('<svg onload=x>').toString('base64'),
    });
    expect(bad.body.code).toBe('IMAGE_TYPE');
    for (const [bytes, type] of [
      [PNG, 'image/png'],
      [WEBP, 'image/webp'],
      [JPEG, 'image/jpeg'],
    ] as const) {
      const id = await upload(c, bytes, 'site');
      const res = await get(c.s, `/v1/site/images/${id}`).expect(200);
      expect(res.headers['content-type']).toBe(type);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(res.headers['cache-control']).toContain('private');
      await anon().get(`${c.base}/images/${id}`).expect(404);
    }
    // Over the default 100 KB body limit, under the image one.
    const big = Buffer.concat([PNG, Buffer.alloc(250 * 1024)]);
    const id = await upload(c, big);
    await send(c.s, 'patch', `/v1/shop/products/${c.a}`, { imageIds: [id] }).expect(200);
    const shown = await anon().get(`${c.base}/images/${id}`).expect(200);
    expect(shown.headers['cache-control']).toContain('public');
  });

  it('takes visitor messages, ignores the honeypot and limits the rate', async () => {
    const c = await shop();
    const msg = { name: 'زائر', phone: null, email: 'v@example.com', body: 'مرحبا بكم' };
    const post = (more: object = {}) =>
      anon()
        .post(`${c.base}/messages`)
        .send({ ...msg, ...more });
    await post({ email: null }).expect(400);
    await post({ website: 'spam' }).expect(201);
    expect((await get(c.s, '/v1/site/messages').expect(200)).body).toEqual([]);
    await post().expect(201);
    const [row] = (await get(c.s, '/v1/site/messages?done=false').expect(200)).body;
    expect(row.body).toBe(msg.body);
    const notes = JSON.stringify((await get(c.s, '/v1/notifications').expect(200)).body);
    expect(notes).toContain('site.message');
    expect(notes).not.toContain(msg.email);
    await send(c.s, 'patch', `/v1/site/messages/${row.id}`, { isDone: true }).expect(200);
    await send(c.s, 'delete', `/v1/site/messages/${row.id}`).expect(204);
    await post().expect(201);
    await post().expect(201);
    await post().expect(201);
    await post().expect(429);
    await send(c.s, 'put', '/v1/site', siteBody(c.slug, { contactForm: false })).expect(200);
    app.get(RateLimiter).clear();
    await post().expect(404);
  });
});

describe('shop', () => {
  it('charges no VAT on delivery when the company has no VAT number', async () => {
    const o = await ownerOf('owner@unregistered.example.com', 'Unregistered Co');
    for (const [code, rate, category] of [
      ['S15', '15', 'S'],
      ['O0', '0', 'O'],
    ] as const) {
      await send(o.s, 'post', '/v1/sales/tax-codes', {
        code,
        nameAr: code,
        nameEn: code,
        rate,
        category,
      }).expect(201);
    }
    const branch = ((await get(o.s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
    const warehouse = (
      await send(o.s, 'post', '/v1/inventory/warehouses', {
        branchId: branch,
        code: 'MAIN',
        nameAr: 'الرئيسي',
        nameEn: 'Main',
      }).expect(201)
    ).body.id as string;
    await send(o.s, 'put', '/v1/shop/settings', {
      isOpen: false,
      warehouseId: warehouse,
      cod: true,
      bankTransfer: false,
      bankDetails: null,
      minOrder: null,
      note: null,
    }).expect(200);
    await send(o.s, 'post', '/v1/shop/delivery-methods', {
      name: 'توصيل',
      kind: 'delivery',
      fee: '20',
    }).expect(201);
    const { methods } = (await get(o.s, '/v1/shop/settings').expect(200)).body;
    expect(Number(methods[0].feeWithTax)).toBe(20);
    await send(o.s, 'patch', '/v1/company', { vatNumber: '300000000000003' }).expect(200);
    const after = (await get(o.s, '/v1/shop/settings').expect(200)).body.methods;
    expect(Number(after[0].feeWithTax)).toBe(23);
  });

  it('keeps one company out of another', async () => {
    const a = await shop();
    const b = await shop();
    const image = await upload(a, PNG);
    await send(a.s, 'patch', `/v1/shop/products/${a.a}`, { imageIds: [image] }).expect(200);
    const placed = (await place(a).expect(201)).body;
    const order = await orderId(a, placed.number);

    await get(b.s, `/v1/shop/images/${image}`).expect(404);
    await get(b.s, `/v1/site/images/${image}`).expect(404);
    await anon().get(`${b.base}/images/${image}`).expect(404);
    expect(
      (await send(b.s, 'patch', `/v1/shop/products/${b.a}`, { imageIds: [image] })).body.code,
    ).toBe('IMAGE_NOT_FOUND');
    expect(
      (await send(b.s, 'put', '/v1/site', siteBody(b.slug, { logoId: image }))).body.code,
    ).toBe('IMAGE_NOT_FOUND');
    await send(b.s, 'patch', `/v1/shop/products/${a.a}`, { title: 'x' }).expect(404);
    await send(b.s, 'post', '/v1/shop/products', { itemIds: [a.itemA] }).expect(400);
    await get(b.s, `/v1/shop/orders/${order}`).expect(404);
    await send(b.s, 'post', `/v1/shop/orders/${order}/accept`, {}).expect(404);
    expect((await get(b.s, '/v1/shop/orders').expect(200)).body.rows).toEqual([]);
    await anon().get(`${b.base}/products/${a.a}`).expect(404);
    const listed = (await anon().get(`${b.base}/products`).expect(200)).body.rows;
    expect(listed.map((p: { id: string }) => p.id).sort()).toEqual([b.a, b.b].sort());
    const cart = await anon()
      .post(`${b.base}/cart`)
      .send({ lines: [{ productId: a.a, qty: 1 }] })
      .expect(200);
    expect(cart.body.lines[0].problem).toBe('GONE');
  });

  it('publishes only complete products and shows prices with tax', async () => {
    const c = await shop();
    const res = await send(c.s, 'patch', `/v1/shop/products/${c.c}`, { isPublished: true });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'PRODUCT_NOT_READY', problem: 'NO_PRICE' });

    const list = (await anon().get(`${c.base}/products?sort=price_desc`).expect(200)).body;
    expect(list.total).toBe(2);
    expect(list.rows.map((p: { price: string }) => p.price)).toEqual(['11.50', '3.83']);
    expect(list.rows[0].stock).toBe('in');
    expect(JSON.stringify(list)).not.toContain('"sku"');
    const detail = (await anon().get(`${c.base}/products/${c.a}`).expect(200)).body;
    expect(detail.left).toBeNull();

    const items = (await get(c.s, '/v1/shop/items').expect(200)).body;
    expect(items).toEqual([]);
    const checkout = (await anon().get(`${c.base}/checkout`).expect(200)).body;
    expect(checkout.methods.map((m: { feeWithTax: string }) => m.feeWithTax)).toEqual([
      '23.00',
      '0.00',
    ]);
    expect(JSON.stringify(checkout)).not.toContain('IBAN');
  });

  it('prices the cart with the delivery fee, free delivery and the minimum', async () => {
    const c = await shop();
    const cart = async (qty: number, more: object = {}) =>
      (
        await anon()
          .post(`${c.base}/cart`)
          .send({ lines: [{ productId: c.a, qty }], deliveryMethodId: c.delivery, ...more })
          .expect(200)
      ).body;
    expect(await cart(3)).toMatchObject({
      goods: '34.50',
      delivery: '23.00',
      tax: '7.50',
      total: '57.50',
      belowMinimum: false,
    });
    expect(await cart(9)).toMatchObject({ goods: '103.50', delivery: '0.00', total: '103.50' });
    expect((await cart(20)).lines[0]).toMatchObject({ problem: 'SHORT' });
    expect((await cart(20)).lines[0].left).toBeUndefined();
    await anon()
      .post(`${c.base}/cart`)
      .send({
        lines: [
          { productId: c.a, qty: 1 },
          { productId: c.a, qty: 1 },
        ],
      })
      .expect(400);

    await send(c.s, 'put', '/v1/shop/settings', { ...c.settings, minOrder: '50' }).expect(200);
    expect((await cart(3)).belowMinimum).toBe(true);
    expect((await place(c).expect(409)).body.code).toBe('BELOW_MINIMUM');
  });

  it('stores an order once, checks the price and the stock, and tells nothing personal', async () => {
    const c = await shop();
    expect((await place(c, { expectedTotal: '1.00' }).expect(409)).body).toEqual({
      code: 'PRICE_CHANGED',
      total: '57.50',
    });
    const short = await place(c, { lines: [{ productId: c.a, qty: 11 }] }).expect(409);
    expect(short.body.code).toBe('CART_CHANGED');
    expect(short.body.lines[0].problem).toBe('SHORT');
    expect((await place(c, { city: null }).expect(400)).body.code).toBe('ADDRESS_NEEDED');
    await place(c, { website: 'http://spam' }).expect(201);
    expect((await get(c.s, '/v1/shop/orders').expect(200)).body.rows).toEqual([]);

    const key = randomUUID();
    const first = (await place(c, { key, paymentMethod: 'bank_transfer' }).expect(201)).body;
    expect(first).toEqual({ number: 1, total: '57.50' });
    const again = await place(c, { key, paymentMethod: 'bank_transfer' }).expect(201);
    expect(again.body).toEqual(first);
    expect((await get(c.s, '/v1/shop/orders').expect(200)).body.counts.new).toBe(1);

    const track = (await anon().get(`${c.base}/orders/${key}`).expect(200)).body;
    expect(track).toMatchObject({ number: 1, status: 'new', bankDetails: 'IBAN SA00 0000' });
    const text = JSON.stringify(track);
    for (const secret of ['سارة', '123 4567', 'الرياض', 'شارع', c.o.companyId]) {
      expect(text).not.toContain(secret);
    }
    await anon().get(`${c.base}/orders/${randomUUID()}`).expect(404);

    await send(c.s, 'put', '/v1/shop/settings', { ...c.settings, cod: false }).expect(200);
    expect((await place(c).expect(400)).body.code).toBe('PAYMENT_METHOD_OFF');
  });

  it('accepts, reserves, invoices and keeps availability right', async () => {
    const c = await shop();
    const number = (await place(c, { email: 'sara@example.com' }).expect(201)).body.number;
    const id = await orderId(c, number);
    expect(await available(c)).toBe('10.0000');
    const before = (await get(c.s, `/v1/shop/orders/${id}`).expect(200)).body;
    expect(before.matches).toEqual([]);
    expect(before).not.toHaveProperty('keyHash');
    expect(before).not.toHaveProperty('tenantId');

    const accepted = (await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200)).body;
    expect(accepted.salesOrderStatus).toBe('confirmed');
    const sales = (await get(c.s, `/v1/sales/orders/${accepted.salesOrderId}`).expect(200)).body;
    expect(sales.total).toBe('57.5');
    const after = (await get(c.s, `/v1/shop/orders/${id}`).expect(200)).body;
    expect(after.total).toBe('57.5');
    expect(after.customer.code).toBe('WEB-000001');
    expect(await available(c)).toBe('7.0000');
    const again = await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {});
    expect(again.body.code).toBe('ORDER_NOT_NEW');

    const invoiced = await send(c.s, 'post', `/v1/shop/orders/${id}/invoice`).expect(201);
    expect(await available(c)).toBe('7.0000');
    await send(c.s, 'post', `/v1/sales/invoices/${invoiced.body.invoiceId}/post`).expect(200);
    expect(await available(c)).toBe('7.0000');
    const cancel = await send(c.s, 'post', `/v1/shop/orders/${id}/cancel`, { reason: 'x' });
    expect(cancel.body.code).toBe('ORDER_ALREADY_INVOICED');
    await send(c.s, 'post', `/v1/shop/orders/${id}/ship`).expect(200);
    await send(c.s, 'post', `/v1/shop/orders/${id}/deliver`).expect(200);
    const late = await send(c.s, 'post', `/v1/shop/orders/${id}/cancel`, { reason: 'x' });
    expect(late.body.code).toBe('WRONG_STATUS');

    // The same buyer again: matched to the customer made for the first order.
    const second = (await place(c).expect(201)).body.number;
    const id2 = await orderId(c, second);
    const view = (await get(c.s, `/v1/shop/orders/${id2}`).expect(200)).body;
    expect(view.matches.map((m: { code: string }) => m.code)).toEqual(['WEB-000001']);
    const ok = await send(c.s, 'post', `/v1/shop/orders/${id2}/accept`, {
      customerId: view.matches[0].id,
    }).expect(200);
    expect(await available(c)).toBe('4.0000');
    const low = (await anon().get(`${c.base}/products/${c.a}`).expect(200)).body;
    expect(low).toMatchObject({ stock: 'low', left: 4 });
    const customers = (await get(c.s, '/v1/sales/customers').expect(200)).body;
    expect(customers).toHaveLength(1);

    await send(c.s, 'post', `/v1/shop/orders/${id2}/cancel`, { reason: 'نفد' }).expect(200);
    expect(await available(c)).toBe('7.0000');
    const so = await get(c.s, `/v1/sales/orders/${ok.body.salesOrderId}`).expect(200);
    expect(so.body.status).toBe('cancelled');

    await send(c.s, 'post', '/v1/shop/orders/' + id + '/accept', {}).expect(409);
  });

  it('cancels an order whose invoice was thrown away, and marks OUT', async () => {
    const c = await shop();
    const all = { lines: [{ productId: c.a, qty: 10 }], expectedTotal: '115.00' };
    const id = await orderId(c, (await place(c, all).expect(201)).body.number);
    const accepted = (await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200)).body;
    expect((await place(c).expect(409)).body.lines[0].problem).toBe('OUT');
    const inv = await send(c.s, 'post', `/v1/shop/orders/${id}/invoice`).expect(201);
    await send(c.s, 'delete', `/v1/sales/invoices/${inv.body.invoiceId}`).expect(204);
    await send(c.s, 'post', `/v1/shop/orders/${id}/cancel`, {}).expect(200);
    const so = await get(c.s, `/v1/sales/orders/${accepted.salesOrderId}`).expect(200);
    expect(so.body.status).toBe('cancelled');
    expect(await available(c)).toBe('10.0000');
  });

  it('groups variants into one product, each with its own stock', async () => {
    const c = await shop();
    await send(c.s, 'patch', `/v1/shop/products/${c.b}`, {
      parentId: c.a,
      variantLabel: 'أحمر',
    }).expect(200);
    await send(c.s, 'patch', `/v1/shop/products/${c.a}`, { parentId: c.b }).expect(400);
    const list = (await anon().get(`${c.base}/products`).expect(200)).body;
    expect(list).toMatchObject({ total: 1, rows: [{ id: c.a, hasVariants: true }] });
    const one = (await anon().get(`${c.base}/products/${c.a}`).expect(200)).body;
    expect(one.variants.map((v: { id: string }) => v.id)).toEqual([c.a, c.b]);
    const cart = await anon()
      .post(`${c.base}/cart`)
      .send({ lines: [{ productId: c.b, qty: 1 }] })
      .expect(200);
    expect(cart.body.lines[0].name).toBe('صنف A - أحمر');
  });

  it('takes a company offer off the shop line, apart from the coupon, to the invoice', async () => {
    const c = await shop();
    await send(c.s, 'post', '/v1/sales/offers', {
      itemId: c.itemA,
      name: 'تخفيض',
      kind: 'percent',
      percent: '10',
      minQty: '2',
      startsOn: `${YEAR}-01-01`,
    }).expect(201);
    await send(c.s, 'post', '/v1/shop/coupons', {
      code: 'ten1',
      kind: 'amount',
      value: '10',
    }).expect(201);
    const front = (await anon().get(`${c.base}/products/${c.a}`).expect(200)).body;
    expect(front.offer).toBe('تخفيض');
    // One unit is under the offer's minimum; three get 3.00 off before tax.
    const one = await anon()
      .post(`${c.base}/cart`)
      .send({ lines: [{ productId: c.a, qty: 1 }] })
      .expect(200);
    expect(one.body.lines[0]).not.toHaveProperty('offer');
    const cart = await anon()
      .post(`${c.base}/cart`)
      .send({ lines: [{ productId: c.a, qty: 3 }], deliveryMethodId: c.pickup, coupon: 'ten1' })
      .expect(200);
    expect(cart.body.lines[0]).toMatchObject({
      offer: 'تخفيض',
      total: '31.05',
      fullTotal: '34.50',
    });
    // 30 less the offer's 3 and the coupon's 10, plus tax.
    expect(cart.body).toMatchObject({ total: '19.55', fullGoods: '31.05', couponOff: '11.50' });
    const body = orderBody(c, {
      deliveryMethodId: c.pickup,
      coupon: 'ten1',
      expectedTotal: '19.55',
    });
    const bought = await anon().post(`${c.base}/orders`).send(body).expect(201);
    const tracked = await anon().get(`${c.base}/orders/${body.key}`).expect(200);
    expect(tracked.body).toMatchObject({ total: '19.55', couponOff: '11.50' });
    const id = await orderId(c, bought.body.number);
    await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200);
    const made = await send(c.s, 'post', `/v1/shop/orders/${id}/invoice`).expect(201);
    const doc = await get(c.s, `/v1/sales/invoices/${made.body.invoiceId}`).expect(200);
    expect(Number(doc.body.total)).toBe(19.55);
  });

  it('spreads a coupon before tax, spends its uses once and uses the shop price list', async () => {
    const c = await shop();
    const coupon = { code: 'eid10', kind: 'amount', value: '10', maxUses: 1 };
    await send(c.s, 'post', '/v1/shop/coupons', coupon).expect(201);
    // 3 × 10 = 30, less 10, plus tax: 23; delivery 20 + 15%: 23.
    const cart = await anon()
      .post(`${c.base}/cart`)
      .send({ lines: [{ productId: c.a, qty: 3 }], deliveryMethodId: c.delivery, coupon: 'EID10' })
      .expect(200);
    expect(cart.body).toMatchObject({ discount: '10.00', total: '46.00', couponProblem: null });
    // What the buyer sees adds up with the tax in: 34.50 of goods, 11.50 off, 23 delivery.
    expect(cart.body).toMatchObject({ fullGoods: '34.50', couponOff: '11.50' });
    const bought = await place(c, { coupon: 'eid10', expectedTotal: '46.00' }).expect(201);
    const spent = await place(c, { coupon: 'eid10', expectedTotal: '46.00' }).expect(409);
    expect(spent.body).toMatchObject({ code: 'COUPON_NOT_USABLE', problem: 'USED_UP' });

    const id = await orderId(c, bought.body.number);
    await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200);
    await send(c.s, 'post', `/v1/shop/orders/${id}/cancel`, {}).expect(200);
    await place(c, { coupon: 'eid10', expectedTotal: '46.00' }).expect(201);

    const listId = (await send(c.s, 'post', '/v1/sales/price-lists', { name: 'Web' }).expect(201))
      .body.id;
    await send(c.s, 'post', `/v1/sales/price-lists/${listId}/import`, {
      rows: [{ row: 1, sku: 'A', unitPrice: '8' }],
    }).expect(200);
    await send(c.s, 'put', '/v1/shop/settings', { ...c.settings, priceListId: listId }).expect(200);
    const one = (await anon().get(`${c.base}/products/${c.a}`).expect(200)).body;
    expect(one.price).toBe('9.20');
    // A nought in the list is a gap: the item's own 10 stands.
    await send(c.s, 'put', `/v1/sales/price-lists/${listId}/items/${c.itemA}`, {
      unitPrice: '0',
    }).expect(200);
    const own = (await anon().get(`${c.base}/products/${c.a}`).expect(200)).body;
    expect(own.price).toBe('11.50');
  });

  it('charges a price typed with the tax inside from the cart to the invoice', async () => {
    const c = await shop();
    const price = (id: string, salePriceGross: string) =>
      send(c.s, 'patch', `/v1/inventory/items/${id}`, { salePriceGross }).expect(200);
    await price(c.itemA, '10');
    // Six orders of three: more than is on the shelf.
    await send(c.s, 'patch', `/v1/shop/products/${c.a}`, { madeToOrder: true }).expect(200);
    const coupon = (code: string, kind: string, value: string) =>
      send(c.s, 'post', '/v1/shop/coupons', { code, kind, value }).expect(201);
    await coupon('ten1', 'amount', '10');
    await coupon('pct1', 'percent', '10');
    const lines = [
      { productId: c.a, qty: 3 },
      { productId: c.b, qty: 1 },
    ];
    const buy = async (code: string | undefined, total: string, discountTax: string) => {
      const cart = await anon()
        .post(`${c.base}/cart`)
        .send({ lines, ...(code ? { coupon: code } : {}) })
        .expect(200);
      expect(cart.body).toMatchObject({ total, discountTax });
      const body = orderBody(c, {
        lines,
        deliveryMethodId: c.pickup,
        expectedTotal: total,
        ...(code ? { coupon: code } : {}),
      });
      const bought = await anon().post(`${c.base}/orders`).send(body).expect(201);
      const tracked = await anon().get(`${c.base}/orders/${body.key}`).expect(200);
      expect(tracked.body).toMatchObject({ total, discountTax });
      const listed = (tracked.body.lines as { fullTotal: string }[]).reduce(
        (sum, l) => sum + Number(l.fullTotal),
        0,
      );
      expect((listed - Number(tracked.body.couponOff)).toFixed(2)).toBe(total);
      const id = await orderId(c, bought.body.number);
      await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200);
      const { body: order } = await get(c.s, `/v1/shop/orders/${id}`).expect(200);
      expect(order.discountTax).toBe(discountTax);
      const sales = await get(c.s, `/v1/sales/orders/${order.salesOrder.id}`).expect(200);
      expect(Number(sales.body.total)).toBe(Number(total));
      const made = await send(c.s, 'post', `/v1/shop/orders/${id}/invoice`).expect(201);
      const doc = await get(c.s, `/v1/sales/invoices/${made.body.invoiceId}`).expect(200);
      expect(Number(doc.body.total)).toBe(Number(total));
      return order;
    };

    // Mixed: 30.00 with the tax inside and 3.33 before it.
    await buy('ten1', '23.68', 'mixed');
    await buy('pct1', '30.45', 'mixed');
    await price(c.itemB, '5');
    const listed = await anon().get(`${c.base}/products/${c.a}`).expect(200);
    expect(listed.body.price).toBe('10.00');
    const order = await buy(undefined, '35.00', 'inside');
    expect(order.lines[0]).toMatchObject({ grossUnitPrice: '10', grossDiscount: '0' });
    await buy('ten1', '25.00', 'inside');

    const list = (await send(c.s, 'post', '/v1/sales/price-lists', { name: 'Web' }).expect(201))
      .body.id;
    await send(c.s, 'put', `/v1/sales/price-lists/${list}/items/${c.itemA}`, {
      unitPriceGross: '8',
    }).expect(200);
    await send(c.s, 'put', '/v1/shop/settings', { ...c.settings, priceListId: list }).expect(200);
    expect((await anon().get(`${c.base}/products/${c.a}`).expect(200)).body.price).toBe('8.00');
    const admin = (await get(c.s, '/v1/shop/products').expect(200)).body.rows;
    expect(admin.find((r: { id: string }) => r.id === c.a)).toMatchObject({
      salePriceGross: '10',
      priceWithTax: '8.00',
    });
    await buy('pct1', '26.10', 'inside');
  });

  it('charges a delivery fee typed with the tax inside exactly, and leaves older fees alone', async () => {
    const c = await shop();
    const inside = (
      await send(c.s, 'post', '/v1/shop/delivery-methods', {
        name: 'سريع',
        kind: 'delivery',
        fee: '20',
        feeIncludesTax: true,
      }).expect(201)
    ).body.id as string;
    const { body: read } = await get(c.s, '/v1/shop/settings').expect(200);
    const of = (id: string) => read.methods.find((m: { id: string }) => m.id === id);
    expect(of(inside)).toMatchObject({ feeIncludesTax: true, feeWithTax: '20.00' });
    // One added without saying: before tax, as before.
    expect(of(c.delivery)).toMatchObject({ feeIncludesTax: false, feeWithTax: '23.00' });

    const lines = [{ productId: c.a, qty: 3 }];
    const cart = await anon()
      .post(`${c.base}/cart`)
      .send({ lines, deliveryMethodId: inside })
      .expect(200);
    expect(cart.body).toMatchObject({ delivery: '20.00', total: '54.50', tax: '7.11' });
    const body = orderBody(c, { lines, deliveryMethodId: inside, expectedTotal: '54.50' });
    const bought = await anon().post(`${c.base}/orders`).send(body).expect(201);
    const id = await orderId(c, bought.body.number);
    await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200);
    const made = await send(c.s, 'post', `/v1/shop/orders/${id}/invoice`).expect(201);
    const doc = await get(c.s, `/v1/sales/invoices/${made.body.invoiceId}`).expect(200);
    expect(Number(doc.body.total)).toBe(54.5);
  });

  it('refuses short coupon codes and stops an address that guesses codes', async () => {
    const c = await shop();
    const coupon = { kind: 'amount', value: '1' };
    await send(c.s, 'post', '/v1/shop/coupons', { ...coupon, code: 'abc' }).expect(400);
    await send(c.s, 'post', '/v1/shop/coupons', { ...coupon, code: 'abcd' }).expect(201);
    const cart = (code?: string) =>
      anon()
        .post(`${c.base}/cart`)
        .send({ lines: [{ productId: c.a, qty: 1 }], ...(code ? { coupon: code } : {}) });
    for (let i = 0; i < 10; i += 1) {
      expect((await cart(`no-${i}`).expect(200)).body.couponProblem).toBe('INVALID');
    }
    await cart('wrong').expect(429);
    // The right code gets no answer either, or the guessing would still work.
    await cart('abcd').expect(429);
    await place(c, { coupon: 'abcd', expectedTotal: '1' }).expect(429);
    await cart().expect(200);
  });

  it('checks permissions and notifies whoever handles orders', async () => {
    const c = await shop();
    const viewer = await member(c.o, `viewer${seq}@shop.example.com`, ['shop.orders.view']);
    const clerk = await member(c.o, `clerk${seq}@shop.example.com`, [
      'shop.orders.view',
      'shop.orders.manage',
    ]);
    const number = (await place(c).expect(201)).body.number;
    const id = await orderId(c, number);
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'سارة',
      nameEn: 'Sara',
      phone: '0501234567',
    }).expect(201);
    expect((await get(clerk, `/v1/shop/orders/${id}`).expect(200)).body.matches).toHaveLength(1);
    const seen = await get(viewer, `/v1/shop/orders/${id}`).expect(200);
    expect(seen.body.matches).toEqual([]);
    await send(viewer, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(403);
    await send(viewer, 'put', '/v1/shop/settings', c.settings).expect(403);
    await get(viewer, '/v1/site').expect(403);
    await send(clerk, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200);
    const noInvoice = await send(clerk, 'post', `/v1/shop/orders/${id}/invoice`).expect(403);
    expect(noInvoice.body.permission).toBe('sales.invoices.create');

    for (const who of [c.s, clerk]) {
      const notes = JSON.stringify((await get(who, '/v1/notifications').expect(200)).body);
      expect(notes).toContain(`/shop/orders/${id}`);
      expect(notes).not.toContain('سارة');
    }
    const none = JSON.stringify((await get(viewer, '/v1/notifications').expect(200)).body);
    expect(none).not.toContain('shop.order');
  });

  it('numbers concurrent orders apart and limits how many one address sends', async () => {
    const c = await shop();
    const one = { lines: [{ productId: c.a, qty: 1 }], expectedTotal: '34.50' };
    const results = await Promise.all(Array.from({ length: 6 }, () => place(c, one)));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(results.map((r) => r.body.number).sort()).toEqual([1, 2, 3, 4, 5, 6]);
    for (let i = 0; i < 4; i++) await place(c, one).expect(201);
    // Refused tries count too.
    for (let i = 0; i < 20; i++) await place(c, { ...one, expectedTotal: '1' }).expect(409);
    await place(c, one).expect(429);
    const page = (await get(c.s, '/v1/shop/orders?limit=4').expect(200)).body;
    expect(page.rows).toHaveLength(4);
    const rest = (await get(c.s, `/v1/shop/orders?before=${page.next}`).expect(200)).body;
    expect(rest.rows).toHaveLength(6);
    expect(rest.next).toBeNull();
  });

  it('guards delivery methods, categories and opening', async () => {
    const c = await shop();
    await send(c.s, 'delete', `/v1/shop/delivery-methods/${c.pickup}`).expect(204);
    const last = await send(c.s, 'patch', `/v1/shop/delivery-methods/${c.delivery}`, {
      isActive: false,
    });
    expect(last.body.code).toBe('DELIVERY_METHOD_NEEDED');
    const cat = await send(c.s, 'post', '/v1/shop/categories', { name: 'عام' }).expect(201);
    const dup = await send(c.s, 'post', '/v1/shop/categories', { name: 'عام' });
    expect(dup.body.code).toBe('CATEGORY_NAME_TAKEN');
    await send(c.s, 'patch', `/v1/shop/products/${c.a}`, { categoryId: cat.body.id }).expect(200);
    const used = await send(c.s, 'delete', `/v1/shop/categories/${cat.body.id}`);
    expect(used.body.code).toBe('CATEGORY_IN_USE');
    const items = (await get(c.s, '/v1/inventory/items').expect(200)).body as { sku: string }[];
    expect(items.filter((i) => i.sku === 'DELIVERY')).toHaveLength(1);
  });

  it('waits for approval of the sales order when a policy asks for it', async () => {
    const c = await shop();
    const role = await send(c.s, 'post', '/v1/roles', {
      key: 'approver',
      nameAr: 'معتمد',
      nameEn: 'Approver',
      permissions: [],
    }).expect(201);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'sales.order',
      name: 'All orders',
      levels: [{ approverType: 'role', approverId: role.body.id }],
    }).expect(201);
    const id = await orderId(c, (await place(c).expect(201)).body.number);
    const accepted = await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(200);
    expect(accepted.body.salesOrderStatus).toBe('pending_approval');
    // Held for the buyer while the approver decides.
    expect(await available(c)).toBe('7.0000');
    const cancel = await send(c.s, 'post', `/v1/shop/orders/${id}/cancel`, {}).expect(409);
    expect(cancel.body.code).toBe('SALES_ORDER_PENDING');
    await send(c.s, 'post', `/v1/shop/orders/${id}/invoice`).expect(409);
  });

  it('refuses to accept at another total than the buyer agreed to', async () => {
    const c = await shop();
    const id = await orderId(c, (await place(c).expect(201)).body.number);
    await asMigrator(
      c.o.companyId,
      `UPDATE shop_orders SET total = total + 1 WHERE tenant_id = $1::uuid`,
    );
    const res = await send(c.s, 'post', `/v1/shop/orders/${id}/accept`, {}).expect(409);
    expect(res.body.code).toBe('ORDER_TOTAL_CHANGED');
    // Nothing is left behind.
    expect((await get(c.s, '/v1/sales/orders').expect(200)).body).toEqual([]);
    expect((await get(c.s, '/v1/sales/customers').expect(200)).body).toEqual([]);
  });

  it('lets buyers follow their orders after the shop closes', async () => {
    const c = await shop();
    const key = randomUUID();
    await place(c, { key }).expect(201);
    await send(c.s, 'put', '/v1/shop/settings', { ...c.settings, isOpen: false }).expect(200);
    await place(c).expect(404);
    expect((await anon().get(`${c.base}/orders/${key}`).expect(200)).body.status).toBe('new');
  });
});
