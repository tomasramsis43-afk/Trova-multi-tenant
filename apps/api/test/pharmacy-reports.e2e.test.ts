import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  company,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

const dayAt = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    Date.now() + offset * 86_400_000,
  );
const DAY = dayAt(0);

const IDS = [
  'pharm-medicines',
  'pharm-ingredients',
  'pharm-prescriptions',
  'pharm-payers',
  'pharm-insurers',
  'pharm-patient-share',
  'pharm-returns',
  'pharm-expired-disposals',
];

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | null>;
}
const read = async (s: Sess, id: string, query = `from=${DAY}&to=${DAY}`): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
    invoiceId: string;
  };

/**
 * One day of a pharmacy: two boxes on insurance and one of them brought back, two sold over the
 * counter, and the expired batch written off.
 */
async function pharmacy() {
  const c = await company(`${DAY.slice(0, 4)}-01-01`);
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = async (sku: string, info: object | null) => {
    const { id } = await post(c, '/v1/inventory/items', {
      sku,
      nameAr: sku,
      nameEn: sku,
      baseUnit: 'box',
      tracking: 'batch',
      salePriceGross: '115',
      saleTaxCodeId: tax.id,
    });
    if (info) await send(c.s, 'put', `/v1/pharmacy/drugs/${id}`, info).expect(200);
    return id;
  };
  const med = await item('M1', { ingredient: 'Amoxicillin', prescription: true });
  const soap = await item('SOAP', null);
  const adjust = async (lines: object[]) => {
    const { id } = await post(c, '/v1/inventory/adjustments', {
      kind: 'adjustment',
      warehouseId: c.wh,
      date: DAY,
      offsetAccountId: c.pick('expense'),
      lines,
    });
    await post(c, `/v1/inventory/adjustments/${id}/post`);
  };
  const lot = (itemId: string, lotCode: string, qty: string, expires: number) => ({
    itemId,
    qty,
    unitCost: '50',
    lotCode,
    expiryDate: dayAt(expires),
  });
  await adjust([
    lot(med, 'SOON', '1', 20),
    lot(med, 'LATE', '10', 300),
    lot(med, 'DEAD', '3', -3),
    lot(soap, 'S1', '5', 300),
  ]);
  // A shortage of a batch still in date is no expired write-off.
  await adjust([{ itemId: med, qty: '-1', lotCode: 'LATE' }]);
  await adjust([{ itemId: med, qty: '-3', lotCode: 'DEAD' }]);

  const insurer = await post(c, '/v1/pharmacy/insurers', {
    name: 'Care Co',
    copayPercent: 20,
    copayMax: '30',
  });
  const insured = await post(c, '/v1/pharmacy/insurance/sales', {
    insurerId: insurer.id,
    warehouseId: c.wh,
    lines: [{ itemId: med, qty: '2' }],
    requestId: randomUUID(),
    patientName: 'مريض',
    memberNo: 'M-7',
    accountId: c.acc['1101'],
    total: '230',
    patientShare: '30',
    picked: [
      { itemId: med, qty: '1', lotCode: 'SOON' },
      { itemId: med, qty: '1', lotCode: 'LATE' },
    ],
  });
  const walkIn = await post(c, '/v1/sales/customers', {
    code: 'CASH',
    nameAr: 'عميل نقدي',
    nameEn: 'Walk-in',
  });
  const line = (itemId: string, lotCode: string, qty: string) => ({
    itemId,
    lotCode,
    qty,
    unitPrice: '100',
    taxCodeId: tax.id,
  });
  const direct = await post(c, '/v1/sales/invoices', {
    customerId: walkIn.id,
    warehouseId: c.wh,
    date: DAY,
    lines: [line(med, 'LATE', '2'), line(soap, 'S1', '1')],
  });
  await post(c, `/v1/sales/invoices/${direct.id}/post`);
  const note = await post(c, '/v1/sales/credit-notes', {
    invoiceId: insured.invoiceId,
    date: DAY,
    reason: 'تلف العبوة',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(c, `/v1/sales/credit-notes/${note.id}/post`);
  return { c, med, insurer, insured, direct, tax };
}

describe('pharmacy reports', () => {
  it('adds up one day the way the counter lived it', async () => {
    const { c } = await pharmacy();
    const { s } = c;

    // 200 insured less 100 returned, and 200 over the counter; soap is no medicine.
    const meds = await read(s, 'pharm-medicines');
    expect(meds.rows).toEqual([
      expect.objectContaining({
        sku: 'M1',
        ingredient: 'Amoxicillin',
        qty: '3.0000',
        net: '300.00',
        cost: '150.00',
        profit: '150.00',
        margin: '50.0',
      }),
    ]);
    expect(meds.totals).toMatchObject({ net: '300', cost: '150', profit: '150' });
    expect(meds.figures).toEqual({ margin: '50.0' });
    const ingredients = await read(s, 'pharm-ingredients');
    expect(ingredients.rows).toEqual([
      expect.objectContaining({ medicines: 1, share: '100.0', net: '300.00', profit: '150.00' }),
    ]);

    const register = await read(s, 'pharm-prescriptions');
    expect(register.rows.map((r) => [r.kind, r.lot, r.qty, r.patient])).toEqual([
      ['sale', 'SOON', '1.0000', 'مريض'],
      ['sale', 'LATE', '1.0000', 'مريض'],
      ['sale', 'LATE', '2.0000', null],
      ['return', 'SOON', '-1.0000', 'مريض'],
    ]);

    const payers = await read(s, 'pharm-payers');
    expect(payers.rows).toEqual([
      {
        day: DAY,
        insuredBills: 1,
        insured: '100.00',
        otherBills: 1,
        other: '200.00',
        net: '300.00',
        share: '33.3',
      },
    ]);
    expect(payers.figures).toEqual({ share: '33.3' });

    // 230 less 115 returned; the patient paid 30, so the insurer owes 85.
    const claims = await read(s, 'pharm-insurers');
    expect(claims.rows).toEqual([
      expect.objectContaining({
        insurer: 'Care Co',
        claims: 1,
        claimed: '115.00',
        patientShare: '30.00',
        patientDue: '0.00',
        paid: '0.00',
        open: '85.00',
        d30: '85.00',
        over90: '0.00',
      }),
    ]);

    const share = await read(s, 'pharm-patient-share');
    expect(share.rows).toEqual([
      expect.objectContaining({ insurer: 'Care Co', receipts: 1, taken: '30.00', net: '30.00' }),
    ]);

    const returns = await read(s, 'pharm-returns');
    expect(returns.rows).toEqual([
      expect.objectContaining({
        lot: 'SOON',
        qty: '1.0000',
        net: '100.00',
        total: '115.00',
        reason: 'تلف العبوة',
      }),
    ]);

    const dead = await read(s, 'pharm-expired-disposals');
    expect(dead.rows).toEqual([
      expect.objectContaining({ lot: 'DEAD', expiry: dayAt(-3), qty: '3.0000', cost: '150.00' }),
    ]);

    for (const id of IDS) {
      expect((await read(s, id, 'from=2020-01-01&to=2020-01-31')).rows, id).toEqual([]);
    }
  });

  it('keeps the patient share on its day and hands the debt back when its receipt is reversed', async () => {
    const { c } = await pharmacy();
    const { s } = c;
    const receipts = (await get(s, '/v1/sales/receipts').expect(200)).body as
      { id: string }[] | { rows: { id: string }[] };
    const [receipt] = Array.isArray(receipts) ? receipts : receipts.rows;
    await send(s, 'post', `/v1/sales/receipts/${receipt!.id}/reverse`, {
      date: DAY,
      reason: 'خطأ',
    }).expect(200);
    expect((await read(s, 'pharm-patient-share')).totals).toMatchObject({
      taken: '30',
      back: '30',
      net: '0',
    });
    expect((await read(s, 'pharm-insurers')).rows[0]).toMatchObject({
      claimed: '115.00',
      patientDue: '30.00',
      paid: '0.00',
      open: '85.00',
    });
  });

  it('takes an expired write-off back on the day it is reversed', async () => {
    const { c } = await pharmacy();
    const [row] = (await read(c.s, 'pharm-expired-disposals')).rows;
    await send(c.s, 'post', `/v1/inventory/adjustments/${String(row!.adjustmentId)}/reverse`, {
      date: DAY,
      reason: 'خطأ',
    }).expect((r) => expect(r.status).toBeLessThan(300));
    const dead = await read(c.s, 'pharm-expired-disposals');
    expect(dead.rows.map((r) => r.cost).sort()).toEqual(['-150.00', '150.00']);
    expect(dead.totals.cost).toBe('0');
  });

  it('opens them to who may read them, by branch and by company', async () => {
    const { c } = await pharmacy();
    const none = await member(c, 'pr-none@example.com', ['pharmacy.drugs.view']);
    for (const id of IDS) await get(none, `/v1/reports/${id}?from=${DAY}&to=${DAY}`).expect(403);

    // Figures alone name no patient.
    const manager = await member(c, 'pr-manager@example.com', ['pharmacy.reports.view']);
    await read(manager, 'pharm-medicines');
    await get(manager, `/v1/reports/pharm-prescriptions?from=${DAY}&to=${DAY}`).expect(403);

    const other = await company(`${DAY.slice(0, 4)}-01-01`);
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);

    const branch = (
      await post(c, '/v1/branches', { code: 'B2', nameAr: 'الفرع الثاني', nameEn: 'Second' })
    ).id;
    const role = await post(c, '/v1/roles', {
      key: 'pharm_branch',
      nameAr: 'تقارير الفرع',
      nameEn: 'Branch reports',
      permissions: ['pharmacy.reports.view', 'pharmacy.insurance.sell'],
    });
    const at = async (email: string, scopeId: string) => {
      await send(c.s, 'post', '/v1/invitations', {
        email,
        roleId: role.id,
        scopeType: 'branch',
        scopeId,
      }).expect(201);
      const token = tokenFromLastMail(email);
      const s = await signUpAndIn(email);
      await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
      return s;
    };
    const mine = await at('pr-a@example.com', c.branch);
    const theirs = await at('pr-b@example.com', branch);
    for (const id of IDS) {
      expect((await read(mine, id)).rows.length, id).toBeGreaterThan(0);
      expect((await read(theirs, id)).rows, id).toEqual([]);
    }
    await get(
      theirs,
      `/v1/reports/pharm-medicines?from=${DAY}&to=${DAY}&branchId=${c.branch}`,
    ).expect(403);
  });

  it('reads a lowered price as money, never as medicine handed back or a dearer sale', async () => {
    const { c, med, direct, tax } = await pharmacy();
    const { s } = c;
    const ids = ['pharm-prescriptions', 'pharm-returns'];
    const before = await Promise.all(ids.map((id) => read(s, id)));
    const note = await post(c, '/v1/sales/credit-notes', {
      invoiceId: direct.id,
      date: DAY,
      reason: 'خصم',
      lines: [{ invoiceLineNo: 1, amount: '20' }],
    });
    await post(c, `/v1/sales/credit-notes/${note.id}/post`);
    expect(await Promise.all(ids.map((id) => read(s, id)))).toEqual(before);

    const supplier = await post(c, '/v1/purchases/suppliers', {
      code: 'S1',
      nameAr: 'مورد',
      nameEn: 'Vendor',
    });
    await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: c.pick('expense') }).expect(
      200,
    );
    const bought = await post(c, '/v1/purchases/invoices', {
      supplierId: supplier.id,
      supplierRef: 'P1',
      warehouseId: c.wh,
      date: DAY,
      lines: [
        {
          itemId: med,
          qty: '10',
          unitPrice: '50',
          taxCodeId: tax.id,
          lotCode: 'NEW',
          expiryDate: dayAt(300),
        },
      ],
    });
    await post(c, `/v1/purchases/invoices/${bought.id}/post`);
    const back = await post(c, '/v1/purchases/returns', {
      invoiceId: bought.id,
      date: DAY,
      reason: 'خصم',
      lines: [{ invoiceLineNo: 1, amount: '100' }],
    });
    await post(c, `/v1/purchases/returns/${back.id}/post`);
    expect((await read(s, 'pharm-medicines')).totals).toMatchObject({
      net: '280',
      cost: '150',
      profit: '130',
    });
  });
});
