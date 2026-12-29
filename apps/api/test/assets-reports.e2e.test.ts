import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ASSETS_REPORTS } from '../src/reports/assets.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import {
  app,
  company,
  db,
  get,
  member,
  PASSWORD,
  send,
  sessOf,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

/** Sets what no API call can, as superuser in the throwaway database. */
async function sql(text: string, params: unknown[]) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(text, params);
  } finally {
    await client.end();
  }
}

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = ''): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const YEAR = 'from=2027-01-01&to=2027-12-31';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const SPRING = 'from=2027-03-01&to=2027-05-31';
const query = (id: string) =>
  ASSETS_REPORTS.find((r) => r.id === id)!.period === 'now' ? '' : YEAR;
const IDS = ASSETS_REPORTS.map((r) => r.id);

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** Assets bought, carried over, sold and taken back; cheques cleared, returned and waiting. */
async function books() {
  const c = await company();
  const second = (await post(c, '/v1/branches', { code: 'B2', nameAr: 'جدة', nameEn: 'Jeddah' }))
    .id;
  const category = async (code: string, nameAr: string, usefulLifeMonths: number) =>
    (
      await post(c, '/v1/fixed-assets/categories', {
        code,
        nameAr,
        nameEn: code,
        method: 'straight_line',
        usefulLifeMonths,
        assetAccountId: c.acc['1201'],
        accumulatedAccountId: c.acc['1202'],
        expenseAccountId: c.pick('expense'),
      })
    ).id;
  const devices = await category('EQ', 'أجهزة', 3);
  const furniture = await category('FUR', 'أثاث', 10);
  const asset = async (code: string, categoryId: string, over: object) =>
    (
      await post(c, '/v1/fixed-assets/assets', {
        categoryId,
        branchId: c.branch,
        code,
        name: code,
        ...over,
      })
    ).id;
  const bought = (acquisitionDate: string, cost: string) => ({
    acquisitionDate,
    cost,
    sourceAccountId: c.acc['1101'],
  });
  await asset('FA-1', devices, { ...bought('2027-01-15', '1000'), salvageValue: '100' });
  const desk = await asset('FA-2', furniture, bought('2027-01-10', '2000'));
  const old = await asset('FA-3', furniture, {
    branchId: second,
    acquisitionDate: '2026-06-01',
    cost: '5000',
    openingAccumulated: '1000',
    openingMonths: 2,
    depreciationStart: '2027-02-01',
  });
  const mistake = await asset('FA-4', furniture, bought('2027-01-20', '700'));
  await post(c, `/v1/fixed-assets/assets/${mistake}/reverse-purchase`, { reason: 'خطأ' });

  const depreciate = async (month: string) =>
    (
      (await post(c, '/v1/fixed-assets/depreciation', { month })) as unknown as {
        runs: { id: string }[];
      }
    ).runs;
  for (const month of ['2027-02', '2027-03', '2027-04']) await depreciate(month);
  for (const run of await depreciate('2027-05')) {
    await post(c, `/v1/fixed-assets/depreciation/${run.id}/reverse`, { reason: 'خطأ' });
  }
  const dispose = (id: string, proceeds: string) =>
    post(c, `/v1/fixed-assets/assets/${id}/dispose`, {
      date: '2027-05-20',
      proceeds,
      proceedsAccountId: c.acc['1101'],
      gainLossAccountId: c.pick('revenue'),
      reason: 'بيع',
    });
  await dispose(desk, '1500');
  await dispose(old, '100');
  await post(c, `/v1/fixed-assets/assets/${old}/reverse-disposal`, { reason: 'خطأ' });
  // Entered late on 4 June UTC, which is already 5 June in the company.
  await sql(`UPDATE assets SET created_at = '2027-06-04T22:30:00Z' WHERE id = $1`, [old]);

  const customer = (
    await post(c, '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل الشيكات',
      nameEn: 'Customer',
      phone: '0500000009',
      paymentTermsDays: 30,
    })
  ).id;
  const supplier = (
    await post(c, '/v1/purchases/suppliers', {
      code: 'V1',
      nameAr: 'مورد الشيكات',
      nameEn: 'Vendor',
      paymentTermsDays: 30,
    })
  ).id;
  const cheque = (number: string, dueDate: string) => ({ number, bankName: 'بنك', dueDate });
  const receive = async (number: string, amount: string, due: string, branchId = c.branch) =>
    (
      await post(c, '/v1/sales/receipts', {
        requestId: randomUUID(),
        customerId: customer,
        branchId,
        date: '2027-01-11',
        amount,
        cheque: cheque(number, due),
      })
    ).id;
  const give = async (number: string, amount: string, due: string) =>
    (
      await post(c, '/v1/purchases/payments', {
        requestId: randomUUID(),
        supplierId: supplier,
        branchId: c.branch,
        date: '2027-01-11',
        amount,
        cheque: cheque(number, due),
      })
    ).id;
  const clear = (path: string, date: string) =>
    post(c, `${path}/clear`, { date, accountId: c.acc['1102'] });
  await clear(`/v1/sales/receipts/${await receive('R-1', '500', '2027-03-01')}`, '2027-03-01');
  const returned = await receive('R-2', '200', '2027-03-10');
  await post(c, `/v1/sales/receipts/${returned}/reverse`, {
    date: '2027-03-12',
    reason: 'رصيد غير كاف',
  });
  await receive('R-3', '300', '2027-04-15');
  await receive('R-4', '70', '2027-04-20', second);
  await clear(`/v1/purchases/payments/${await give('P-1', '400', '2027-03-05')}`, '2027-03-05');
  await give('P-2', '150', '2027-05-01');
  const todays = await give('P-3', '40', '2027-12-01');
  await sql('UPDATE cheques SET due_date = $1 WHERE payment_id = $2', [TODAY, todays]);
  return { ...c, second };
}

