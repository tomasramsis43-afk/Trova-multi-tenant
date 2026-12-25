import { describe, expect, it } from 'vitest';
import {
  company,
  enableMfa,
  get,
  member,
  send,
  signUpAndIn,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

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
    const held = async () =>
      (await get(c.s, '/v1/accounting/reports/summary?date=2027-12-31').expect(200)).body
        .retentionHeld as string;
    expect(Number(await held())).toBe(300);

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
    expect(Number(await held())).toBe(200);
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

const todayIn = (timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());

async function newCompany(email: string, body: object): Promise<Sess> {
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/companies', { legalName: email, ...body }).expect(201);
  await enableMfa(s);
  return s;
}

/** A contract of ten at 100, claimed in full and posted, with nothing but the defaults. */
async function claimWithDefaults(s: Sess, date: string) {
  const customerId = (
    await send(s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
    }).expect(201)
  ).body.id;
  const project = (await send(s, 'post', '/v1/projects', { name: 'فيلا', customerId }).expect(201))
    .body.id as string;
  const path = `/v1/projects/${project}`;
  await send(s, 'put', `${path}/contract`, {
    retentionPercent: null,
    lines: [{ description: 'بناء', qty: '10', unitPrice: '100' }],
  }).expect(200);
  const billing = (await get(s, `${path}/billing`).expect(200)).body;
  const { warehouseId, itemId, taxCodeId } = billing.defaults;
  const claim = (
    await send(s, 'post', `${path}/claims`, {
      date,
      warehouseId,
      itemId,
      taxCodeId,
      lines: [{ contractLineId: billing.contract[0].id, cumulativeQty: '10' }],
    }).expect(201)
  ).body;
  await send(s, 'post', `/v1/sales/invoices/${claim.invoiceId}/post`).expect(200);
  return { project, billing, invoiceId: claim.invoiceId as string };
}

const ALL = [
  'chart',
  'year',
  'sales_accounts',
  'purchase_account',
  'tax',
  'warehouse',
  'service_item',
  'cash_customer',
  'cash_difference',
  'mfg_accounts',
  'maint_account',
];

