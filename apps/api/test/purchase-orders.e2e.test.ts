import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { supplierRating } from '../src/purchases/supplier-rating.js';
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
  const o = await ownerOf(`sale${seq}@po.example.com`, `Sales Co ${seq}`);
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

async function setup() {
  const c = await company();
  const s = c.o.s;
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: c.expense }).expect(200);
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const supplier = (
    await send(s, 'post', '/v1/purchases/suppliers', {
      code: 'S1',
      nameAr: 'مورد',
      nameEn: 'Vendor',
      paymentTermsDays: 30,
    }).expect(201)
  ).body.id as string;
  const invoice = (supplierRef: string, qty = '10', unitPrice = '5') => ({
    supplierId: supplier,
    supplierRef,
    warehouseId: c.wh,
    date: '2027-01-10',
    lines: [{ itemId: c.itemA, qty, unitPrice, taxCodeId: tax }],
  });
  const draft = async (body: object) =>
    (await send(s, 'post', '/v1/purchases/invoices', body).expect(201)).body.id as string;
  return { ...c, s, supplier, tax, invoice, draft };
}

async function closing(c: { o: Co['o'] }, code: string): Promise<string> {
  const res = await get(c.o.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = res.body.rows.find((r: { code: string }) => r.code === code);
  return row?.closing ?? '0.00';
}

/** An item, order and receipt to build on; `closingId` reads an account by id. */
async function orders() {
  const c = await setup();
  const code = Object.entries(c.acc).find(([, id]) => id === c.expense)![0];
  const order = (lines: object[], extra: object = {}) => ({
    supplierId: c.supplier,
    warehouseId: c.wh,
    date: '2027-01-05',
    lines,
    ...extra,
  });
  const line = (qty: string, unitPrice: string, extra: object = {}) => ({
    itemId: c.itemA,
    qty,
    unitPrice,
    taxCodeId: c.tax,
    ...extra,
  });
  const confirmed = async (body: object) => {
    const id = (await send(c.s, 'post', '/v1/purchases/orders', body).expect(201)).body
      .id as string;
    const res = await send(c.s, 'post', `/v1/purchases/orders/${id}/confirm`).expect(200);
    expect(res.body.number).toMatch(/^PO-/);
    return one(id);
  };
  const one = async (id: string) =>
    (await get(c.s, `/v1/purchases/orders/${id}`).expect(200)).body as {
      id: string;
      status: string;
      lines: { id: string; receivedQty: string; billedQty: string }[];
    };
  const receive = async (
    orderId: string,
    lines: { orderLineId: string; qty: string; lotCode?: string }[],
    date = '2027-01-06',
  ) => {
    const id = (
      await send(c.s, 'post', '/v1/purchases/receipts', { orderId, date, lines }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/purchases/receipts/${id}/post`).expect(200);
    return id;
  };
  /** An invoice body for everything billable, at the order's prices. */
  const bill = async (orderId: string, supplierRef: string, change: object = {}) => {
    const b = (await get(c.s, `/v1/purchases/orders/${orderId}/billable`).expect(200)).body;
    return {
      supplierId: b.supplierId,
      supplierRef,
      warehouseId: b.warehouseId,
      date: '2027-01-10',
      orderId,
      lines: b.lines.map((l: Record<string, string | null>) => ({
        itemId: l.itemId,
        qty: l.qty,
        unitPrice: l.unitPrice,
        discount: l.discount,
        taxCodeId: l.taxCodeId,
        ...(l.receiptLineId ? { receiptLineId: l.receiptLineId } : { orderLineId: l.orderLineId }),
        ...change,
      })),
    };
  };
  const post = (id: string) => send(c.s, 'post', `/v1/purchases/invoices/${id}/post`);
  const num = async (account: string) => Math.abs(Number(await closing(c, account)));
  const service = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'SRV',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'pcs',
      isStocked: false,
    }).expect(201)
  ).body.id as string;
  const ledgerMatches = async () => {
    const v = (await get(c.s, '/v1/inventory/valuation').expect(200)).body;
    expect(Number(v.total)).toBe(Number(v.ledger));
  };
  return {
    ...c,
    code,
    order,
    line,
    confirmed,
    one,
    receive,
    bill,
    post,
    num,
    service,
    ledgerMatches,
  };
}

const supplierRatingAt = (tenantId: string, supplierId: string, day: string) =>
  app
    .get(PrismaService)
    .forContext({ tenantId }, (tx) =>
      supplierRating(tx, tenantId, supplierId, true, new Date(day)),
    );

const STOCK = '1104';
const GRNI = '2103';

describe('purchase orders and goods receipts', () => {
  it('rates a supplier from its deliveries, returns and quotes', async () => {
    const c = await orders();
    // The documents are dated 2027: judge from a fixed day, not the machine's clock.
    const rating = () => supplierRatingAt(c.o.companyId, c.supplier, '2027-02-01');
    const path0 = `/v1/purchases/suppliers/${c.supplier}/rating`;
    expect(await rating()).toMatchObject({
      delivery: { judged: 0, onTime: 0 },
      returns: { invoices: 0, percent: null },
      price: { compared: 0, cheapest: 0 },
    });

    // In full by its date, late in part, and still inside its time with nothing yet.
    const promised = { expectedDate: '2027-01-08' };
    const good = await c.confirmed(c.order([c.line('2', '5')], promised));
    await c.receive(good.id, [{ orderLineId: good.lines[0]!.id, qty: '2' }], '2027-01-08');
    const late = await c.confirmed(c.order([c.line('2', '5')], promised));
    await c.receive(late.id, [{ orderLineId: late.lines[0]!.id, qty: '1' }], '2027-01-08');
    await c.receive(late.id, [{ orderLineId: late.lines[0]!.id, qty: '1' }], '2027-01-09');
    await c.confirmed(c.order([c.line('2', '5')], { expectedDate: '2099-01-01' }));
    // Closed by us before its date: not the supplier's failure.
    const dropped = await c.confirmed(c.order([c.line('2', '5')], { expectedDate: '2099-01-01' }));
    await c.receive(dropped.id, [{ orderLineId: dropped.lines[0]!.id, qty: '1' }]);
    await send(c.s, 'post', `/v1/purchases/orders/${dropped.id}/close`).expect(200);
    expect((await rating()).delivery).toEqual({ judged: 2, onTime: 1 });
    const later = await supplierRatingAt(c.o.companyId, c.supplier, '2099-06-01');
    // A year's window: the 2099 orders are in it, the untouched one late, the closed one not.
    expect(later.delivery).toEqual({ judged: 1, onTime: 0 });

    const invoice = await c.draft(await c.bill(good.id, 'R-1'));
    await c.post(invoice).expect(200);
    const back = (
      await send(c.s, 'post', '/v1/purchases/returns', {
        invoiceId: invoice,
        date: '2027-01-12',
        reason: 'تالف',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/purchases/returns/${back}/post`).expect(200);
    expect((await rating()).returns).toEqual({ invoices: 1, percent: '50.0' });

    const buyerRole = (
      await send(c.s, 'post', '/v1/roles', {
        key: `buyer_${seq}`,
        nameAr: 'مشتر',
        nameEn: 'Buyer',
        permissions: ['purchases.orders.view'],
      }).expect(201)
    ).body.id as string;
    const buyer = await join(c.s, `buyer${seq}@po.example.com`, buyerRole);
    expect((await get(buyer, path0).expect(200)).body.returns).toBeNull();

    // Two offers for one request: the dearer supplier was compared and beaten.
    const second = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'S2',
        nameAr: 'آخر',
        nameEn: 'Other',
      }).expect(201)
    ).body.id as string;
    const request = (
      await send(c.s, 'post', '/v1/purchases/requests', {
        warehouseId: c.wh,
        date: '2027-01-05',
        lines: [{ itemId: c.itemA, qty: '3' }],
      }).expect(201)
    ).body.id as string;
    const path = `/v1/purchases/requests/${request}`;
    await send(c.s, 'post', `${path}/submit`).expect(200);
    await send(c.s, 'post', `${path}/approve`).expect(200);
    const line = (await get(c.s, path).expect(200)).body.lines[0].id as string;
    for (const [supplierId, unitPrice] of [
      [c.supplier, '10'],
      [second, '9'],
    ]) {
      await send(c.s, 'put', `${path}/quotes`, {
        supplierId,
        date: '2027-01-06',
        prices: [{ requestLineId: line, unitPrice, taxCodeId: c.tax }],
      }).expect(200);
    }
    expect((await rating()).price).toEqual({ compared: 1, cheapest: 0 });

    const stranger = await company();
    await get(stranger.o.s, path0).expect(404);
  });

  it('receives in parts, bills in parts, and leaves nothing uninvoiced', async () => {
    const c = await orders();
    // 3 x 3.335 = 10.005: the value does not split evenly over three receipts.
    const o = await c.confirmed(c.order([c.line('3', '3.335')]));
    expect(await c.num(STOCK)).toBe(0);
    const lineId = o.lines[0]!.id;

    await c.receive(o.id, [{ orderLineId: lineId, qty: '1' }]);
    const list = (await get(c.s, '/v1/purchases/orders').expect(200)).body;
    expect(list[0]).toMatchObject({ received: 'partial', billed: 'none' });
    await c.receive(o.id, [{ orderLineId: lineId, qty: '2' }]);
    expect(await c.num(STOCK)).toBe(10.01);
    expect(await c.num(GRNI)).toBe(10.01);

    const over = await send(c.s, 'post', '/v1/purchases/receipts', {
      orderId: o.id,
      date: '2027-01-07',
      lines: [{ orderLineId: lineId, qty: '1' }],
    }).expect(409);
    expect(over.body.code).toBe('RECEIPT_EXCEEDS_ORDERED');

    const body = await c.bill(o.id, 'PO-1');
    expect(body.lines).toHaveLength(2);
    // Received but not billed is not yet a debt to the supplier.
    const owed = (
      await get(c.s, '/v1/accounting/reports/aging?party=supplier&asOf=2027-12-31').expect(200)
    ).body;
    expect(owed.rows).toEqual([]);
    const first = await c.draft({ ...body, lines: [body.lines[0]] });
    await c.post(first).expect(200);
    const second = await c.draft(await c.bill(o.id, 'PO-2'));
    await c.post(second).expect(200);

    expect(await c.num(GRNI)).toBe(0);
    // Billing moves no stock a second time.
    const stock = await get(c.s, `/v1/inventory/stock?itemId=${c.itemA}`).expect(200);
    expect(Number(stock.body[0].qty)).toBe(3);
    await c.ledgerMatches();
    const after = (await get(c.s, '/v1/purchases/orders').expect(200)).body;
    expect(after[0]).toMatchObject({ received: 'full', billed: 'full' });
    expect((await c.bill(o.id, 'x')).lines).toHaveLength(0);
  });

  it('books a price difference to expense and never bills more than was received', async () => {
    const c = await orders();
    const o = await c.confirmed(c.order([c.line('10', '5')]));
    await c.receive(o.id, [{ orderLineId: o.lines[0]!.id, qty: '4' }]);
    const tooMany = await send(
      c.s,
      'post',
      '/v1/purchases/invoices',
      await c.bill(o.id, 'D-0', { qty: '5' }),
    ).expect(409);
    expect(tooMany.body.code).toBe('BILL_EXCEEDS_RECEIVED');

    // Two drafts may claim the same goods; only one can be posted.
    const a = await c.draft(await c.bill(o.id, 'D-1', { unitPrice: '6' }));
    const b = await c.draft(await c.bill(o.id, 'D-2'));
    await c.post(a).expect(200);
    expect((await c.post(b).expect(409)).body.code).toBe('BILL_EXCEEDS_RECEIVED');
    expect(await c.num(STOCK)).toBe(20);
    expect(await c.num(GRNI)).toBe(0);
    expect(await c.num(c.code)).toBe(4);

    // A cheaper invoice credits the difference.
    await c.receive(o.id, [{ orderLineId: o.lines[0]!.id, qty: '6' }]);
    await c.post(await c.draft(await c.bill(o.id, 'D-3', { unitPrice: '4' }))).expect(200);
    expect(await c.num(GRNI)).toBe(0);
    expect(Number(await closing(c, c.code))).toBe(-2);
    await c.ledgerMatches();
  });

  it('returns goods of an order from stock, with their lot', async () => {
    const c = await orders();
    const lot = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'LOT',
        nameAr: 'تشغيلة',
        nameEn: 'Lot',
        baseUnit: 'pcs',
        tracking: 'batch',
      }).expect(201)
    ).body.id as string;
    const o = await c.confirmed(c.order([c.line('10', '5', { itemId: lot })]));
    const orderLineId = o.lines[0]!.id;
    await c.receive(o.id, [
      { orderLineId, qty: '4', lotCode: 'L1' },
      { orderLineId, qty: '6', lotCode: 'L2' },
    ]);
    const inv = await c.draft(await c.bill(o.id, 'L-1'));
    await c.post(inv).expect(200);
    const ret = (
      await send(c.s, 'post', '/v1/purchases/returns', {
        invoiceId: inv,
        date: '2027-01-12',
        reason: 'damaged',
        lines: [{ invoiceLineNo: 2, qty: '6' }],
      }).expect(201)
    ).body.id;
    await send(c.s, 'post', `/v1/purchases/returns/${ret}/post`).expect(200);
    const lots = (await get(c.s, `/v1/inventory/lots?itemId=${lot}`).expect(200)).body as {
      lotCode: string;
      qty: string;
    }[];
    expect(lots.filter((l) => Number(l.qty) > 0).map((l) => [l.lotCode, Number(l.qty)])).toEqual([
      ['L1', 4],
    ]);
    expect(await c.num(STOCK)).toBe(20);
    await c.ledgerMatches();
  });

  it('bills services without a receipt, and refuses goods that skip it', async () => {
    const c = await orders();
    const o = await c.confirmed(
      c.order([c.line('2', '5'), c.line('1', '100', { itemId: c.service })]),
    );
    const noReceipt = await send(c.s, 'post', '/v1/purchases/receipts', {
      orderId: o.id,
      date: '2027-01-06',
      lines: [{ orderLineId: o.lines[1]!.id, qty: '1' }],
    }).expect(400);
    expect(noReceipt.body.code).toBe('ITEM_NOT_STOCKED');
    const body = await c.bill(o.id, 'S-1');
    expect(body.lines).toHaveLength(1);
    const smuggled = await send(c.s, 'post', '/v1/purchases/invoices', {
      ...body,
      lines: [...body.lines, c.line('2', '5')],
    }).expect(400);
    expect(smuggled.body.code).toBe('RECEIPT_LINE_REQUIRED');
    const noOrder = await send(c.s, 'post', '/v1/purchases/invoices', {
      ...body,
      orderId: undefined,
    }).expect(400);
    expect(noOrder.body.code).toBe('ORDER_REQUIRED');
    // Freight that was never on the order may still be added.
    const id = await c.draft({
      ...body,
      lines: [...body.lines, c.line('1', '20', { itemId: c.service })],
    });
    await c.post(id).expect(200);
    expect(await c.num(c.code)).toBe(120);
    expect(await c.num(STOCK)).toBe(0);
  });

  it('reverses a receipt until it is billed', async () => {
    const c = await orders();
    const o = await c.confirmed(c.order([c.line('10', '5')]));
    const orderLineId = o.lines[0]!.id;
    const r = await c.receive(o.id, [{ orderLineId, qty: '10' }]);
    await send(c.s, 'delete', `/v1/purchases/receipts/${r}`).expect(409);
    const reverse = (id: string, date = '2027-01-08') =>
      send(c.s, 'post', `/v1/purchases/receipts/${id}/reverse`, { date, reason: 'wrong goods' });
    expect((await reverse(r, '2027-01-01').expect(400)).body.code).toBe('REVERSAL_BEFORE_RECEIPT');
    await reverse(r).expect(200);
    await reverse(r).expect(409);
    expect(await c.num(STOCK)).toBe(0);
    expect(await c.num(GRNI)).toBe(0);
    expect((await c.one(o.id)).lines[0]!.receivedQty).toBe('0');

    const again = await c.receive(o.id, [{ orderLineId, qty: '10' }]);
    await c.post(await c.draft(await c.bill(o.id, 'R-1'))).expect(200);
    expect((await reverse(again).expect(409)).body.code).toBe('RECEIPT_BILLED');
    await c.ledgerMatches();
  });

  it('cancels an untouched order and closes a short one', async () => {
    const c = await orders();
    const o = await c.confirmed(c.order([c.line('10', '5')]));
    const orderLineId = o.lines[0]!.id;
    const act = (id: string, action: string) =>
      send(c.s, 'post', `/v1/purchases/orders/${id}/${action}`);
    await send(c.s, 'put', `/v1/purchases/orders/${o.id}`, c.order([c.line('1', '1')])).expect(409);
    await c.receive(o.id, [{ orderLineId, qty: '4' }]);
    expect((await act(o.id, 'cancel').expect(409)).body.code).toBe('ORDER_IN_PROGRESS');
    await act(o.id, 'close').expect(200);
    const late = await send(c.s, 'post', '/v1/purchases/receipts', {
      orderId: o.id,
      date: '2027-01-07',
      lines: [{ orderLineId, qty: '1' }],
    }).expect(409);
    expect(late.body.code).toBe('ORDER_NOT_CONFIRMED');
    await c.post(await c.draft(await c.bill(o.id, 'C-1'))).expect(200);

    const idle = await c.confirmed(c.order([c.line('1', '5')]));
    await act(idle.id, 'cancel').expect(200);
    await act(idle.id, 'confirm').expect(409);
  });

  it('cannot be over-received by two receipts at once', async () => {
    const c = await orders();
    const o = await c.confirmed(c.order([c.line('10', '5')]));
    const ids = await Promise.all(
      [1, 2].map(
        async () =>
          (
            await send(c.s, 'post', '/v1/purchases/receipts', {
              orderId: o.id,
              date: '2027-01-06',
              lines: [{ orderLineId: o.lines[0]!.id, qty: '10' }],
            }).expect(201)
          ).body.id as string,
      ),
    );
    const res = await Promise.all(
      ids.map((id) => send(c.s, 'post', `/v1/purchases/receipts/${id}/post`)),
    );
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await c.num(STOCK)).toBe(50);
  });

  it('waits for approval: the order, then its invoice', async () => {
    const c = await orders();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const approver = await join(c.s, 'po-approver@example.com', roleId);
    for (const docType of ['purchases.order', 'purchases.invoice']) {
      await send(c.s, 'post', '/v1/approval-policies', {
        docType,
        name: docType,
        levels: [{ approverType: 'role', approverId: roleId }],
      }).expect(201);
    }
    const decide = (requestId: string) =>
      send(approver, 'post', `/v1/approvals/requests/${requestId}/approve`, {}).expect(200);

    const id = (
      await send(c.s, 'post', '/v1/purchases/orders', c.order([c.line('10', '5')])).expect(201)
    ).body.id as string;
    const sent = await send(c.s, 'post', `/v1/purchases/orders/${id}/confirm`).expect(200);
    expect(sent.body.status).toBe('pending_approval');
    await decide(sent.body.requestId);
    const o = await c.one(id);
    expect(o.status).toBe('confirmed');

    const receipt = await c.receive(id, [{ orderLineId: o.lines[0]!.id, qty: '10' }]);
    // Two halves wait together, and each still clears its own half.
    const a = await c.draft(await c.bill(id, 'A-1', { qty: '5' }));
    const b = await c.draft(await c.bill(id, 'A-2', { qty: '5' }));
    const first = await c.post(a).expect(200);
    const second = await c.post(b).expect(200);
    expect(second.body.status).toBe('pending_approval');
    // Goods on an invoice in approval cannot be sent back or billed again.
    const blocked = await send(c.s, 'post', `/v1/purchases/receipts/${receipt}/reverse`, {
      date: '2027-01-11',
      reason: 'x',
    }).expect(409);
    expect(blocked.body.code).toBe('RECEIPT_BILLED');
    expect((await c.bill(id, 'A-3')).lines).toHaveLength(0);
    await decide(second.body.requestId);
    expect(await c.num(GRNI)).toBe(25);
    await decide(first.body.requestId);
    expect(await c.num(GRNI)).toBe(0);
    expect(await c.num(c.code)).toBe(0);
  });

  it('keeps receiving apart from ordering, and companies apart', async () => {
    const c = await orders();
    const o = await c.confirmed(c.order([c.line('10', '5')]));
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'keeper',
        nameAr: 'أمين مخزن',
        nameEn: 'Storekeeper',
        permissions: [
          'purchases.orders.view',
          'purchases.receipts.view',
          'purchases.receipts.create',
          'purchases.receipts.post',
        ],
      }).expect(201)
    ).body.id as string;
    const keeper = await join(c.s, 'po-keeper@example.com', roleId);
    await send(keeper, 'post', '/v1/purchases/orders', c.order([c.line('1', '1')])).expect(403);
    await send(keeper, 'post', `/v1/purchases/orders/${o.id}/close`).expect(403);
    await get(keeper, `/v1/purchases/orders/${o.id}/billable`).expect(403);
    const id = (
      await send(keeper, 'post', '/v1/purchases/receipts', {
        orderId: o.id,
        date: '2027-01-06',
        lines: [{ orderLineId: o.lines[0]!.id, qty: '1' }],
      }).expect(201)
    ).body.id as string;
    await send(keeper, 'post', `/v1/purchases/receipts/${id}/post`).expect(200);

    const other = await orders();
    await get(other.s, `/v1/purchases/orders/${o.id}`).expect(404);
    await get(other.s, `/v1/purchases/receipts/${id}`).expect(404);
    expect((await get(other.s, '/v1/purchases/receipts').expect(200)).body).toEqual([]);
    const stolen = await send(other.s, 'post', '/v1/purchases/receipts', {
      orderId: o.id,
      date: '2027-01-06',
      lines: [{ orderLineId: o.lines[0]!.id, qty: '1' }],
    }).expect(404);
    expect(stolen.body.code).toBe('ORDER_NOT_FOUND');
  });
});
