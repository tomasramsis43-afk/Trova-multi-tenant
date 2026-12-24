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

let seq = 0;
async function company() {
  seq += 1;
  const o = await ownerOf(`imp${seq}@example.com`, `Import Co ${seq}`);
  await send(o.s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const list = (await get(o.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
  }[];
  const acc = Object.fromEntries(list.map((a) => [a.code, a.id]));
  const branch = ((await get(o.s, '/v1/branches').expect(200)).body as { id: string }[])[0]!.id;
  const warehouse = (code: string) =>
    send(o.s, 'post', '/v1/inventory/warehouses', {
      branchId: branch,
      code,
      nameAr: code,
      nameEn: code,
    }).expect(201);
  await warehouse('MAIN');
  return { ...o, acc, warehouse };
}

type Values = Record<string, string | undefined>;
const rows = (...list: Values[]) => list.map((values, i) => ({ row: i + 2, values }));
const run = (s: Sess, kind: string, list: Values[], over: object = {}) =>
  send(s, 'post', `/v1/imports/${kind}`, { dryRun: false, rows: rows(...list), ...over });
const errorsOf = (res: request.Response) =>
  (res.body.errors as { row: number; field: string; code: string }[]).map(
    (e) => `${e.row} ${e.field} ${e.code}`,
  );

describe('customers and suppliers', () => {
  it('checks without writing, then writes everything', async () => {
    const c = await company();
    const list = [
      { code: 'C1', nameAr: 'شركة النور', phone: '٠٥٠١٢٣٤٥٦٧', creditLimit: '12,500.50' },
      { nameAr: 'مؤسسة  بلا رمز', paymentTermsDays: '30' },
    ];
    const dry = await run(c.s, 'customers', list, { dryRun: true }).expect(200);
    expect(dry.body).toMatchObject({ total: 2, ready: 2, errorCount: 0 });
    expect((await get(c.s, '/v1/sales/customers').expect(200)).body).toHaveLength(0);

    await run(c.s, 'customers', list, { fileName: 'عملاء.xlsx' }).expect(200);
    const saved = (await get(c.s, '/v1/sales/customers').expect(200)).body;
    expect(saved).toMatchObject([
      { code: 'C-00001', nameAr: 'مؤسسة بلا رمز', nameEn: 'مؤسسة بلا رمز', paymentTermsDays: 30 },
      { code: 'C1', phone: '0501234567', creditLimit: '12500.5' },
    ]);
    const audit = (await get(c.s, '/v1/audit-log').expect(200)).body;
    expect(JSON.stringify(audit)).toContain('import.customers');
  });

  it('refuses the whole file when one row is wrong, and says where', async () => {
    const c = await company();
    const res = await run(c.s, 'customers', [
      { code: 'A', nameAr: 'سليم' },
      { code: 'B', nameAr: '', email: 'x' },
      { code: 'A', nameAr: 'مكرر' },
      { code: 'رمز', nameAr: 'ح', creditLimit: '12,5', paymentTermsDays: '-3' },
    ]).expect(409);
    expect(res.body.code).toBe('IMPORT_HAS_ERRORS');
    expect(errorsOf({ body: res.body.result } as request.Response).sort()).toEqual([
      '3 email VALUE_INVALID',
      '3 nameAr REQUIRED',
      '4 code DUPLICATE_IN_FILE',
      '5 code CODE_INVALID',
      '5 creditLimit NUMBER_INVALID',
      '5 paymentTermsDays NEGATIVE_NOT_ALLOWED',
    ]);
    expect((await get(c.s, '/v1/sales/customers').expect(200)).body).toHaveLength(0);
  });

  it('a second run adds only what is new, with or without codes', async () => {
    const c = await company();
    const first = [{ code: 'S1', nameAr: 'مورد أول' }, { nameAr: 'مورد بلا رمز' }];
    await run(c.s, 'suppliers', first).expect(200);
    const again = await run(c.s, 'suppliers', first, { dryRun: true }).expect(200);
    expect(errorsOf(again)).toEqual(['2 code ALREADY_EXISTS', '3 nameAr ALREADY_EXISTS']);
    const res = await run(c.s, 'suppliers', [...first, { nameAr: 'جديد' }], {
      skipExisting: true,
    }).expect(200);
    expect(res.body).toMatchObject({ ready: 1, skipped: 2 });
    const codes = (await get(c.s, '/v1/purchases/suppliers').expect(200)).body.map(
      (s: { code: string }) => s.code,
    );
    expect(codes).toEqual(['S-00001', 'S-00002', 'S1']);
    const none = await run(c.s, 'suppliers', first, { skipExisting: true }).expect(409);
    expect(none.body.code).toBe('IMPORT_NOTHING_TO_ADD');
  });

  it('takes a full-size file, and only on the import routes', async () => {
    const c = await company();
    const many = Array.from({ length: 5000 }, (_, i) => ({
      code: `K${i}`,
      nameAr: `عميل رقم ${i}`,
      address: 'شارع الملك فهد، حي العليا، الرياض',
    }));
    const res = await run(c.s, 'customers', many).expect(200);
    expect(res.body.ready).toBe(5000);
    await send(c.s, 'post', '/v1/sales/customers', { address: 'x'.repeat(200_000) }).expect(413);
    await run(c.s, 'customers', [...many, { code: 'one-more', nameAr: 'x' }]).expect(400);
  }, 60_000);
});

describe('items', () => {
  it('reads yes/no words, tracking, and a tax code by code or rate', async () => {
    const c = await company();
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'VAT15',
        nameAr: 'ضريبة',
        nameEn: 'VAT',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id;
    await run(c.s, 'items', [
      { sku: 'A', nameAr: 'أ', baseUnit: 'علبة', salePrice: '3.33333333', taxCode: 'vat15' },
      { sku: 'B', nameAr: 'ب', isStocked: 'خدمة', taxCode: '15 %' },
      { sku: 'D', nameAr: 'د', tracking: 'تشغيلة', barcode: '6281000000001' },
    ]).expect(200);
    const list = (await get(c.s, '/v1/inventory/items').expect(200)).body;
    expect(list).toMatchObject([
      { sku: 'A', baseUnit: 'علبة', salePrice: '3.333333', saleTaxCodeId: tax, isStocked: true },
      { sku: 'B', baseUnit: 'قطعة', isStocked: false, saleTaxCodeId: tax },
      { sku: 'D', tracking: 'batch', barcode: '6281000000001' },
    ]);
    const bad = await run(
      c.s,
      'items',
      [
        { sku: 'E', nameAr: 'هـ', barcode: '6281000000001' },
        { sku: 'F', nameAr: 'و', isStocked: 'ربما', taxCode: '5%' },
        { nameAr: 'بلا رمز' },
      ],
      { dryRun: true },
    ).expect(200);
    expect(errorsOf(bad).sort()).toEqual([
      '2 barcode BARCODE_TAKEN',
      '3 isStocked WORD_UNKNOWN',
      '3 taxCode TAX_CODE_NOT_FOUND',
      '4 sku REQUIRED',
    ]);
  });
});

describe('item prices with the tax inside', () => {
  it('takes either price of a row, never both', async () => {
    const c = await company();
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'VAT15',
      nameAr: 'ضريبة',
      nameEn: 'VAT',
      rate: '15',
      category: 'S',
    }).expect(201);
    await run(c.s, 'items', [
      { sku: 'A', nameAr: 'أ', salePriceGross: '10', taxCode: 'VAT15' },
      { sku: 'B', nameAr: 'ب', salePriceGross: '46' },
    ]).expect(200);
    expect((await get(c.s, '/v1/inventory/items').expect(200)).body).toMatchObject([
      { sku: 'A', salePrice: '8.695652', salePriceGross: '10' },
      { sku: 'B', salePrice: '46', salePriceGross: '46' },
    ]);
    const bad = await run(
      c.s,
      'items',
      [{ sku: 'C', nameAr: 'ج', salePrice: '1', salePriceGross: '2' }],
      { dryRun: true },
    ).expect(200);
    expect(errorsOf(bad)).toEqual(['2 salePriceGross PRICE_AMBIGUOUS']);
  });
});

