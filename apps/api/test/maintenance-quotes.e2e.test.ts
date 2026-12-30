import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

const API = '/v1/maintenance';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

async function setup() {
  const c = await company(`${TODAY.slice(0, 4)}-01-01`);
  const made = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  const customer = await made('/v1/sales/customers', { code: 'C1', nameAr: 'عميل', nameEn: 'Cl' });
  const device = await made(`${API}/equipment`, {
    name: 'AC',
    branchId: c.branch,
    customerId: customer,
  });
  const taxCodeId = await made('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const order = () => made(`${API}/orders`, { equipmentId: device, title: 'Leak' });
  const body = {
    lines: [
      { description: 'ضاغط', qty: '1', unitPrice: '1000' },
      { description: 'أجور', qty: '2', unitPrice: '50' },
    ],
    taxCodeId,
    pricesIncludeTax: false,
    validUntil: TODAY,
  };
  const seen = async (id: string, s = c.s) =>
    (await get(s, `${API}/orders/${id}`).expect(200)).body.quote;
  return { ...c, made, customer, device, order, body, seen };
}

describe('maintenance quotes', () => {
  it('holds the work until the customer answers, then lets it through', async () => {
    const c = await setup();
    const id = await c.order();
    const path = `${API}/orders/${id}/quote`;
    const quote = await c.made(path, c.body);
    expect(await c.seen(id)).toMatchObject({ status: 'pending', total: '1265' });
    expect((await send(c.s, 'post', path, c.body)).body.code).toBe('QUOTE_EXISTS');
    for (const step of ['start', 'finish']) {
      const held = await send(c.s, 'post', `${API}/orders/${id}/${step}`, { date: TODAY });
      expect(held.body.code).toBe('QUOTE_PENDING');
    }
    const decide = (b: object, q = quote) => send(c.s, 'post', `${path}/${q}/decision`, b);
    expect((await decide({ approved: true })).body.code).toBe('APPROVER_REQUIRED');
    await decide({ approved: true, approverName: 'سالم', method: 'phone' }).expect(200);
    await send(c.s, 'post', `${API}/orders/${id}/start`, { date: TODAY }).expect(200);
    expect((await send(c.s, 'delete', `${path}/${quote}`)).body.code).toBe('QUOTE_DECIDED');
  });

  it('keeps a refused quote aside and takes a new one, which may be withdrawn', async () => {
    const c = await setup();
    const id = await c.order();
    const path = `${API}/orders/${id}/quote`;
    const first = await c.made(path, c.body);
    await send(c.s, 'post', `${path}/${first}/decision`, {
      approved: false,
      reason: 'غالي',
    }).expect(200);
    expect(await c.seen(id)).toMatchObject({ status: 'rejected', reason: 'غالي' });
    const second = await c.made(path, c.body);
    await send(c.s, 'delete', `${path}/${second}`).expect(204);
    expect((await c.seen(id)).status).toBe('rejected');
    const past = await send(c.s, 'post', path, { ...c.body, validUntil: '2020-01-01' });
    expect(past.body.code).toBe('QUOTE_DATE_PAST');
  });

  it('shows the technician the state only, and keeps other companies out', async () => {
    const c = await setup();
    const id = await c.order();
    const tech = await member(c as Co, 'quote-tech@example.com', ['maintenance.orders.report']);
    const techId = (await get(c.s, `${API}/options`).expect(200)).body.people.find(
      (p: { email: string }) => p.email === 'quote-tech@example.com',
    ).userId;
    await send(c.s, 'patch', `${API}/orders/${id}`, { assigneeId: techId }).expect(200);
    const quote = await c.made(`${API}/orders/${id}/quote`, c.body);
    expect(await c.seen(id, tech)).toEqual({ status: 'pending' });
    await send(tech, 'post', `${API}/orders/${id}/quote/${quote}/decision`, {
      approved: false,
    }).expect(403);
    const other = await setup();
    await send(other.s, 'post', `${API}/orders/${id}/quote`, other.body).expect(404);
  });

  it('splits a tax-inclusive quote as the invoice does', async () => {
    const c = await setup();
    const id = await c.order();
    await c.made(`${API}/orders/${id}/quote`, {
      ...c.body,
      lines: [{ description: 'x', qty: '1', unitPrice: '115' }],
      pricesIncludeTax: true,
    });
    expect(await c.seen(id)).toMatchObject({ net: '100', tax: '15', total: '115' });
  });

  it('bills the approved quote, and only an approved one', async () => {
    const c = await setup();
    const id = await c.order();
    const path = `${API}/orders/${id}/quote`;
    const quote = await c.made(path, c.body);
    await send(c.s, 'post', `${path}/${quote}/decision`, {
      approved: true,
      approverName: 'سالم',
      method: 'in_person',
    }).expect(200);
    await send(c.s, 'post', `${API}/orders/${id}/finish`, { date: TODAY }).expect(200);
    const itemId = await c.made('/v1/inventory/items', {
      sku: 'SVC',
      nameAr: 'خدمة صيانة',
      nameEn: 'Service',
      baseUnit: 'خدمة',
      isStocked: false,
    });
    const bill = await c.made(`${API}/orders/${id}/invoice`, {
      date: TODAY,
      warehouseId: c.wh,
      itemId,
      taxCodeId: c.body.taxCodeId,
      fromQuote: true,
    });
    const invoice = (await get(c.s, `/v1/sales/invoices/${bill}`).expect(200)).body;
    expect(Number(invoice.total)).toBe(1265);
  });
});
