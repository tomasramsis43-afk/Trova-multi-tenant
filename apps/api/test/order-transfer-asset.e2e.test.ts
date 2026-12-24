import { describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  company,
  get,
  join,
  mailer,
  ownerOf,
  PASSWORD,
  send,
  tokenFromLastMail,
  useApp,
  type Co,
} from './harness.js';

useApp();

async function stock(c: Co, qty: string) {
  const id = (
    await send(c.s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: c.wh,
      date: '2027-01-02',
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: c.itemA, qty, unitCost: '5' }],
    }).expect(201)
  ).body.id;
  await send(c.s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
}

describe('closing what is left of a sales order', () => {
  it('needs an invoice, then refuses any more of them', async () => {
    const c = await company();
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id;
    const customerId = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'عميل',
        nameEn: 'Customer',
      }).expect(201)
    ).body.id;
    const id = (
      await send(c.s, 'post', '/v1/sales/orders', {
        customerId,
        warehouseId: c.wh,
        date: '2027-01-10',
        lines: [{ itemId: c.itemA, qty: '10', unitPrice: '20', taxCodeId: tax }],
      }).expect(201)
    ).body.id;
    const path = `/v1/sales/orders/${id}`;
    await send(c.s, 'post', `${path}/confirm`).expect(200);
    const close = () => send(c.s, 'post', `${path}/close`, { reason: 'العميل اكتفى' });
    expect((await close().expect(409)).body.code).toBe('ORDER_NOT_INVOICED');
    const part = { date: '2027-01-11', lines: [{ lineNo: 1, qty: '4' }] };
    await send(c.s, 'post', `${path}/convert`, part).expect(201);
    await close().expect(200);
    const doc = (await get(c.s, path).expect(200)).body;
    expect(doc).toMatchObject({ status: 'converted', closeReason: 'العميل اكتفى' });
    const more = await send(c.s, 'post', `${path}/convert`, { date: '2027-01-12' }).expect(409);
    expect(more.body.code).toBe('ORDER_CLOSED');
  });
});

describe('stock transfer documents', () => {
  it('moves nothing as a draft, then moves once and takes a number', async () => {
    const c = await company();
    const second = await c.warehouse('W2');
    await stock(c, '10');
    const body = {
      fromWarehouseId: c.wh,
      toWarehouseId: second,
      date: '2027-01-03',
      lines: [{ itemId: c.itemA, qty: '4' }],
    };
    const id = (await send(c.s, 'post', '/v1/inventory/transfers/drafts', body).expect(201)).body
      .id;
    await send(c.s, 'put', `/v1/inventory/transfers/drafts/${id}`, {
      ...body,
      lines: [{ itemId: c.itemA, qty: '3' }],
    }).expect(200);
    expect((await get(c.s, '/v1/inventory/transfers').expect(200)).body).toEqual([]);
    expect((await get(c.s, '/v1/inventory/transfers/drafts').expect(200)).body).toMatchObject([
      { id, lines: [{ qty: '3' }] },
    ]);
    const posted = (
      await send(c.s, 'post', `/v1/inventory/transfers/drafts/${id}/post`).expect(200)
    ).body;
    expect(posted.number).toMatch(/TRF/);
    await send(c.s, 'post', `/v1/inventory/transfers/drafts/${id}/post`).expect(409);
    await send(c.s, 'delete', `/v1/inventory/transfers/drafts/${id}`).expect(409);
    expect((await get(c.s, `/v1/inventory/transfers/${id}`).expect(200)).body).toMatchObject({
      number: posted.number,
      status: 'posted',
      lines: [{ code: 'A', qty: '3' }],
    });
    expect((await get(c.s, '/v1/inventory/transfers').expect(200)).body).toMatchObject([
      { id, number: posted.number, lineCount: 1 },
    ]);
  });
});

describe('a registered fixed asset', () => {
  it('is edited, and its purchase entry reversed', async () => {
    const c = await company();
    const categoryId = (
      await send(c.s, 'post', '/v1/fixed-assets/categories', {
        code: 'EQ',
        nameAr: 'أجهزة',
        nameEn: 'Equipment',
        method: 'straight_line',
        usefulLifeMonths: 12,
        assetAccountId: c.acc['1201'],
        accumulatedAccountId: c.acc['1202'],
        expenseAccountId: c.pick('expense'),
      }).expect(201)
    ).body.id;
    const body = {
      categoryId,
      branchId: c.branch,
      code: 'FA-1',
      name: 'Laptop',
      acquisitionDate: '2027-01-15',
      cost: '1000',
      sourceAccountId: c.acc['1101'],
    };
    const id = (await send(c.s, 'post', '/v1/fixed-assets/assets', body).expect(201)).body.id;
    const path = `/v1/fixed-assets/assets/${id}`;
    await send(c.s, 'patch', path, { name: 'Server', salvageValue: '50' }).expect(200);
    const locked = await send(c.s, 'patch', path, { cost: '900' }).expect(409);
    expect(locked.body.code).toBe('ASSET_HAS_PURCHASE');
    await send(c.s, 'post', `${path}/reverse-purchase`, { reason: 'wrong cost' }).expect(200);
    expect((await get(c.s, path).expect(200)).body).toMatchObject({
      name: 'Server',
      status: 'reversed',
    });
    const balance = (
      await get(c.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200)
    ).body.rows.find((r: { code: string }) => r.code === '1201');
    expect(Number(balance?.closing ?? 0)).toBe(0);
    await send(c.s, 'post', `${path}/reverse-purchase`, { reason: 'twice' }).expect(409);
    // The code is free again.
    await send(c.s, 'post', '/v1/fixed-assets/assets', { ...body, cost: '900' }).expect(201);
  });
});

describe('server mail', () => {
  it('is written in the language of the account', async () => {
    const server = app.getHttpServer();
    const email = 'english@mail.example.com';
    await request(server)
      .post('/v1/auth/register')
      .send({ email, password: PASSWORD, locale: 'en' })
      .expect(202);
    const last = () => mailer.sent.filter((m) => m.to === email).at(-1)!;
    expect(last().subject).toBe('Confirm your email on Trova');
    await request(server)
      .post('/v1/auth/verify-email')
      .send({ token: tokenFromLastMail(email) })
      .expect(200);
    await request(server).post('/v1/auth/forgot-password').send({ email }).expect(202);
    expect(last().subject).toBe('Reset your Trova password');

    // An invitation takes the invited account's language, else the inviter's: Arabic here.
    const boss = await ownerOf('boss@mail.example.com', 'شركة');
    const auditor = boss.roles.auditor!;
    await join(boss.s, 'arabic@mail.example.com', auditor);
    await send(boss.s, 'post', '/v1/invitations', {
      email,
      roleId: auditor,
      scopeType: 'tenant',
    }).expect(201);
    expect(last().subject).toContain('Invitation to join');
  });
});