describe('chart of accounts', () => {
  it('builds the tree whatever the row order, and takes the type from the parent', async () => {
    const c = await company();
    await run(c.s, 'accounts', [
      { code: '110201', nameAr: 'بنك الراجحي', parentCode: '1180' },
      { code: '1180', nameAr: 'البنوك', parentCode: '11' },
      { code: '6', nameAr: 'مصروفات أخرى', type: 'مصروفات', isGroup: 'نعم' },
    ]).expect(200);
    const list = (await get(c.s, '/v1/accounting/accounts').expect(200)).body as {
      code: string;
      id: string;
    }[];
    const by = Object.fromEntries(list.map((a) => [a.code, a]));
    expect(by['1180']).toMatchObject({ type: 'asset', isPostable: false, parentId: c.acc['11'] });
    expect(by['110201']).toMatchObject({ isPostable: true, parentId: by['1180']!.id });
    expect(by['6']).toMatchObject({ type: 'expense', isPostable: false, parentId: null });
  });

  it('names the broken links: missing, cyclic, wrong type, postable parent', async () => {
    const c = await company();
    const res = await run(
      c.s,
      'accounts',
      [
        { code: '71', nameAr: 'أ', parentCode: '999' },
        { code: '72', nameAr: 'ب', parentCode: '73' },
        { code: '73', nameAr: 'ج', parentCode: '72' },
        { code: '74', nameAr: 'د', parentCode: '1', type: 'مصروف' },
        { code: '75', nameAr: 'هـ', parentCode: '1101' },
        { code: '76', nameAr: 'و' },
        { code: '1101', nameAr: 'الصندوق' },
      ],
      { dryRun: true },
    ).expect(200);
    expect(errorsOf(res).sort()).toEqual([
      '2 parentCode PARENT_NOT_FOUND',
      '3 parentCode PARENT_HAS_ERRORS',
      '4 parentCode PARENT_HAS_ERRORS',
      '5 type PARENT_TYPE_MISMATCH',
      '6 parentCode PARENT_MUST_BE_GROUP',
      '7 type REQUIRED',
      '8 code ALREADY_EXISTS',
    ]);
  });
});

