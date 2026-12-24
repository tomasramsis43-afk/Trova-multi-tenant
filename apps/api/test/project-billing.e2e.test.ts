import { describe, expect, it } from 'vitest';
import { company, get, send, useApp, type Co } from './harness.js';

useApp();

async function setup() {
  const c = await company();
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const taxCode = async (code: string, rate: string, category: string) =>
    (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code,
        nameAr: code,
        nameEn: code,
        rate,
        category,
      }).expect(201)
    ).body.id as string;
  const tax = await taxCode('S15', '15', 'S');
  const zero = await taxCode('O0', '0', 'O');
  const customerId = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
    }).expect(201)
  ).body.id as string;
  const service = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'SVC',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'pcs',
      isStocked: false,
    }).expect(201)
  ).body.id as string;
  const project = (await send(c.s, 'post', '/v1/projects', { name: 'برج', customerId }).expect(201))
    .body.id as string;
  const target = { date: '2027-01-20', warehouseId: c.wh, itemId: service, taxCodeId: tax };
  return { ...c, tax, zero, customerId, service, project, target };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const post = (c: Setup | Co, invoiceId: string) =>
  send(c.s, 'post', `/v1/sales/invoices/${invoiceId}/post`);
const open = async (c: Setup, id: string) =>
  (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body;
const overview = async (c: Setup) =>
  (await get(c.s, `/v1/projects/${c.project}/billing`).expect(200)).body;

async function creditAll(c: Setup, invoiceId: string, qtys: string[]) {
  const id = (
    await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId,
      date: '2027-01-25',
      reason: 'خطأ',
      lines: qtys.map((qty, i) => ({ invoiceLineNo: i + 1, qty })),
    }).expect(201)
  ).body.id;
  return send(c.s, 'post', `/v1/sales/credit-notes/${id}/post`);
}

describe('billing a project', () => {
  it('bills milestones and hours once, and again after delete or credit', async () => {
    const c = await setup();
    const path = `/v1/projects/${c.project}`;
    const milestone = (
      await send(c.s, 'post', `${path}/milestones`, { name: 'التصميم', amount: '1000' }).expect(201)
    ).body.id;
    const entry = (
      await send(c.s, 'post', `${path}/time`, { date: '2026-01-05', minutes: 90 }).expect(201)
    ).body.id;
    const bill = () =>
      send(c.s, 'post', `${path}/billing/invoice`, {
        ...c.target,
        milestoneIds: [milestone],
        timeUntil: '2027-01-20',
      });
    expect((await bill().expect(400)).body.code).toBe('BILLING_RATE_MISSING');
    await send(c.s, 'put', `${path}/billing/rates`, { billingRate: '200', people: [] }).expect(200);
    const first = (await bill().expect(201)).body.id;
    expect(await open(c, first)).toMatchObject({ netTotal: '1300', total: '1495' });
    expect((await bill().expect(409)).body.code).toBe('MILESTONE_BILLED');
    expect((await overview(c)).unbilledMinutes).toBe(0);
    const locked = await send(c.s, 'patch', `/v1/projects/time/${entry}`, { minutes: 5 });
    expect(locked.body.code).toBe('TIME_BILLED');

    // Deleting the draft frees both.
    await send(c.s, 'delete', `/v1/sales/invoices/${first}`).expect(204);
    expect((await overview(c)).unbilledMinutes).toBe(90);
    const second = (await bill().expect(201)).body.id;
    await post(c, second).expect(200);
    await bill().expect(409);
    // So does taking the posted invoice back in full.
    expect((await creditAll(c, second, ['1', '1.5'])).status).toBe(200);
    expect((await overview(c)).billedMilestoneIds).toEqual([]);
    await bill().expect(201);
  });

  it('counts confirmed purchase orders as committed cost', async () => {
    const c = await setup();
    const supplierId = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Supplier',
      }).expect(201)
    ).body.id;
    const id = (
      await send(c.s, 'post', '/v1/purchases/orders', {
        supplierId,
        warehouseId: c.wh,
        date: '2027-01-05',
        projectId: c.project,
        lines: [{ itemId: c.service, qty: '2', unitPrice: '150', taxCodeId: c.tax }],
      }).expect(201)
    ).body.id;
    const committed = async () =>
      (await get(c.s, `/v1/projects/${c.project}`).expect(200)).body.finance.committed;
    expect(await committed()).toBe('0');
    await send(c.s, 'post', `/v1/purchases/orders/${id}/confirm`).expect(200);
    expect(Number(await committed())).toBe(300);
  });
});

