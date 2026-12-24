import 'reflect-metadata';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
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

interface Co {
  o: Awaited<ReturnType<typeof ownerOf>>;
  acc: Record<string, string>;
  expense: string;
  branch: string;
  wh: string;
  itemA: string;
  itemB: string;
}

let seq = 0;
async function company(): Promise<Co> {
  seq += 1;
  const o = await ownerOf(`inv${seq}@example.com`, `Stock Co ${seq}`);
  await send(o.s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(o.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const expense = accounts.find((a) => a.type === 'expense' && a.isPostable && !a.controlKind)!.id;
  const branch = ((await get(o.s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const wh = (
    await send(o.s, 'post', '/v1/inventory/warehouses', {
      branchId: branch,
      code: 'MAIN',
      nameAr: 'الرئيسي',
      nameEn: 'Main',
    }).expect(201)
  ).body.id as string;
  const mk = async (sku: string) =>
    (
      await send(o.s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
      }).expect(201)
    ).body.id as string;
  return { o, acc, expense, branch, wh, itemA: await mk('A'), itemB: await mk('B') };
}

describe('pos catalogue', () => {
  it('lists only items that have a price and a tax code', async () => {
    const c = await company();
    const tax = (
      await send(c.o.s, 'post', '/v1/sales/tax-codes', {
        code: 'VAT15',
        nameAr: 'ضريبة',
        nameEn: 'VAT',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    await send(c.o.s, 'patch', `/v1/inventory/items/${c.itemA}`, {
      salePrice: '12.5',
      saleTaxCodeId: tax,
    }).expect(200);
    await send(c.o.s, 'patch', `/v1/inventory/items/${c.itemB}`, {
      saleTaxCodeId: '7c1f0a52-6c1e-4f0a-9d2b-1a7c5e8f4b10',
    }).expect(400);
    const res = await get(c.o.s, '/v1/pos/catalog').expect(200);
    expect(res.body).toMatchObject([
      { id: c.itemA, unitPrice: '12.5', taxCodeId: tax, taxRate: '15' },
    ]);
    expect(res.body).toHaveLength(1);
  });

  async function priced() {
    const c = await company();
    const code = async (name: string, rate: string) =>
      (
        await send(c.o.s, 'post', '/v1/sales/tax-codes', {
          code: name,
          nameAr: name,
          nameEn: name,
          rate,
          category: 'S',
        }).expect(201)
      ).body.id as string;
    const patch = (body: object, status = 200) =>
      send(c.o.s, 'patch', `/v1/inventory/items/${c.itemA}`, body).expect(status);
    const item = async () =>
      (
        (await get(c.o.s, '/v1/inventory/items').expect(200)).body as {
          id: string;
          salePrice: string | null;
          salePriceGross: string | null;
        }[]
      ).find((i) => i.id === c.itemA)!;
    return { ...c, vat: await code('VAT15', '15'), low: await code('VAT5', '5'), patch, item };
  }

  it('derives the price before tax from a price typed with the tax inside', async () => {
    const c = await priced();
    const prices = async () => {
      const { salePrice, salePriceGross } = await c.item();
      return [salePrice, salePriceGross];
    };
    await c.patch({ salePriceGross: '10' });
    expect(await prices()).toEqual(['10', '10']);
    await c.patch({ saleTaxCodeId: c.vat });
    expect(await prices()).toEqual(['8.695652', '10']);
    await c.patch({ salePriceGross: '46', saleTaxCodeId: c.low });
    expect(await prices()).toEqual(['43.809524', '46']);
    await c.patch({ saleTaxCodeId: null });
    expect(await prices()).toEqual(['46', '46']);
    await c.patch({ saleTaxCodeId: c.vat });
    await c.patch({ nameAr: 'اسم' });
    expect(await prices()).toEqual(['40', '46']);
    // A price before tax takes over, and so does removing the price.
    await c.patch({ salePrice: '7' });
    expect(await prices()).toEqual(['7', null]);
    await c.patch({ salePriceGross: '46' });
    await c.patch({ salePriceGross: null });
    expect(await prices()).toEqual(['40', null]);
    await c.patch({ salePriceGross: '46' });
    await c.patch({ salePrice: null });
    expect(await prices()).toEqual([null, null]);
    const both = await c.patch({ salePrice: '1', salePriceGross: '2' }, 400);
    expect(both.body.code).toBe('PRICE_AMBIGUOUS');
  });

  it('creates an item priced with the tax inside', async () => {
    const c = await priced();
    const create = (sku: string, more: object) =>
      send(c.o.s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        saleTaxCodeId: c.vat,
        ...more,
      });
    await create('G', { salePriceGross: '10' }).expect(201);
    const both = await create('H', { salePrice: '1', salePriceGross: '2' }).expect(400);
    expect(both.body.code).toBe('PRICE_AMBIGUOUS');
    const res = await get(c.o.s, '/v1/inventory/items?q=G').expect(200);
    expect(res.body).toMatchObject([{ salePrice: '8.695652', salePriceGross: '10' }]);
  });

  it('gives the till the price with tax, unless its price comes from a price list', async () => {
    const c = await priced();
    await c.patch({ salePriceGross: '10', saleTaxCodeId: c.vat });
    await send(c.o.s, 'patch', `/v1/inventory/items/${c.itemB}`, {
      salePrice: '4',
      saleTaxCodeId: c.vat,
    }).expect(200);
    const res = await get(c.o.s, '/v1/pos/catalog').expect(200);
    expect(res.body).toMatchObject([
      { id: c.itemA, unitPrice: '8.695652', priceWithTax: '10' },
      { id: c.itemB, unitPrice: '4' },
    ]);
    expect(res.body[1]).not.toHaveProperty('priceWithTax');

    const walkIn = (
      await send(c.o.s, 'post', '/v1/sales/customers', {
        code: 'CASH',
        nameAr: 'نقدي',
        nameEn: 'Cash',
      }).expect(201)
    ).body.id as string;
    const device = (
      await send(c.o.s, 'post', '/v1/pos/devices', {
        code: 'T1',
        name: 'Till 1',
        warehouseId: c.wh,
        cashAccountId: c.acc['1101'],
        customerId: walkIn,
        publicKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
          .publicKey.export({ type: 'spki', format: 'der' })
          .toString('base64'),
      }).expect(201)
    ).body.id as string;
    const list = (await send(c.o.s, 'post', '/v1/sales/price-lists', { name: 'كاشير' }).expect(201))
      .body.id as string;
    await send(c.o.s, 'put', `/v1/sales/price-lists/${list}/items/${c.itemA}`, {
      unitPrice: '8',
    }).expect(200);
    await send(c.o.s, 'patch', `/v1/sales/customers/${walkIn}`, { priceListId: list }).expect(200);
    const listed = await get(c.o.s, `/v1/pos/catalog?deviceId=${device}`).expect(200);
    expect(listed.body[0]).toMatchObject({ id: c.itemA, unitPrice: '8' });
    expect(listed.body[0]).not.toHaveProperty('priceWithTax');
    // A list price typed with the tax inside is announced as such.
    await send(c.o.s, 'put', `/v1/sales/price-lists/${list}/items/${c.itemA}`, {
      unitPriceGross: '9',
    }).expect(200);
    const inside = await get(c.o.s, `/v1/pos/catalog?deviceId=${device}`).expect(200);
    expect(inside.body[0]).toMatchObject({ unitPrice: '7.826087', priceWithTax: '9' });
  });
});