describe('the starter', () => {
  it('lets a new Saudi company claim and post with no settings, once', async () => {
    const s = await newCompany('starter-sa@example.com', {
      countryCode: 'SA',
      vatNumber: '300000000000003',
      starter: true,
    });
    const date = todayIn('Asia/Riyadh');
    const years = (await get(s, '/v1/accounting/fiscal-years').expect(200)).body;
    // From October the next year is opened too, so that nothing stops on 1 January.
    const [year, month] = date.split('-').map(Number) as [number, number];
    expect(years.map((y: { startDate: string }) => y.startDate).sort()).toEqual(
      (month >= 10 ? [year, year + 1] : [year]).map((y) => `${y}-01-01`),
    );

    const { billing, invoiceId } = await claimWithDefaults(s, date);
    expect(billing).toMatchObject({ vatRegistered: true, defaults: { taxRate: '15' } });
    expect(billing.defaults.zeroTaxCodeId).not.toBe(billing.defaults.taxCodeId);
    expect((await get(s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body.total).toBe('1150');
    // A till can be registered at once: there is a walk-in customer, and today's sales are counted.
    const walkIn = (await get(s, '/v1/sales/customers?q=CASH').expect(200)).body;
    expect(walkIn.map((c: { code: string }) => c.code)).toEqual(['CASH']);
    const summary = (await get(s, `/v1/accounting/reports/summary?date=${date}`).expect(200)).body;
    expect(summary.salesCountToday).toBe(1);

    const again = await send(s, 'post', '/v1/company/starter').expect(200);
    expect(again.body).toEqual({ created: [], missing: [] });
    expect((await get(s, '/v1/sales/tax-codes').expect(200)).body).toHaveLength(2);
    expect((await get(s, '/v1/inventory/warehouses').expect(200)).body).toHaveLength(1);
    const audit = (await get(s, '/v1/audit-log?action=company.starter').expect(200)).body.items;
    expect(audit).toHaveLength(1);
    expect(audit[0].after.created).toEqual(ALL);
  });

  it('makes the production accounts, so that a factory can start an order', async () => {
    const s = await newCompany('starter-factory@example.com', {
      countryCode: 'SA',
      sector: 'factory',
      modules: ['accounting', 'inventory', 'sales', 'purchases', 'manufacturing'],
      starter: true,
    });
    const settings = (await get(s, '/v1/manufacturing/settings').expect(200)).body;
    expect(settings).toMatchObject({ saved: true });
    expect(settings.wipAccountId).toBeTruthy();
    expect(settings.absorbedAccountId).toBeTruthy();
    expect(settings.varianceAccountId).toBeTruthy();
    const again = (await send(s, 'post', '/v1/company/starter').expect(200)).body;
    expect(again).toEqual({ created: [], missing: [] });
  });

  it('makes the spare parts account, so that a repair shop can issue a part', async () => {
    const s = await newCompany('starter-repair@example.com', {
      countryCode: 'SA',
      sector: 'field_service',
      modules: ['accounting', 'inventory', 'sales', 'maintenance'],
      starter: true,
    });
    const settings = (await get(s, '/v1/maintenance/settings').expect(200)).body;
    expect(settings).toMatchObject({ saved: true });
    expect(settings.partsAccountId).toBeTruthy();
    const again = (await send(s, 'post', '/v1/company/starter').expect(200)).body;
    expect(again).toEqual({ created: [], missing: [] });
  });

  it('charges no tax for an Egyptian company that is not registered', async () => {
    const s = await newCompany('starter-eg@example.com', { countryCode: 'EG' });
    expect((await send(s, 'post', '/v1/company/starter').expect(200)).body).toEqual({
      created: ALL,
      missing: [],
    });
    const { billing, invoiceId } = await claimWithDefaults(s, todayIn('Africa/Cairo'));
    expect(billing.vatRegistered).toBe(false);
    expect(billing.defaults.taxRate).toBe('0');
    expect(billing.defaults.taxCodeId).toBe(billing.defaults.zeroTaxCodeId);
    expect((await get(s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body.total).toBe('1000');
    const codes = (await get(s, '/v1/sales/tax-codes').expect(200)).body;
    expect(codes.map((c: { code: string }) => c.code).sort()).toEqual(['O0', 'S14']);
  });

  it('adds the missing zero rate, and leaves the branch of an invoice to the person', async () => {
    const s = await newCompany('starter-part@example.com', { countryCode: 'SA' });
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'VAT',
      nameAr: 'ضريبة',
      nameEn: 'VAT',
      rate: '15',
      category: 'S',
    }).expect(201);
    expect((await send(s, 'post', '/v1/company/starter').expect(200)).body.missing).toEqual([]);
    const codes = (await get(s, '/v1/sales/tax-codes').expect(200)).body;
    expect(codes.map((c: { code: string }) => c.code).sort()).toEqual(['O0', 'VAT']);
    const id = (await send(s, 'post', '/v1/projects', { name: 'فيلا' }).expect(201)).body.id;
    const defaults = async () =>
      (await get(s, `/v1/projects/${id}/billing`).expect(200)).body.defaults;
    expect((await defaults()).warehouseId).toBeTruthy();
    const branchId = (
      await send(s, 'post', '/v1/branches', { code: 'B2', nameAr: 'فرع', nameEn: 'B2' }).expect(201)
    ).body.id;
    await send(s, 'post', '/v1/inventory/warehouses', {
      code: 'W2',
      nameAr: 'مخزن',
      nameEn: 'W2',
      branchId,
    }).expect(201);
    expect((await defaults()).warehouseId).toBeNull();
  });

  it('adds nothing to a chart a company already has', async () => {
    const c = await company();
    const accounts = async () => (await get(c.s, '/v1/accounting/accounts').expect(200)).body;
    const before = await accounts();
    expect((await send(c.s, 'post', '/v1/company/starter').expect(200)).body).toEqual({
      created: [
        'sales_accounts',
        'purchase_account',
        'tax',
        'service_item',
        'cash_customer',
        'cash_difference',
        'mfg_accounts',
        'maint_account',
      ],
      missing: [],
    });
    expect(await accounts()).toEqual(before);
  });

  it('keeps to the modules that are on, and to who may set them up', async () => {
    const s = await newCompany('starter-books@example.com', {
      countryCode: 'SA',
      modules: ['accounting'],
      starter: true,
    });
    const audit = (await get(s, '/v1/audit-log?action=company.starter').expect(200)).body.items;
    expect(audit[0].after.created).toEqual(['chart', 'year']);

    const c = await company();
    const some = await member(c, `acc-${c.branch}@example.com`, ['accounting.accounts.manage']);
    const refused = await send(some, 'post', '/v1/company/starter').expect(403);
    expect(refused.body).toMatchObject({
      code: 'PERMISSION_DENIED',
      permission: 'sales.settings.manage',
    });
  });
});

describe('claims and profit across projects', () => {
  it('lists standing claims and profit, only of this company and of projects shown', async () => {
    const c = await setup();
    const other = await setup();
    const path = `/v1/projects/${c.project}`;
    await send(c.s, 'put', `${path}/contract`, {
      retentionPercent: '10',
      lines: [{ description: 'خرسانة', qty: '100', unitPrice: '100' }],
    }).expect(200);
    const line = (await overview(c)).contract[0].id;
    const claim = async (cumulativeQty: string) =>
      (
        await send(c.s, 'post', `${path}/claims`, {
          ...c.target,
          lines: [{ contractLineId: line, cumulativeQty }],
        }).expect(201)
      ).body.invoiceId as string;
    const first = await claim('30');
    await post(c, first).expect(200);
    const second = await claim('50');

    const claims = async (s: Sess, query = '') =>
      (await get(s, `/v1/projects/claims${query}`).expect(200)).body;
    const all = await claims(c.s);
    expect(all.total).toBe(2);
    expect(all.rows[0]).toMatchObject({
      invoiceId: second,
      number: 2,
      status: 'draft',
      open: null,
    });
    expect(all.rows[1]).toMatchObject({
      projectId: c.project,
      projectName: 'برج',
      customerName: 'عميل',
      number: 1,
      status: 'posted',
      total: '3450',
      retention: '300',
      open: '3150',
    });
    const page = await claims(c.s, '?limit=1&offset=1');
    expect(page).toMatchObject({ total: 2, rows: [{ invoiceId: first }] });
    await send(c.s, 'delete', `/v1/sales/invoices/${second}`).expect(204);
    expect((await claims(c.s)).total).toBe(1);

    const profit = async (s: Sess, query = '') =>
      (await get(s, `/v1/projects/profit${query}`).expect(200)).body;
    const mine = await profit(c.s);
    expect(mine.rows).toMatchObject([{ id: c.project, revenue: '3000', profit: '3000' }]);
    expect(mine.totals).toEqual({ revenue: '3000', cost: '0', profit: '3000' });
    const finance = (await get(c.s, path).expect(200)).body.finance;
    expect(mine.rows[0].revenue).toBe(finance.revenue);
    expect((await profit(c.s, '?from=2027-02-01')).totals.revenue).toBe('0');
    await get(c.s, '/v1/projects/profit?from=2027-02-01&to=2027-01-01').expect(400);

    // Another company sees none of it.
    expect(await claims(other.s)).toEqual({ rows: [], total: 0 });
    expect((await profit(other.s)).totals.revenue).toBe('0');

    // Without view_all: only the projects one manages, makes or works on.
    const viewer = await member(c, `v-${c.project}@example.com`, [
      'projects.projects.view',
      'projects.finance.view',
      'accounting.reports.view',
    ]);
    expect((await claims(viewer)).total).toBe(0);
    expect((await profit(viewer)).rows).toEqual([]);
    const summary = async (s: Sess) =>
      (await get(s, '/v1/accounting/reports/summary?date=2027-01-31').expect(200)).body.projects;
    expect(await summary(viewer)).toBeNull();
    expect(await summary(c.s)).toEqual({
      monthRevenue: '3000',
      monthCost: '0',
      monthProfit: '3000',
    });
    const me = (await get(viewer, '/v1/me').expect(200)).body.user.id;
    await send(c.s, 'patch', path, { managerId: me }).expect(200);
    expect((await claims(viewer)).total).toBe(1);
    expect((await profit(viewer)).totals.revenue).toBe('3000');

    const blind = await member(c, `b-${c.project}@example.com`, ['projects.projects.view']);
    await get(blind, '/v1/projects/claims').expect(403);
    await get(blind, '/v1/projects/profit').expect(403);
  });

  it('charges an expense voucher to a project', async () => {
    const c = await setup();
    const body = {
      requestId: crypto.randomUUID(),
      date: '2027-01-20',
      branchId: c.branch,
      payee: 'مقاول',
      cashAccountId: c.acc['1101'],
      expenseAccountId: c.acc['5108'],
      total: '200',
      projectId: c.project,
    };
    const spend = (extra: object = {}) =>
      send(c.s, 'post', '/v1/accounting/expense-vouchers', { ...body, ...extra });
    const other = (
      await send(c.s, 'post', '/v1/projects', { name: 'آخر', customerId: c.customerId }).expect(201)
    ).body.id;
    const centre = (
      await send(c.s, 'post', '/v1/accounting/cost-centers', {
        code: 'X1',
        nameAr: 'X',
        nameEn: 'X',
      }).expect(201)
    ).body.id;
    expect((await spend({ costCenterId: centre }).expect(400)).body.code).toBe(
      'COST_CENTER_PROJECT_MISMATCH',
    );
    const first = (await spend().expect(201)).body;
    expect((await spend().expect(201)).body.entryId).toBe(first.entryId);
    for (const projectId of [other, undefined]) {
      expect((await spend({ projectId }).expect(409)).body.code).toBe('REQUEST_ID_REUSED');
    }

    const list = (await get(c.s, '/v1/accounting/expense-vouchers').expect(200)).body;
    expect(list[0].project).toMatchObject({ id: c.project, name: 'برج' });
    const profit = (await get(c.s, '/v1/projects/profit').expect(200)).body;
    expect(profit.rows.find((r: { id: string }) => r.id === c.project)).toMatchObject({
      cost: '200',
      profit: '-200',
    });
    const summary = await get(c.s, '/v1/accounting/reports/summary?date=2027-01-31').expect(200);
    expect(summary.body.projects).toEqual({
      monthRevenue: '0',
      monthCost: '200',
      monthProfit: '-200',
    });
    // Money, not the project: whoever is not shown it gets no name.
    const clerk = await member(c, `e-${c.project}@example.com`, ['accounting.journal.view']);
    const seen = (await get(clerk, '/v1/accounting/expense-vouchers').expect(200)).body;
    expect(seen[0].project).toBeNull();

    await send(c.s, 'post', `/v1/projects/${c.project}/status`, { status: 'done' }).expect(200);
    const closed = await spend({ requestId: crypto.randomUUID() }).expect(409);
    expect(closed.body.code).toBe('PROJECT_CLOSED');
  });
});