describe('progress claims and retention', () => {
  it('bills the difference, holds retention, takes the advance and releases later', async () => {
    const c = await setup();
    const path = `/v1/projects/${c.project}`;
    await send(c.s, 'put', `${path}/contract`, {
      retentionPercent: '10',
      lines: [{ description: 'خرسانة', qty: '100', unitPrice: '100' }],
    }).expect(200);
    const line = (await overview(c)).contract[0].id;
    // An advance already received, not set against anything yet.
    await send(c.s, 'post', '/v1/sales/receipts', {
      requestId: crypto.randomUUID(),
      customerId: c.customerId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-02',
      amount: '500',
      allocations: [],
    }).expect(201);
    const claim = (cumulativeQty: string, advance?: string) =>
      send(c.s, 'post', `${path}/claims`, {
        ...c.target,
        advance,
        lines: [{ contractLineId: line, cumulativeQty }],
      });
    const first = (await claim('30', '200').expect(201)).body.invoiceId;
    // Full value with tax on the invoice.
    expect(await open(c, first)).toMatchObject({ netTotal: '3000', total: '3450' });
    await post(c, first).expect(200);
    // 3450 less 300 retention and 200 advance.
    const openOf = async (id: string) =>
      (
        await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customerId}`).expect(200)
      ).body.find((i: { id: string }) => i.id === id)?.open;
    expect(Number(await openOf(first))).toBe(2950);
    expect(await overview(c)).toMatchObject({ retentionHeld: '300', advanceAvailable: '300' });

    expect((await claim('20').expect(409)).body.code).toBe('CLAIM_BELOW_PREVIOUS');
    const second = (await claim('50').expect(201)).body.invoiceId;
    expect(await open(c, second)).toMatchObject({ netTotal: '2000' });
    await send(c.s, 'delete', `/v1/sales/invoices/${second}`).expect(204);
    expect((await overview(c)).contract[0].claimedQty).toBe('30');

    const release = (amount: string, taxCodeId = c.zero) =>
      send(c.s, 'post', `${path}/retention/release`, { ...c.target, taxCodeId, amount });
    expect((await release('301').expect(409)).body.code).toBe('RETENTION_EXCEEDS_HELD');
    expect((await release('100', c.tax).expect(400)).body.code).toBe('RETENTION_TAX_MUST_BE_ZERO');
    const released = (await release('100').expect(201)).body.id;
    await post(c, released).expect(200);
    expect(Number(await openOf(released))).toBe(100);
    expect((await overview(c)).retentionHeld).toBe('200');
    // Sales and VAT do not count the release again.
    const vat = (
      await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-12-31').expect(200)
    ).body;
    expect(Number(vat.sales.net)).toBe(3000);
    expect((await creditAll(c, first, ['30'])).body.code).toBe('RETENTION_RELEASED');
  });
});

describe('claim corrections and guards', () => {
  async function contract(c: Setup, unitPrice: string, retentionPercent: string | null = '10') {
    const path = `/v1/projects/${c.project}`;
    const set = (price: string, id?: string) =>
      send(c.s, 'put', `${path}/contract`, {
        retentionPercent,
        lines: [{ id, description: 'خرسانة', qty: '100', unitPrice: price }],
      });
    await set(unitPrice).expect(200);
    const line = (await overview(c)).contract[0].id as string;
    const claim = (cumulativeQty: string, advance?: string) =>
      send(c.s, 'post', `${path}/claims`, {
        ...c.target,
        advance,
        lines: [{ contractLineId: line, cumulativeQty }],
      });
    return { path, line, claim, reprice: (price: string) => set(price, line) };
  }

  it('gives the advance back to the replacement of a fully credited claim', async () => {
    const c = await setup();
    const { claim } = await contract(c, '100');
    await send(c.s, 'post', '/v1/sales/receipts', {
      requestId: crypto.randomUUID(),
      customerId: c.customerId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-02',
      amount: '500',
      allocations: [],
    }).expect(201);
    const first = (await claim('30', '500').expect(201)).body.invoiceId;
    await post(c, first).expect(200);
    expect((await overview(c)).advanceAvailable).toBe('0');
    expect((await creditAll(c, first, ['30'])).status).toBe(200);
    expect(await overview(c)).toMatchObject({ advanceAvailable: '500', retentionHeld: '0' });
    const next = (await claim('30', '500').expect(201)).body.invoiceId;
    await post(c, next).expect(200);
    expect((await overview(c)).advanceAvailable).toBe('0');
  });

  it('bills rounded cumulative value and keeps the price of a claimed line', async () => {
    const c = await setup();
    const { claim, reprice } = await contract(c, '0.333333', null);
    await reprice('0.335').expect(200);
    const nets: number[] = [];
    for (const to of ['1', '2', '3']) {
      const id = (await claim(to).expect(201)).body.invoiceId;
      nets.push(Number((await open(c, id)).netTotal));
      await post(c, id).expect(200);
    }
    // 1.005 to date rounds to 1.01, not three times 0.34.
    expect(nets.reduce((a, b) => a + b).toFixed(2)).toBe('1.01');
    expect((await reprice('0.4').expect(409)).body.code).toBe('CONTRACT_LINE_CLAIMED');
    await reprice('0.335').expect(200);
  });

  it('refuses a release finer than the currency and keeps retention out of money', async () => {
    const c = await setup();
    const { path, claim } = await contract(c, '100');
    const first = (await claim('30').expect(201)).body.invoiceId;
    await post(c, first).expect(200);
    const release = await send(c.s, 'post', `${path}/retention/release`, {
      ...c.target,
      taxCodeId: c.zero,
      amount: '10.005',
    }).expect(400);
    expect(release.body.code).toBe('AMOUNT_INVALID');
    const accounts = (await get(c.s, '/v1/accounting/accounts').expect(200)).body;
    const retention = accounts.find(
      (a: { nameEn: string }) => a.nameEn === 'Retention receivable',
    ).id;
    const method = await send(c.s, 'post', '/v1/pos/payment-methods', {
      name: 'محتجز',
      accountId: retention,
    }).expect(400);
    expect(method.body.code).toBe('ACCOUNT_INVALID');
    const flow = (
      await get(c.s, '/v1/accounting/reports/cash-flow?from=2027-01-01&to=2027-12-31').expect(200)
    ).body;
    expect(Number(flow.closing)).toBe(0);
  });
});
