import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { app, company, get, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
    token: string;
  };

async function restaurant() {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  const tax = await post(s, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = await post(s, '/v1/inventory/items', {
    sku: 'BURGER',
    nameAr: 'برجر',
    nameEn: 'Burger',
    baseUnit: 'pcs',
    isStocked: false,
    salePriceGross: '23',
    saleTaxCodeId: tax.id,
  });
  const section = (await post(s, '/v1/restaurant/sections', { name: 'الأكل' })).id;
  await post(s, '/v1/restaurant/menu-items', { itemId: item.id, sectionId: section });
  const area = (await post(s, '/v1/restaurant/areas', { branchId: c.branch, name: 'صالة' })).id;
  const table = (await post(s, '/v1/restaurant/tables', { areaId: area, name: '7', seats: 4 })).id;
  const { token } = (await send(s, 'post', `/v1/restaurant/tables/${table}/qr`, {}).expect(200))
    .body as { token: string };
  return { c, item: item.id, table, token, tax: tax.id };
}

const open = (token: string, path = '') =>
  request(app.getHttpServer()).get(`/v1/public/table-menu${path}`).set('x-table-token', token);
const ask = (token: string, body: object) =>
  request(app.getHttpServer())
    .post('/v1/public/table-menu/requests')
    .set('x-table-token', token)
    .send(body);

interface Pending {
  id: string;
  tableName: string;
  lines: { name: string; qty: number }[];
}
const pending = async (c: Co) =>
  (await get(c.s, `/v1/restaurant/qr-requests?branchId=${c.branch}`).expect(200)).body as Pending[];

describe('table QR menu', () => {
  it('shows the menu to a guest and nothing about the business', async () => {
    const { token } = await restaurant();
    const page = (await open(token).expect(200)).body;
    expect(page.table).toBe('7');
    expect(page.sections[0].items).toEqual([
      expect.objectContaining({ name: 'برجر', price: '23', withTax: true }),
    ]);
    expect(JSON.stringify(page)).not.toContain('sku');
    await open('x'.repeat(32)).expect(404);
    await open('').expect(404);
  });

  it('holds a request until staff accept it into the table’s order', async () => {
    const { c, item, token } = await restaurant();
    const id = randomUUID();
    const body = { id, lines: [{ itemId: item, qty: 2 }], note: 'بدون بصل' };
    expect((await ask(token, body).expect(201)).body.status).toBe('pending');
    // The same send again is one request.
    await ask(token, body).expect(201);
    const waiting = await pending(c);
    expect(waiting).toEqual([
      expect.objectContaining({ tableName: '7', lines: [expect.objectContaining({ qty: 2 })] }),
    ]);
    const { orderId } = (
      await send(c.s, 'post', `/v1/restaurant/qr-requests/${id}/accept`, {}).expect(200)
    ).body as { orderId: string };
    const order = (await get(c.s, `/v1/restaurant/orders/${orderId}`).expect(200)).body as {
      tableName: string;
      lines: { status: string; qty: number }[];
    };
    expect(order.tableName).toBe('7');
    expect(order.lines).toEqual([expect.objectContaining({ status: 'new', qty: 2 })]);
    expect((await open(token, `/requests/${id}`).expect(200)).body.status).toBe('accepted');
    await send(c.s, 'post', `/v1/restaurant/qr-requests/${id}/accept`, {}).expect(409);
  });

  it('turns requests down, caps a table, and retires an old print', async () => {
    const { c, item, table, token } = await restaurant();
    const lines = [{ itemId: item, qty: 1 }];
    const first = randomUUID();
    await ask(token, { id: first, lines }).expect(201);
    for (let n = 0; n < 4; n += 1) await ask(token, { id: randomUUID(), lines }).expect(201);
    app.get(RateLimiter).clear();
    expect((await ask(token, { id: randomUUID(), lines }).expect(409)).body.code).toBe(
      'QR_TOO_MANY',
    );
    await send(c.s, 'post', `/v1/restaurant/qr-requests/${first}/reject`, {}).expect(204);
    expect((await open(token, `/requests/${first}`).expect(200)).body.status).toBe('rejected');
    await ask(token, { id: randomUUID(), lines: [{ itemId: randomUUID(), qty: 1 }] }).expect(409);
    await send(c.s, 'post', `/v1/restaurant/tables/${table}/qr`, { renew: true }).expect(200);
    await open(token).expect(404);
  });

  it('refuses a choice the dish could never be cooked with', async () => {
    const { c, token, tax } = await restaurant();
    const group = await post(c.s, '/v1/restaurant/option-groups', {
      name: 'التسوية',
      minChoices: 1,
      maxChoices: 1,
      options: [{ name: 'وسط' }],
    });
    const item = await post(c.s, '/v1/inventory/items', {
      sku: 'STEAK',
      nameAr: 'ستيك',
      nameEn: 'Steak',
      baseUnit: 'pcs',
      isStocked: false,
      salePriceGross: '50',
      saleTaxCodeId: tax,
    });
    const section = await post(c.s, '/v1/restaurant/sections', { name: 'المشاوي' });
    await post(c.s, '/v1/restaurant/menu-items', {
      itemId: item.id,
      sectionId: section.id,
      groupIds: [group.id],
    });
    const lines = (optionIds: string[]) => [{ itemId: item.id, qty: 1, optionIds }];
    await ask(token, { id: randomUUID(), lines: lines([]) }).expect(409);
    await ask(token, { id: randomUUID(), lines: lines([randomUUID()]) }).expect(409);
    const page = (await open(token).expect(200)).body as {
      groups: { options: { id: string }[] }[];
    };
    const chosen = page.groups[0]!.options[0]!.id;
    await ask(token, { id: randomUUID(), lines: lines([chosen, chosen]) }).expect(409);
    await ask(token, { id: randomUUID(), lines: lines([chosen]) }).expect(201);
  });
});
