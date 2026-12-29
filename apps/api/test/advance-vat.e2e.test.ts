import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  company,
  enableMfa,
  get,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Sess,
} from './harness.js';

useApp();

// Last year, so that "today" (the fallback for a closed month) is after every date here.
const Y = new Date().getUTCFullYear() - 1;
const d = (monthDay: string) => `${Y}-${monthDay}`;
const PERMISSIONS = ['sales.receipts.view', 'sales.receipts.create', 'sales.receipts.reverse'];

async function setup() {
  const c = await company(d('01-01'));
  const s = c.s;
  const revenue = c.pick('revenue');
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: revenue,
    returnsAccountId: revenue,
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const taxCode = async (code: string, rate: string, category: string) =>
    (
      await send(s, 'post', '/v1/sales/tax-codes', {
        code,
        nameAr: code,
        nameEn: code,
        rate,
        category,
      }).expect(201)
    ).body.id as string;
  const tax = await taxCode('S15', '15', 'S');
  const zero = await taxCode('Z0', '0', 'Z');
  const customer = (
    await send(s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
      paymentTermsDays: 30,
    }).expect(201)
  ).body.id as string;
  const service = (
    await send(s, 'post', '/v1/inventory/items', {
      sku: 'SRV',
      nameAr: 'خدمة',
      nameEn: 'Service',
      baseUnit: 'pcs',
      isStocked: false,
    }).expect(201)
  ).body.id as string;

  const invoice = async (date: string, net: string, branchWarehouse = c.wh) => {
    const id = (
      await send(s, 'post', '/v1/sales/invoices', {
        customerId: customer,
        warehouseId: branchWarehouse,
        date,
        lines: [{ itemId: service, qty: '1', unitPrice: net, taxCodeId: tax }],
      }).expect(201)
    ).body.id as string;
    await send(s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    return id;
  };
  const receiptBody = (amount: string, over: object = {}) => ({
    requestId: randomUUID(),
    customerId: customer,
    branchId: c.branch,
    accountId: c.acc['1101'],
    date: d('01-10'),
    amount,
    ...over,
  });
  const receipt = async (amount: string, over: object = {}) =>
    (await send(s, 'post', '/v1/sales/receipts', receiptBody(amount, over)).expect(201)).body
      .id as string;
  const issue = (id: string, taxCodeId = tax, by: Sess = s) =>
    send(by, 'post', `/v1/sales/receipts/${id}/advance-invoices`, { taxCodeId });
  const read = async (id: string, by: Sess = s) =>
    (await get(by, `/v1/sales/receipts/${id}`).expect(200)).body;
  const allocate = (id: string, invoiceId: string, amount: string) =>
    send(s, 'post', `/v1/sales/receipts/${id}/allocations`, {
      allocations: [{ invoiceId, amount }],
    }).expect(200);
  const vat = async (from: string, to: string) =>
    (await get(s, `/v1/accounting/reports/vat?from=${from}&to=${to}`).expect(200)).body;
  /** Debit less credit of an account over everything posted. */
  const closing = async (code: string) => {
    const res = await get(s, `/v1/accounting/reports/trial-balance?to=${Y + 1}-12-31`).expect(200);
    expect(res.body.totals.debit).toBe(res.body.totals.credit);
    const row = res.body.rows.find((r: { code: string }) => r.code === code);
    return Number(row?.closing ?? 0);
  };
  return {
    ...c,
    tax,
    zero,
    customer,
    invoice,
    receiptBody,
    receipt,
    issue,
    read,
    allocate,
    vat,
    closing,
  };
}

