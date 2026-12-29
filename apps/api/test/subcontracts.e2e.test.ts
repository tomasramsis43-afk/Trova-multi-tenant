import { describe, expect, it } from 'vitest';
import { company, get, send, useApp } from './harness.js';

useApp();

async function setup() {
  const c = await company();
  await send(c.s, 'put', '/v1/purchases/settings', {
    expenseAccountId: c.pick('expense'),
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
  const supplierId = (
    await send(c.s, 'post', '/v1/purchases/suppliers', {
      code: 'SUB1',
      nameAr: 'مقاول الباطن',
      nameEn: 'Subcontractor',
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
  const project = (await send(c.s, 'post', '/v1/projects', { name: 'برج' }).expect(201)).body
    .id as string;
  const base = `/v1/projects/${project}/subcontracts`;
  const sid = (
    await send(c.s, 'post', base, {
      supplierId,
      date: '2027-01-02',
      title: 'أعمال البلاط',
      retentionPercent: '10',
      lines: [{ description: 'بلاط', qty: '100', unitPrice: '100' }],
    }).expect(201)
  ).body.id as string;
  let ref = 0;
  const target = () => ({
    date: '2027-01-20',
    warehouseId: c.wh,
    itemId: service,
    taxCodeId: tax,
    supplierRef: `R${++ref}`,
  });
  return { ...c, tax, zero, supplierId, service, project, base, sid, target };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const overview = async (c: Setup) => (await get(c.s, c.base).expect(200)).body.rows[0];
const claim = async (c: Setup, cumulativeQty: string, advance?: string) =>
  send(c.s, 'post', `${c.base}/${c.sid}/claims`, {
    ...c.target(),
    advance,
    lines: [{ lineId: (await overview(c)).lines[0].id, cumulativeQty }],
  });
const post = (c: Setup, id: string) => send(c.s, 'post', `/v1/purchases/invoices/${id}/post`);

describe('subcontracts', () => {
  it('bills claims as purchase invoices, holds retention, takes the advance, releases', async () => {
    const c = await setup();
    // An advance already paid to the subcontractor.
    await send(c.s, 'post', '/v1/purchases/payments', {
      requestId: crypto.randomUUID(),
      supplierId: c.supplierId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-02',
      amount: '500',
      allocations: [],
    }).expect(201);

    expect((await claim(c, '101')).body.code).toBe('CLAIM_OVER_CONTRACT');
    expect((await claim(c, '30', '501')).body.code).toBe('SUB_ADVANCE_NOT_AVAILABLE');
    const first = (await claim(c, '30', '200')).body.invoiceId as string;
    const invoice = (await get(c.s, `/v1/purchases/invoices/${first}`).expect(200)).body;
    expect(invoice).toMatchObject({ netTotal: '3000', total: '3450' });
    // Claim drafts are not edited by hand.
    const edit = await send(c.s, 'put', `/v1/purchases/invoices/${first}`, {
      supplierId: c.supplierId,
      supplierRef: 'X',
      warehouseId: c.wh,
      date: '2027-01-20',
      lines: [{ itemId: c.service, qty: '1', unitPrice: '1', taxCodeId: c.tax }],
    });
    expect(edit.body.code).toBe('SUB_INVOICE_LOCKED');
    await post(c, first).expect(200);

    // 3450 less 300 retention and 200 advance.
    let now = await overview(c);
    expect(now.claims[0]).toMatchObject({ open: '2950', retention: '300', advance: '200' });
    expect(now.retentionHeld).toBe('300');
    // Holding retention moves no money: only the advance left the till.
    const cash = async () =>
      (await get(c.s, '/v1/accounting/reports/summary?date=2027-12-31').expect(200)).body.cash;
    expect(Number(await cash())).toBe(-500);
    expect(now.advanceAvailable).toBe('300');
    // The project carries the cost.
    const project = (await get(c.s, `/v1/projects/${c.project}`).expect(200)).body;
    expect(Number(project.finance.cost)).toBe(3000);

    expect((await claim(c, '20')).body.code).toBe('CLAIM_BELOW_PREVIOUS');
    const second = (await claim(c, '50')).body.invoiceId as string;
    await send(c.s, 'delete', `/v1/purchases/invoices/${second}`).expect(204);
    expect((await overview(c)).lines[0].claimedQty).toBe('30');

    const release = (amount: string, taxCodeId = c.zero) =>
      send(c.s, 'post', `${c.base}/${c.sid}/retention/release`, {
        ...c.target(),
        taxCodeId,
        amount,
      });
    expect((await release('301')).body.code).toBe('RETENTION_EXCEEDS_HELD');
    expect((await release('100', c.tax)).body.code).toBe('RETENTION_TAX_MUST_BE_ZERO');
    const released = (await release('100')).body.id as string;
    await post(c, released).expect(200);
    now = await overview(c);
    expect(now.retentionHeld).toBe('200');
    // The release is no new purchase: not on the tax return.
    const vat = (
      await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-12-31').expect(200)
    ).body;
    expect(JSON.stringify(vat.purchases)).not.toContain('"O"');
    expect(Number(await cash())).toBe(-500);
    // Releasing adds no cost.
    const after = (await get(c.s, `/v1/projects/${c.project}`).expect(200)).body;
    expect(Number(after.finance.cost)).toBe(3000);
    // A contract with claims stays.
    expect((await send(c.s, 'delete', `${c.base}/${c.sid}`)).body.code).toBe(
      'SUBCONTRACT_HAS_CLAIMS',
    );
  });

  it('takes retention and advance back when the claim is returned in full', async () => {
    const c = await setup();
    await send(c.s, 'post', '/v1/purchases/payments', {
      requestId: crypto.randomUUID(),
      supplierId: c.supplierId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: '2027-01-02',
      amount: '500',
      allocations: [],
    }).expect(201);
    const id = (await claim(c, '30', '200')).body.invoiceId as string;
    await post(c, id).expect(200);
    const give = async (line: { qty: string } | { amount: string }) => {
      const draft = await send(c.s, 'post', '/v1/purchases/returns', {
        invoiceId: id,
        date: '2027-01-25',
        reason: 'خطأ',
        lines: [{ invoiceLineNo: 1, ...line }],
      }).expect(201);
      return send(c.s, 'post', `/v1/purchases/returns/${draft.body.id}/post`);
    };
    expect((await give({ qty: '10' })).body.code).toBe('SUB_CLAIM_PARTIAL_RETURN');
    // A lower price with no goods back is a partial note too.
    expect((await give({ amount: '100' })).body.code).toBe('SUB_CLAIM_PARTIAL_RETURN');
    expect((await give({ qty: '30' })).status).toBe(200);
    const now = await overview(c);
    expect(now).toMatchObject({ retentionHeld: '0', advanceAvailable: '500' });
    expect(now.claims).toEqual([]);
    expect(now.lines[0].claimedQty).toBe('0');
  });
});