describe('opening stock', () => {
  const at = (c: { acc: Record<string, string> }) => ({
    date: '2027-01-01',
    offsetAccountId: c.acc['3101'],
  });

  it('makes drafts that post to the inventory account, once only', async () => {
    const c = await company();
    await c.warehouse('WH2');
    await run(c.s, 'items', [
      { sku: 'A', nameAr: 'أ' },
      { sku: 'B', nameAr: 'ب', tracking: 'serial' },
      { sku: 'Z', nameAr: 'ز' },
    ]).expect(200);
    const list = [
      { sku: 'A', warehouseCode: 'MAIN', qty: '10', unitCost: '5' },
      { sku: 'A', warehouseCode: 'WH2', qty: '2.5', unitCost: '4' },
      { sku: 'B', warehouseCode: 'MAIN', qty: '1', unitCost: '100', lotCode: 'SN-1' },
      { sku: 'Z', warehouseCode: 'MAIN', qty: '0', unitCost: '' },
    ];
    const res = await run(c.s, 'opening-stock', list, at(c)).expect(200);
    expect(res.body).toMatchObject({ ready: 3, skipped: 1, totals: { value: '160.00' } });
    expect(res.body.documents).toHaveLength(2);
    for (const id of res.body.documents) {
      await send(c.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
    }
    const valuation = (await get(c.s, '/v1/inventory/valuation').expect(200)).body;
    expect(Number(valuation.total)).toBe(160);
    expect(Number(valuation.ledger)).toBe(160);

    const again = await run(c.s, 'opening-stock', list, { ...at(c), dryRun: true }).expect(200);
    expect(errorsOf(again)).toEqual([
      '2 sku OPENING_STOCK_EXISTS',
      '3 sku OPENING_STOCK_EXISTS',
      '4 sku OPENING_STOCK_EXISTS',
    ]);
  });

  it('splits a long list, and a full part posts in time', async () => {
    const c = await company();
    const skus = Array.from({ length: 450 }, (_, i) => `P${i}`);
    await run(
      c.s,
      'items',
      skus.map((sku) => ({ sku, nameAr: sku })),
    ).expect(200);
    const res = await run(
      c.s,
      'opening-stock',
      skus.map((sku) => ({ sku, qty: '1', unitCost: '1' })),
      at(c),
    ).expect(200);
    expect(res.body.documents).toHaveLength(3);
    await send(c.s, 'post', `/v1/inventory/adjustments/${res.body.documents[0]}/post`).expect(200);
  }, 60_000);

  it('checks items, warehouses, lots and dates', async () => {
    const c = await company();
    await c.warehouse('WH2');
    await run(c.s, 'items', [
      { sku: 'A', nameAr: 'أ' },
      { sku: 'L', nameAr: 'ل', tracking: 'batch' },
      { sku: 'S', nameAr: 'س', isStocked: 'لا' },
      { sku: 'N', nameAr: 'ن', tracking: 'serial' },
    ]).expect(200);
    const res = await run(
      c.s,
      'opening-stock',
      [
        { sku: 'X', warehouseCode: 'MAIN', qty: '1', unitCost: '1' },
        { sku: 'S', warehouseCode: 'MAIN', qty: '1', unitCost: '1' },
        { sku: 'A', qty: '1', unitCost: '1' },
        { sku: 'A', warehouseCode: 'NO', qty: '1.23456', unitCost: '' },
        { sku: 'L', warehouseCode: 'MAIN', qty: '1', unitCost: '1' },
        {
          sku: 'L',
          warehouseCode: 'MAIN',
          qty: '1',
          unitCost: '1',
          lotCode: 'x',
          expiryDate: '31/02/2027',
        },
        { sku: 'N', warehouseCode: 'MAIN', qty: '1', unitCost: '1', lotCode: 'n1' },
        { sku: 'N', warehouseCode: 'WH2', qty: '1', unitCost: '1', lotCode: 'n1' },
        { sku: 'A', warehouseCode: 'MAIN', qty: '-4', unitCost: '1' },
      ],
      { ...at(c), dryRun: true },
    ).expect(200);
    expect(errorsOf(res).sort()).toEqual([
      '10 qty NEGATIVE_NOT_ALLOWED',
      '2 sku ITEM_NOT_FOUND',
      '3 sku ITEM_NOT_STOCKABLE',
      '4 warehouseCode REQUIRED',
      '5 qty VALUE_INVALID',
      '5 warehouseCode WAREHOUSE_NOT_FOUND',
      '6 lotCode LOT_REQUIRED',
      '7 expiryDate VALUE_INVALID',
      '9 lotCode DUPLICATE_IN_FILE',
    ]);
    const line = [{ sku: 'A', warehouseCode: 'MAIN', qty: '1', unitCost: '1' }];
    const year = await run(c.s, 'opening-stock', line, { ...at(c), date: '2020-01-01' }).expect(
      409,
    );
    expect(year.body.code).toBe('NO_FISCAL_PERIOD');
    const offset = await run(c.s, 'opening-stock', line, {
      ...at(c),
      offsetAccountId: c.acc['5103'],
    }).expect(400);
    expect(offset.body.code).toBe('OPENING_OFFSET_MUST_BE_EQUITY');
  });
});

describe('opening balances', () => {
  const list = [
    { accountCode: '1101', debit: '1,000.00', credit: '0' },
    { accountCode: '1103', debit: '500', partyCode: 'C1' },
    { accountCode: '2101', credit: '300', partyCode: 'S1' },
    { accountCode: '5103', debit: '', credit: '' },
  ];
  async function ready() {
    const c = await company();
    await run(c.s, 'customers', [{ code: 'C1', nameAr: 'عميل', creditLimit: '600' }]).expect(200);
    await run(c.s, 'suppliers', [{ code: 'S1', nameAr: 'مورد' }]).expect(200);
    return { ...c, at: { date: '2027-01-01', offsetAccountId: c.acc['3101'] } };
  }

  it('makes one balanced draft with the parties, posts it, and allows it only once', async () => {
    const c = await ready();
    const dry = await run(c.s, 'opening-balances', list, { ...c.at, dryRun: true }).expect(200);
    expect(dry.body).toMatchObject({
      ready: 3,
      skipped: 1,
      totals: { debit: '1500.00', credit: '300.00', difference: '1200.00' },
    });
    const noOffset = await run(c.s, 'opening-balances', list, { date: '2027-01-01' }).expect(400);
    expect(noOffset.body.code).toBe('OFFSET_ACCOUNT_REQUIRED');

    const res = await run(c.s, 'opening-balances', list, c.at).expect(200);
    const [id] = res.body.documents;
    const entry = (await get(c.s, `/v1/accounting/journal/${id}`).expect(200)).body;
    expect(entry).toMatchObject({ status: 'draft', purpose: 'opening' });
    expect(entry.lines).toHaveLength(4);
    expect(entry.lines[3]).toMatchObject({ accountId: c.acc['3101'], credit: '1200' });

    // The manual editor would drop the customer and the supplier.
    const edit = await send(c.s, 'put', `/v1/accounting/journal/${id}`, {
      date: '2027-01-01',
      lines: [
        { accountId: c.acc['1101'], debit: '1' },
        { accountId: c.acc['3101'], credit: '1' },
      ],
    }).expect(409);
    expect(edit.body.code).toBe('OPENING_ENTRY_LOCKED');

    const twice = await run(c.s, 'opening-balances', list, c.at).expect(409);
    expect(twice.body.code).toBe('OPENING_ENTRY_EXISTS');
    await send(c.s, 'post', `/v1/accounting/journal/${id}/post`).expect(200);
    await run(c.s, 'opening-balances', list, c.at).expect(409);

    await send(c.s, 'post', `/v1/accounting/journal/${id}/reverse`, { date: '2027-01-01' }).expect(
      201,
    );
    const redo = await run(c.s, 'opening-balances', list, c.at).expect(200);
    await send(c.s, 'delete', `/v1/accounting/journal/${redo.body.documents[0]}`).expect(204);
    await run(c.s, 'opening-balances', list, c.at).expect(200);
  });

  it('refuses rows that would put the books wrong', async () => {
    const c = await ready();
    const res = await run(
      c.s,
      'opening-balances',
      [
        { accountCode: '1104', debit: '10' },
        { accountCode: '1103', debit: '10' },
        { accountCode: '1103', debit: '10', partyCode: 'S1' },
        { accountCode: '1101', debit: '10', partyCode: 'C1' },
        { accountCode: '11', debit: '10' },
        { accountCode: '9999', debit: '10' },
        { accountCode: '1101', debit: '10', credit: '5' },
      ],
      { ...c.at, dryRun: true },
    ).expect(200);
    expect(errorsOf(res)).toEqual([
      '2 accountCode USE_OPENING_STOCK',
      '3 partyCode PARTY_REQUIRED',
      '4 partyCode PARTY_NOT_FOUND',
      '5 partyCode PARTY_NOT_ALLOWED',
      '6 accountCode ACCOUNT_NOT_POSTABLE',
      '7 accountCode ACCOUNT_NOT_FOUND',
      '8 debit BOTH_SIDES',
    ]);
  });
});

describe('fixed assets', () => {
  const at = { date: '2027-01-01' };
  async function register() {
    const c = await company();
    await send(c.s, 'post', '/v1/fixed-assets/categories', {
      code: 'CARS',
      nameAr: 'سيارات',
      nameEn: 'Vehicles',
      method: 'straight_line',
      usefulLifeMonths: 48,
      assetAccountId: c.acc['1201'],
      accumulatedAccountId: c.acc['1202'],
      expenseAccountId: c.acc['5103'],
    }).expect(201);
    return c;
  }
  const car = {
    code: 'FA-1',
    name: 'سيارة نقل',
    category: 'سيارات',
    acquisitionDate: '15/1/2024',
    cost: '60,000',
    openingAccumulated: '35000',
    usefulLifeYears: '5',
  };

  it('registers owned assets without an entry, and depreciation carries on', async () => {
    const c = await register();
    const list = [
      car,
      // Bought the month before: depreciation has not started, and nothing needs stating.
      {
        ...car,
        code: 'FA-2',
        acquisitionDate: '2026-12-20',
        openingAccumulated: '',
        cost: '4800',
        usefulLifeYears: '',
      },
      // Fully depreciated, long past its life.
      {
        ...car,
        code: 'FA-3',
        acquisitionDate: '2010-01-01',
        cost: '900',
        openingAccumulated: '900',
      },
    ];
    const dry = await run(c.s, 'assets', list, { ...at, dryRun: true }).expect(200);
    expect(dry.body).toMatchObject({
      ready: 3,
      errorCount: 0,
      totals: { cost: '65700.00', accumulated: '35900.00' },
    });
    expect((await get(c.s, '/v1/fixed-assets/assets').expect(200)).body).toHaveLength(0);

    await run(c.s, 'assets', list, at).expect(200);
    const saved = (await get(c.s, '/v1/fixed-assets/assets').expect(200)).body;
    expect(saved).toMatchObject([
      {
        code: 'FA-1',
        usefulLifeMonths: 60,
        monthsDepreciated: 35,
        depreciationStart: '2027-01-01',
        journalEntryId: null,
      },
      { code: 'FA-2', usefulLifeMonths: 48, monthsDepreciated: 0, depreciationStart: '2027-01-01' },
      { code: 'FA-3', monthsDepreciated: 60 },
    ]);
    expect((await get(c.s, '/v1/accounting/journal').expect(200)).body).toEqual([]);

    // (60000 - 35000) / 25 months left, and 4800 / 48.
    const month = await send(c.s, 'post', '/v1/fixed-assets/depreciation', {
      month: '2027-01',
    }).expect(200);
    expect(month.body.runs).toMatchObject([{ total: '1100' }]);

    const again = await run(c.s, 'assets', list, { ...at, skipExisting: true, dryRun: true });
    expect(again.body).toMatchObject({ ready: 0, skipped: 3, errorCount: 0 });
  });

  it('says what is wrong with each row', async () => {
    const c = await register();
    const row = (code: string, over: object) => ({ ...car, code, ...over });
    const res = await run(
      c.s,
      'assets',
      [
        row('A', { category: 'أثاث' }),
        row('B', { acquisitionDate: '2027-01-01' }),
        row('C', { openingAccumulated: undefined }),
        row('D', { openingAccumulated: '59000', salvageValue: '2000' }),
        row('E', { usefulLifeYears: '2' }),
        row('F', { usefulLifeMonths: '36' }),
        row('G', { cost: 'x' }),
        row('H', { cost: '', branch: 'فرع آخر' }),
        row('A', {}),
        row('I', { cost: '0', openingAccumulated: '0' }),
        row('J', { acquisitionDate: '31/2/2024' }),
        row('K', { usefulLifeYears: '1.3' }),
      ],
      { ...at, dryRun: true },
    ).expect(200);
    expect(errorsOf(res)).toEqual([
      '2 category CATEGORY_NOT_FOUND',
      '3 acquisitionDate ACQUIRED_AFTER_START',
      '4 openingAccumulated ACCUMULATED_REQUIRED',
      '5 openingAccumulated DEPRECIATED_OVER_COST',
      '6 openingMonths LIFE_ENDED',
      '7 usefulLifeYears LIFE_MISMATCH',
      '8 cost NUMBER_INVALID',
      '9 branch BRANCH_NOT_FOUND',
      '9 cost REQUIRED',
      '10 code DUPLICATE_IN_FILE',
      '11 cost MUST_BE_POSITIVE',
      '12 acquisitionDate VALUE_INVALID',
      '13 usefulLifeYears VALUE_INVALID',
    ]);
    await run(c.s, 'assets', [car], { date: '2030-01-01' }).expect(409);
    // Another company has neither the category nor the asset.
    const other = await company();
    const seen = await run(other.s, 'assets', [car], { ...at, dryRun: true }).expect(200);
    expect(errorsOf(seen)).toEqual(['2 category CATEGORY_NOT_FOUND']);
  });
});

describe('access', () => {
  const KINDS = {
    customers: 'sales.customers.manage',
    suppliers: 'purchases.suppliers.manage',
    items: 'inventory.items.manage',
    assets: 'fixed_assets.assets.manage',
    accounts: 'accounting.accounts.manage',
    'opening-stock': 'inventory.adjustments.create',
    'opening-balances': 'accounting.journal.create',
  };

  it('needs the permission of the same record, even for a dry run', async () => {
    const c = await company();
    const s = await join(c.s, `auditor${seq}@example.com`, c.roles.auditor!);
    for (const [kind, permission] of Object.entries(KINDS)) {
      const res = await run(s, kind, [{ code: 'x' }], { dryRun: true, date: '2027-01-01' });
      expect(res.status, kind).toBe(403);
      expect(res.body).toMatchObject({ code: 'PERMISSION_DENIED', permission });
    }
  });

  it('never sees another company', async () => {
    const a = await company();
    const b = await company();
    await run(a.s, 'items', [{ sku: 'A', nameAr: 'أ' }]).expect(200);
    await run(a.s, 'customers', [{ code: 'C1', nameAr: 'ع' }]).expect(200);
    // The same codes are free in company B, and A's item and account do not exist there.
    await run(b.s, 'customers', [{ code: 'C1', nameAr: 'ع' }]).expect(200);
    const stock = await run(b.s, 'opening-stock', [{ sku: 'A', qty: '1', unitCost: '1' }], {
      dryRun: true,
      date: '2027-01-01',
      offsetAccountId: b.acc['3101'],
    }).expect(200);
    expect(errorsOf(stock)).toEqual(['2 sku ITEM_NOT_FOUND']);
    await run(b.s, 'opening-stock', [{ sku: 'A', qty: '1', unitCost: '1' }], {
      date: '2027-01-01',
      offsetAccountId: a.acc['3101'],
    }).expect(400);
  });
});

describe('employees', () => {
  const person = { code: 'E1', nameAr: 'أحمد', hireDate: '2024-03-01' };
  const money = {
    basic: '5,000',
    housing: '1000',
    iban: 'sa0380000000608010167519',
    insuranceScheme: 'sa_old',
  };

  it('are added with their salary and bank details, and errors write nothing', async () => {
    const c = await company();
    const bad = await run(
      c.s,
      'employees',
      [
        { ...person, hireDate: 'x' },
        { code: 'E2', nameAr: 'منى', hireDate: '2024-01-01', basic: '10.001' },
        { code: 'E3', nameAr: 'علي', hireDate: '2024-01-01', iban: 'nope' },
      ],
      { dryRun: true },
    ).expect(200);
    expect(errorsOf(bad)).toEqual(
      expect.arrayContaining([
        '2 hireDate VALUE_INVALID',
        '3 basic VALUE_INVALID',
        '4 insuranceScheme REQUIRED',
        '4 iban VALUE_INVALID',
      ]),
    );
    const res = await run(c.s, 'employees', [
      { ...person, ...money, nationalId: '١٠١٢' },
      { code: 'E2', nameEn: 'Mona', hireDate: '01/02/2024', contractType: 'محدد المدة' },
    ]).expect(200);
    expect(res.body.ready).toBe(2);
    const list = (await get(c.s, '/v1/hr/employees').expect(200)).body;
    expect(list.total).toBe(2);
    const first = (await get(c.s, `/v1/payroll/employees/${list.rows[0].id}`).expect(200)).body;
    expect(first.salaries).toMatchObject([
      { effectiveFrom: '2024-03-01', basic: '5000', housing: '1000', transport: '0' },
    ]);
    expect(first.pay).toMatchObject({ iban: 'SA0380000000608010167519', payMethod: 'bank' });
    const second = (await get(c.s, `/v1/payroll/employees/${list.rows[1].id}`).expect(200)).body;
    expect([second.pay, second.salaries]).toEqual([null, []]);
  });

  it('take salary columns only from someone who may edit salaries', async () => {
    const c = await company();
    const role = await send(c.s, 'post', '/v1/roles', {
      key: 'hrclerk',
      nameAr: 'دور',
      nameEn: 'Role',
      permissions: ['hr.employees.view', 'hr.employees.manage'],
    }).expect(201);
    const clerk = await join(c.s, `clerk${seq}@example.com`, role.body.id);
    await run(clerk, 'employees', [{ ...person, ...money }]).expect(403);
    await run(clerk, 'employees', [{ ...person, iban: money.iban }], { dryRun: true }).expect(403);
    await run(clerk, 'employees', [{ ...person, basic: ' ' }]).expect(200);
  });
});