async function branchMember(c: Co, branchId: string): Promise<Sess> {
  const role = await post(c, '/v1/roles', {
    key: 'r_branch_fa',
    nameAr: 'فرع',
    nameEn: 'Branch',
    permissions: ['fixed_assets.assets.view', 'sales.receipts.view', 'sales.customers.view'],
  });
  const email = 'branch-fa@example.com';
  await send(c.s, 'post', '/v1/invitations', {
    email,
    roleId: role.id,
    scopeType: 'branch',
    scopeId: branchId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  const server = app.getHttpServer();
  await request(server).post('/v1/auth/register').send({ email, password: PASSWORD }).expect(202);
  await request(server)
    .post('/v1/auth/verify-email')
    .send({ token: tokenFromLastMail(email) })
    .expect(200);
  const s = sessOf(
    await request(server).post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200),
  );
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

describe('the reports of fixed assets and cheques', () => {
  it('follows the books through reversals, a sale and a returned cheque', async () => {
    const c = await books();

    const register = await read(c.s, 'asset-register', SPRING);
    expect(
      register.rows.map((r) => [r.code, r.before, r.period, r.accumulated, r.bookValue]),
    ).toEqual([
      ['FA-3', '1500.00', '1000.00', '2500.00', '2500.00'],
      ['FA-1', '300.00', '600.00', '900.00', '100.00'],
    ]);
    expect(register.totals).toEqual({
      cost: '6000',
      before: '1800',
      period: '1600',
      accumulated: '3400',
      bookValue: '2600',
    });
    // Before the sale the desk is still in the register.
    const april = await read(c.s, 'asset-register', 'from=2027-04-01&to=2027-04-30');
    expect(april.rows.find((r) => r.code === 'FA-2')).toMatchObject({
      before: '400.00',
      period: '200.00',
      bookValue: '1400.00',
    });

    const depreciation = await read(c.s, 'asset-depreciation', SPRING);
    expect(depreciation.totals).toEqual({ depreciation: '2000' });
    expect(depreciation.rows).toHaveLength(3);
    expect(depreciation.rows).toContainEqual({
      category: 'أثاث',
      branch: 'جدة',
      assets: 1,
      months: 2,
      depreciation: '1000.00',
    });

    // The opening depreciation of FA-3 is not known before it started in the program.
    const january = await read(c.s, 'asset-register', 'from=2027-01-01&to=2027-01-31');
    expect(january.rows.find((r) => r.code === 'FA-3')).toMatchObject({
      cost: '5000.00',
      before: null,
      accumulated: null,
      bookValue: null,
    });
    expect(january.totals).toMatchObject({ cost: '8000', accumulated: '0', bookValue: '3000' });

    // Land: nothing is depreciated and nothing is left above its residual value.
    await sql(
      `INSERT INTO assets (id, tenant_id, category_id, branch_id, code, name, acquisition_date,
          depreciation_start, method, useful_life_months, cost, salvage_value, accumulated,
          months_depreciated, created_by, created_at)
       SELECT gen_random_uuid(), tenant_id, category_id, branch_id, 'LAND', 'أرض',
          acquisition_date, depreciation_start, method, useful_life_months, 900, 900, 0, 0,
          created_by, '2025-01-01' FROM assets WHERE tenant_id = $1 AND code = 'FA-1'`,
      [c.o.companyId],
    );

    const moves = await read(c.s, 'asset-movements', 'from=2027-01-01&to=2027-12-31');
    expect(moves.rows.map((r) => [r.code, r.kind, r.added, r.disposed, r.gain])).toEqual([
      ['FA-2', 'purchased', '2000.00', null, null],
      ['FA-1', 'purchased', '1000.00', null, null],
      ['FA-2', 'disposed', null, '2000.00', '100.00'],
      ['FA-3', 'registered', '5000.00', null, null],
    ]);
    expect(moves.totals).toEqual({
      added: '8000',
      disposed: '2000',
      accumulated: '600',
      proceeds: '1500',
      gain: '100',
    });

    expect((await read(c.s, 'asset-fully-depreciated')).rows).toEqual([
      expect.objectContaining({
        code: 'FA-1',
        cost: '1000.00',
        salvage: '100.00',
        accumulated: '900.00',
        bookValue: '100.00',
      }),
    ]);

    expect(moves.rows.at(-1)).toMatchObject({ day: '2027-06-05' });
    expect((await read(c.s, 'asset-movements', 'from=2026-01-01&to=2026-12-31')).rows).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ code: 'FA-3' })]),
    );

    const todays = await read(c.s, 'cheque-issued', `from=${TODAY}&to=${TODAY}`);
    expect(todays.rows).toEqual([
      expect.objectContaining({ number: 'P-3', status: 'due_today', open: '40.00' }),
    ]);

    const received = await read(c.s, 'cheque-received', YEAR);
    expect(received.rows.map((r) => [r.number, r.status, r.amount, r.open])).toEqual([
      ['R-1', 'cleared', '500.00', '0.00'],
      ['R-2', 'bounced', '200.00', '0.00'],
      ['R-3', 'pending', '300.00', '300.00'],
      ['R-4', 'pending', '70.00', '70.00'],
    ]);
    expect(received.totals).toEqual({ open: '370' });
    expect(received.figures).toEqual({ total: '870.00', cleared: '500.00' });

    const issued = await read(c.s, 'cheque-issued', YEAR);
    expect(issued.rows.map((r) => [r.number, r.status, r.open, r.party])).toEqual([
      ['P-1', 'cleared', '0.00', 'مورد الشيكات'],
      ['P-2', 'pending', '150.00', 'مورد الشيكات'],
    ]);
    expect(issued.figures).toEqual({ total: '550.00', cleared: '400.00' });

    expect((await read(c.s, 'cheque-returned', YEAR)).rows).toEqual([
      expect.objectContaining({
        day: '2027-03-12',
        number: 'R-2',
        party: 'عميل الشيكات',
        phone: '0500000009',
        reason: 'رصيد غير كاف',
        amount: '200.00',
      }),
    ]);

    const outsider = await member(c, 'no-fa@example.com', ['sales.invoices.view']);
    for (const id of IDS) await get(outsider, `/v1/reports/${id}?${query(id)}`).expect(403);
    // Receipts without the customers' permission would name them.
    const blind = await member(c, 'blind-fa@example.com', ['sales.receipts.view']);
    await get(blind, `/v1/reports/cheque-received?${YEAR}`).expect(403);

    const local = await branchMember(c, c.second);
    expect((await read(local, 'asset-register', SPRING)).rows.map((r) => r.code)).toEqual(['FA-3']);
    expect((await read(local, 'asset-depreciation', SPRING)).totals.depreciation).toBe('1000');
    expect((await read(local, 'asset-movements', YEAR)).rows.map((r) => r.code)).toEqual(['FA-3']);
    expect((await read(local, 'asset-fully-depreciated')).rows).toEqual([]);
    expect((await read(local, 'cheque-received', YEAR)).rows.map((r) => r.number)).toEqual(['R-4']);
    expect((await read(local, 'cheque-returned', YEAR)).rows).toEqual([]);
    await get(local, `/v1/reports/asset-register?${YEAR}&branchId=${c.branch}`).expect(403);

    const other = await company();
    for (const id of IDS) expect((await read(other.s, id, query(id))).rows, id).toEqual([]);
  }, 120_000);
});
