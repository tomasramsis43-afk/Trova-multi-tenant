import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp } from './harness.js';

useApp();

const day = (offset = 0) =>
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
  const med = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'TRM',
      nameAr: 'ترامادول',
      nameEn: 'Tramadol',
      baseUnit: 'box',
      tracking: 'batch',
      salePriceGross: '115',
      saleTaxCodeId: taxId,
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', `/v1/pharmacy/drugs/${med}`, {
    ingredient: 'tramadol',
    prescription: true,
    controlled: true,
  }).expect(200);
  const draft = await send(c.s, 'post', '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: day(),
    offsetAccountId: c.pick('expense'),
    lines: [{ itemId: med, qty: '10', unitCost: '50', lotCode: 'L1', expiryDate: day(300) }],
  }).expect(201);
  await send(c.s, 'post', `/v1/inventory/adjustments/${draft.body.id}/post`).expect(200);
  const insurer = (
    await send(c.s, 'post', '/v1/pharmacy/insurers', { name: 'تأمين', copayPercent: 0 }).expect(201)
  ).body.id as string;
  return { c, med, insurer, taxId };
}

const RX = { rxNumber: 'RX-9', doctor: 'د. سالم', recipientName: 'أحمد', recipientId: '1020' };

describe('pharmacy: the controlled medicines register', () => {
  it('refuses a controlled medicine without its data, and registers it with them', async () => {
    const { c, med, insurer } = await setup();
    const body = {
      insurerId: insurer,
      warehouseId: c.wh,
      lines: [{ itemId: med, qty: '2' }],
      requestId: randomUUID(),
      patientName: 'مريض',
      total: '230',
      patientShare: '0',
      picked: [{ itemId: med, qty: '2', lotCode: 'L1' }],
    };
    for (const rx of [undefined, { ...RX, recipientId: undefined }]) {
      const refused = await send(c.s, 'post', '/v1/pharmacy/insurance/sales', {
        ...body,
        ...(rx ? { rx } : {}),
      }).expect(400);
      expect(refused.body.code).toBe('RX_REQUIRED');
    }
    const sold = await send(c.s, 'post', '/v1/pharmacy/insurance/sales', {
      ...body,
      rx: RX,
    }).expect(201);

    const listed = (await get(c.s, '/v1/pharmacy/controlled').expect(200)).body;
    expect(listed).toMatchObject([{ itemId: med, name: 'ترامادول' }]);
    const reg = (
      await get(
        c.s,
        `/v1/pharmacy/controlled/register?itemId=${med}&from=${day()}&to=${day()}`,
      ).expect(200)
    ).body;
    expect(Number(reg.opening)).toBe(0);
    expect(Number(reg.closing)).toBe(8);
    expect(reg.rows).toHaveLength(2);
    expect(reg.rows[1]).toMatchObject({
      kind: 'sale_issue',
      number: sold.body.number,
      invoiceId: sold.body.invoiceId,
      missing: false,
      ...RX,
    });
    expect(Number(reg.rows[1].balance)).toBe(8);
    expect(Number(reg.rows[0].balance)).toBe(10);
    // The next day opens with what this one closed with.
    const next = (
      await get(
        c.s,
        `/v1/pharmacy/controlled/register?itemId=${med}&from=${day(1)}&to=${day(1)}`,
      ).expect(200)
    ).body;
    expect([Number(next.opening), Number(next.closing), next.rows.length]).toEqual([8, 8, 0]);
  });

  it('shows a sale made on the sales screen as missing its data until it is completed', async () => {
    const { c, med, taxId } = await setup();
    const customer = (
      await send(c.s, 'post', '/v1/sales/customers', {
        nameAr: 'عميل',
        nameEn: 'C',
        code: 'C1',
      }).expect(201)
    ).body.id as string;
    const invoice = (
      await send(c.s, 'post', '/v1/sales/invoices', {
        customerId: customer,
        warehouseId: c.wh,
        date: day(),
        lines: [{ itemId: med, qty: '1', unitPrice: '100', taxCodeId: taxId, lotCode: 'L1' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/sales/invoices/${invoice}/post`).expect(200);

    const path = `/v1/pharmacy/controlled/register?itemId=${med}&from=${day()}&to=${day()}`;
    const before = (await get(c.s, path).expect(200)).body;
    expect(before.rows[1]).toMatchObject({ missing: true, invoiceId: invoice, party: 'عميل' });
    await send(c.s, 'put', `/v1/pharmacy/controlled/records/${invoice}`, {
      rxNumber: 'RX-1',
    }).expect(400);
    await send(c.s, 'put', `/v1/pharmacy/controlled/records/${invoice}`, RX).expect(200);
    const after = (await get(c.s, path).expect(200)).body;
    expect(after.rows[1]).toMatchObject({ missing: false, ...RX });
    // A correction keeps what it replaced.
    await send(c.s, 'put', `/v1/pharmacy/controlled/records/${invoice}`, {
      ...RX,
      doctor: 'د. منى',
    }).expect(200);
    const corrected = (await get(c.s, path).expect(200)).body.rows[1];
    expect(corrected.history).toMatchObject([{ doctor: RX.doctor }]);
    // Sold while controlled: neither the mark nor the medicine's details come off.
    const off = await send(c.s, 'put', `/v1/pharmacy/drugs/${med}`, {
      ingredient: 'tramadol',
      controlled: false,
    }).expect(409);
    expect(off.body.code).toBe('CONTROLLED_HAS_SALES');
    await send(c.s, 'delete', `/v1/pharmacy/drugs/${med}`).expect(409);
  });

  it('keeps the register to its permissions and to its own company', async () => {
    const { c, med } = await setup();
    const path = `/v1/pharmacy/controlled/register?itemId=${med}&from=${day()}&to=${day()}`;
    const cashier = await member(c, 'cashier@example.com', ['pharmacy.drugs.view']);
    await get(cashier, path).expect(403);
    await get(cashier, '/v1/pharmacy/controlled').expect(403);
    const other = await setup();
    await get(other.c.s, path).expect(404);
  });
});