describe('VAT on customer advances', () => {
  it('taxes an advance when received and gives it back in the invoice month', async () => {
    const c = await setup();
    const id = await c.receipt('115');
    expect(await c.read(id)).toMatchObject({ untaxedAdvance: '115', advances: [] });
    const made = (await c.issue(id).expect(201)).body;
    expect(made.number).toMatch(new RegExp(`^ADV-.+-${Y}-000001$`));
    expect((await c.issue(id).expect(409)).body.code).toBe('ADVANCE_NOTHING_TO_TAX');

    let doc = await c.read(id);
    expect(doc.untaxedAdvance).toBe('0');
    expect(doc.advances).toMatchObject([
      { id: made.id, date: d('01-10'), rate: '15', gross: '115', net: '100', tax: '15' },
    ]);
    let january = await c.vat(d('01-01'), d('01-31'));
    expect(january.due).toBe('15.00');
    expect(january.sales).toMatchObject({ net: '100.00', tax: '15.00', other: '0.00' });
    expect(await c.closing('2117')).toBe(15);

    const invoice = await c.invoice(d('02-05'), '1000');
    await c.allocate(id, invoice, '115');
    doc = await c.read(id);
    expect(doc.advances[0]).toMatchObject({ releasedGross: '115', releasedTax: '15' });
    expect(doc.advances[0].releases).toMatchObject([
      { date: d('02-05'), reason: 'allocation', invoiceId: invoice, net: '100', tax: '15' },
    ]);
    expect(doc.advances[0].releases[0].number).toMatch(/^ADC-/);
    const february = await c.vat(d('02-01'), d('02-28'));
    expect(february.due).toBe('135.00');
    expect(february.sales).toMatchObject({ net: '900.00', other: '0.00' });
    january = await c.vat(d('01-01'), d('01-31'));
    expect(january.due).toBe('15.00');
    expect(await c.closing('2117')).toBe(0);
  });

  it('uses untaxed money first and clears the tax exactly over uneven parts', async () => {
    const c = await setup();
    const id = await c.receipt('100');
    await c.issue(id).expect(201);
    const invoice = async () => c.invoice(d('02-01'), '100');
    for (const part of ['33.33', '0.01', '33.33', '33.33']) {
      await c.allocate(id, await invoice(), part);
    }
    const [a] = (await c.read(id)).advances;
    expect(a).toMatchObject({ tax: '13.04', releasedGross: '100', releasedTax: '13.04' });
    expect(a.releases).toHaveLength(4);
    expect(await c.closing('2117')).toBe(0);
    expect((await c.vat(d('01-01'), d('02-28'))).sales.other).toBe('0.00');

    // Money beyond what was taxed is used before anything is released.
    const second = await c.receipt('50');
    await c.issue(second).expect(201);
    const third = await c.receipt('100', { allocations: [] });
    await c.allocate(third, await invoice(), '40');
    await c.issue(third).expect(201);
    expect((await c.read(third)).advances[0]).toMatchObject({ gross: '60', releasedGross: '0' });
  });

  it('releases on a refund and on a reversal', async () => {
    const c = await setup();
    const id = await c.receipt('230');
    await c.issue(id).expect(201);
    const refund = (
      await send(c.s, 'post', '/v1/sales/receipts/refunds', {
        requestId: randomUUID(),
        partyId: c.customer,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: d('02-03'),
        amount: '115',
      }).expect(201)
    ).body.id;
    const [a] = (await c.read(id)).advances;
    expect(a).toMatchObject({ releasedGross: '115', releasedTax: '15' });
    expect(a.releases).toMatchObject([{ date: d('02-03'), reason: 'refund', invoiceId: null }]);

    // Reversing the refund does not tax again: the user issues a new advance invoice.
    await send(c.s, 'post', `/v1/sales/receipts/refunds/${refund}/reverse`, {
      date: d('02-04'),
      reason: 'x',
    }).expect(200);
    expect((await c.read(id)).untaxedAdvance).toBe('115');
    await c.issue(id).expect(201);

    await send(c.s, 'post', `/v1/sales/receipts/${id}/reverse`, {
      date: d('03-01'),
      reason: 'bounced',
    }).expect(200);
    const doc = await c.read(id);
    expect(doc.untaxedAdvance).toBe('0');
    const released = doc.advances.map((x: { gross: string; releasedGross: string }) => [
      x.gross,
      x.releasedGross,
    ]);
    expect(released).toEqual([
      ['230', '230'],
      ['115', '115'],
    ]);
    expect(await c.closing('2117')).toBe(0);
    expect((await c.vat(d('01-01'), d('03-31'))).due).toBe('0.00');
    expect((await c.issue(id).expect(409)).body.code).toBe('RECEIPT_REVERSED');
  });

  it('moves the release to today when the invoice month is closed', async () => {
    const c = await setup();
    const id = await c.receipt('115');
    await c.issue(id).expect(201);
    const invoice = await c.invoice(d('02-05'), '100');
    const years = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body;
    const february = years
      .flatMap((y: { periods: { id: string; startDate: string }[] }) => y.periods)
      .find((p: { startDate: string }) => p.startDate === d('02-01'));
    await send(c.s, 'patch', `/v1/accounting/periods/${february.id}`, { status: 'closed' }).expect(
      200,
    );
    await c.allocate(id, invoice, '115');
    const [release] = (await c.read(id)).advances[0].releases;
    expect(release.date > d('12-31')).toBe(true);
    expect(await c.closing('2117')).toBe(0);
  });

  it('can be asked for with the receipt, once', async () => {
    const c = await setup();
    const invoice = await c.invoice(d('01-05'), '100');
    const body = c.receiptBody('230', {
      advanceTaxCodeId: c.tax,
      allocations: [{ invoiceId: invoice, amount: '115' }],
    });
    const first = (await send(c.s, 'post', '/v1/sales/receipts', body).expect(201)).body;
    const again = (await send(c.s, 'post', '/v1/sales/receipts', body).expect(201)).body;
    expect(again.id).toBe(first.id);
    expect((await c.read(first.id)).advances).toMatchObject([{ gross: '115', tax: '15' }]);

    // Nothing left over: ignored.
    const paid = await c.invoice(d('01-05'), '100');
    const none = await c.receipt('115', {
      advanceTaxCodeId: c.tax,
      allocations: [{ invoiceId: paid, amount: '115' }],
    });
    expect((await c.read(none)).advances).toEqual([]);
  });

  it('refuses what cannot be on an advance invoice', async () => {
    const c = await setup();
    const id = await c.receipt('115');
    expect((await c.issue(id, c.zero).expect(400)).body.code).toBe('ADVANCE_TAX_CODE_INVALID');
    expect((await c.issue(id, randomUUID()).expect(400)).body.code).toBe(
      'ADVANCE_TAX_CODE_INVALID',
    );
    const cheque = { number: '1', bankName: 'B', dueDate: d('03-01') };
    const pending = c.receiptBody('50', { cheque, accountId: undefined });
    const refused = await send(c.s, 'post', '/v1/sales/receipts', {
      ...pending,
      advanceTaxCodeId: c.tax,
    }).expect(409);
    expect(refused.body.code).toBe('ADVANCE_CHEQUE_PENDING');
    const later = (await send(c.s, 'post', '/v1/sales/receipts', pending).expect(201)).body.id;
    expect((await c.issue(later).expect(409)).body.code).toBe('ADVANCE_CHEQUE_PENDING');
    expect((await c.read(later)).untaxedAdvance).toBe('0');

    const options = (await get(c.s, '/v1/sales/receipts/options').expect(200)).body;
    expect(options.advanceTaxCodes).toEqual([
      { id: c.tax, nameAr: 'S15', nameEn: 'S15', rate: '15' },
    ]);
  });

  it('is refused for an Egyptian company', async () => {
    const s = await signUpAndIn('eg-owner@example.com');
    await send(s, 'post', '/v1/companies', { legalName: 'Misr', countryCode: 'EG' }).expect(201);
    await enableMfa(s);
    await send(s, 'post', '/v1/accounting/setup', { firstYearStart: d('01-01') }).expect(201);
    const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
      code: string;
      id: string;
    }[];
    const branchId = (await get(s, '/v1/branches').expect(200)).body[0].id;
    const tax = (
      await send(s, 'post', '/v1/sales/tax-codes', {
        code: 'V14',
        nameAr: 'v',
        nameEn: 'v',
        rate: '14',
        category: 'S',
      }).expect(201)
    ).body.id;
    const customerId = (
      await send(s, 'post', '/v1/sales/customers', {
        code: 'C1',
        nameAr: 'ع',
        nameEn: 'C',
        paymentTermsDays: 0,
      }).expect(201)
    ).body.id;
    const body = {
      requestId: randomUUID(),
      customerId,
      branchId,
      accountId: accounts.find((a) => a.code === '1101')!.id,
      date: d('01-10'),
      amount: '114',
    };
    const refused = await send(s, 'post', '/v1/sales/receipts', {
      ...body,
      advanceTaxCodeId: tax,
    }).expect(400);
    expect(refused.body.code).toBe('ADVANCE_TAX_SAUDI_ONLY');
    const id = (await send(s, 'post', '/v1/sales/receipts', body).expect(201)).body.id;
    const issue = await send(s, 'post', `/v1/sales/receipts/${id}/advance-invoices`, {
      taxCodeId: tax,
    }).expect(400);
    expect(issue.body.code).toBe('ADVANCE_TAX_SAUDI_ONLY');
    const doc = (await get(s, `/v1/sales/receipts/${id}`).expect(200)).body;
    expect(doc).toMatchObject({ untaxedAdvance: '0', advances: [] });
    const options = (await get(s, '/v1/sales/receipts/options').expect(200)).body;
    expect(options.advanceTaxCodes).toEqual([]);
  });

  it('keeps companies and branches apart', async () => {
    const a = await setup();
    const id = await a.receipt('115');
    await a.issue(id).expect(201);
    const b = await setup();
    await get(b.s, `/v1/sales/receipts/${id}`).expect(404);
    await b.issue(id).expect(404);
    expect((await b.vat(d('01-01'), d('12-31'))).due).toBe('0.00');

    const other = (
      await send(a.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const warehouse = (
      await send(a.s, 'post', '/v1/inventory/warehouses', {
        branchId: other,
        code: 'WHB',
        nameAr: 'ب',
        nameEn: 'B',
      }).expect(201)
    ).body.id as string;
    const elsewhere = await a.invoice(d('02-01'), '100', warehouse);
    await a.allocate(id, elsewhere, '115');
    const role = (
      await send(a.s, 'post', '/v1/roles', {
        key: 'desk',
        nameAr: 'desk',
        nameEn: 'desk',
        permissions: PERMISSIONS,
      }).expect(201)
    ).body.id as string;
    const inBranch = async (email: string, branchId: string) => {
      await send(a.s, 'post', '/v1/invitations', {
        email,
        roleId: role,
        scopeType: 'branch',
        scopeId: branchId,
      }).expect(201);
      const token = tokenFromLastMail(email);
      const s = await signUpAndIn(email);
      await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
      return s;
    };
    const mine = await inBranch('desk-a@example.com', a.branch);
    const theirs = await inBranch('desk-b@example.com', other);
    expect((await a.read(id, mine)).advances[0].releases[0].invoiceId).toBeNull();
    await get(theirs, `/v1/sales/receipts/${id}`).expect(404);
    await a.issue(id, a.tax, theirs).expect(404);
  });
});
