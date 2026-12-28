import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

/** The company's day, not UTC's: the two differ for three hours each night in Riyadh. */
const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    Date.now() + offset * 86_400_000,
  );

async function setup() {
  const c = await company('2026-01-01');
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const taxId = (
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'ضريبة 15',
      nameEn: 'VAT 15',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const med = async (sku: string) =>
    (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'box',
        tracking: 'batch',
        salePriceGross: '115',
        saleTaxCodeId: taxId,
      }).expect(201)
    ).body.id as string;
  const a = await med('M1');
  const draft = await send(c.s, 'post', '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: day(0),
    offsetAccountId: c.pick('expense'),
    lines: [
      { itemId: a, qty: '1', unitCost: '50', lotCode: 'SOON', expiryDate: day(20) },
      { itemId: a, qty: '5', unitCost: '50', lotCode: 'LATE', expiryDate: day(300) },
      { itemId: a, qty: '9', unitCost: '50', lotCode: 'DEAD', expiryDate: day(-3) },
    ],
  }).expect(201);
  await send(c.s, 'post', `/v1/inventory/adjustments/${draft.body.id}/post`).expect(200);
  const insurer = (
    await send(c.s, 'post', '/v1/pharmacy/insurers', {
      name: 'تأمين',
      copayPercent: 20,
      copayMax: '30',
    }).expect(201)
  ).body.id as string;
  return { c, a, insurer };
}

const sale = (c: Co, insurerId: string, itemId: string, over: object = {}) => ({
  insurerId,
  warehouseId: c.wh,
  lines: [{ itemId, qty: '2' }],
  requestId: randomUUID(),
  patientName: 'مريض',
  memberNo: 'M-7',
  accountId: c.acc['1101'],
  total: '230',
  patientShare: '30',
  picked: [
    { itemId, qty: '1', lotCode: 'SOON' },
    { itemId, qty: '1', lotCode: 'LATE' },
  ],
  ...over,
});

describe('pharmacy: dispensing on insurance', () => {
  it('takes the oldest batch in date first and splits the bill with the insurer', async () => {
    const { c, a, insurer } = await setup();
    const quote = (
      await send(c.s, 'post', '/v1/pharmacy/insurance/quote', {
        insurerId: insurer,
        warehouseId: c.wh,
        lines: [{ itemId: a, qty: '2' }],
      }).expect(200)
    ).body;
    expect(quote.lines.map((l: { lotCode: string; qty: string }) => [l.lotCode, l.qty])).toEqual([
      ['SOON', '1'],
      ['LATE', '1'],
    ]);
    expect([quote.total, quote.patientShare, quote.insurerShare]).toEqual(['230', '30.00', '200']);

    const body = sale(c, insurer, a);
    const made = (await send(c.s, 'post', '/v1/pharmacy/insurance/sales', body).expect(201)).body;
    const again = (await send(c.s, 'post', '/v1/pharmacy/insurance/sales', body).expect(201)).body;
    expect(again).toMatchObject({ invoiceId: made.invoiceId, replayed: true });

    const rows = (await get(c.s, `/v1/pharmacy/claims?from=${day(-1)}&to=${day(1)}`).expect(200))
      .body;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ patient: 'مريض', memberNo: 'M-7', status: 'open' });
    expect(Number(rows[0].amount)).toBe(230);
    expect(Number(rows[0].owed)).toBe(200);
  });

  it('refuses a changed share, expired stock and a patient not paying', async () => {
    const { c, a, insurer } = await setup();
    const post = (over: object) =>
      send(c.s, 'post', '/v1/pharmacy/insurance/sales', sale(c, insurer, a, over));
    expect((await post({ patientShare: '1' }).expect(409)).body.code).toBe('SHARE_CHANGED');
    expect((await post({ lines: [{ itemId: a, qty: '7' }] }).expect(409)).body.code).toBe(
      'INSUFFICIENT_STOCK',
    );
    expect((await post({ accountId: undefined }).expect(400)).body.code).toBe('ACCOUNT_INVALID');
    const none = await get(c.s, `/v1/pharmacy/claims?from=${day(-1)}&to=${day(1)}`).expect(200);
    expect(none.body).toEqual([]);
  });

  it('refuses a bill or batches that changed, and queues two counters', async () => {
    const { c, a, insurer } = await setup();
    const post = (over: object) =>
      send(c.s, 'post', '/v1/pharmacy/insurance/sales', sale(c, insurer, a, over));
    expect((await post({ total: '115' }).expect(409)).body.code).toBe('SHARE_CHANGED');
    expect(
      (await post({ picked: [{ itemId: a, qty: '2', lotCode: 'LATE' }] }).expect(409)).body.code,
    ).toBe('SHARE_CHANGED');
    const one = {
      lines: [{ itemId: a, qty: '1' }],
      total: '115',
      patientShare: '23.00',
      picked: [{ itemId: a, qty: '1', lotCode: 'SOON' }],
    };
    const both = await Promise.all([post(one), post(one)]);
    // One takes the last box of the first batch; the other is told the batch changed.
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('SHARE_CHANGED');

    const items = (
      await get(c.s, `/v1/pharmacy/insurance/items?warehouseId=${c.wh}&q=M1`).expect(200)
    ).body;
    expect(items.map((i: { itemId: string }) => i.itemId)).toEqual([a]);
    const { warehouses } = (await get(c.s, '/v1/pharmacy/insurance/options').expect(200)).body;
    const codes = warehouses[0].accounts.map((x: { id: string }) => x.id);
    expect(codes).toContain(c.acc['1101']);
  });

  it('flags the patient money of a reversed receipt', async () => {
    const { c, a, insurer } = await setup();
    await send(c.s, 'post', '/v1/pharmacy/insurance/sales', sale(c, insurer, a)).expect(201);
    const receipts = (await get(c.s, '/v1/sales/receipts').expect(200)).body;
    const list = Array.isArray(receipts) ? receipts : receipts.rows;
    await send(c.s, 'post', `/v1/sales/receipts/${list[0].id}/reverse`, {
      date: day(0),
      reason: 'خطأ',
    }).expect(200);
    const [row] = (await get(c.s, `/v1/pharmacy/claims?from=${day(-1)}&to=${day(1)}`).expect(200))
      .body;
    expect([Number(row.owed), Number(row.patientDue)]).toEqual([200, 30]);
  });

  it('needs the right to dispense, and keeps companies apart', async () => {
    const { c, a, insurer } = await setup();
    const viewer = await member(c, 'v@example.com', ['pharmacy.drugs.view']);
    await get(viewer, '/v1/pharmacy/insurers').expect(403);
    await send(viewer, 'post', '/v1/pharmacy/insurance/sales', sale(c, insurer, a)).expect(403);
    const other = await setup();
    await send(
      other.c.s,
      'post',
      '/v1/pharmacy/insurance/sales',
      sale(other.c, insurer, other.a),
    ).expect(409);
  });
});
