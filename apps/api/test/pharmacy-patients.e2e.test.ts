import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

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

const medicine = async (c: Co, taxId: string, sku: string, ingredient: string) => {
  const id = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku,
      nameAr: sku,
      nameEn: sku,
      baseUnit: 'box',
      salePriceGross: '23',
      saleTaxCodeId: taxId,
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', `/v1/pharmacy/drugs/${id}`, { ingredient }).expect(200);
  const draft = await send(c.s, 'post', '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: day(),
    offsetAccountId: c.pick('expense'),
    lines: [{ itemId: id, qty: '10', unitCost: '5' }],
  }).expect(201);
  await send(c.s, 'post', `/v1/inventory/adjustments/${draft.body.id}/post`).expect(200);
  return id;
};

describe('pharmacy: patient files and interactions', () => {
  it('warns of known and added interactions when dispensing', async () => {
    const { c, insurer, taxId } = await setup();
    const a = await medicine(c, taxId, 'W1', 'وارفارين');
    const b = await medicine(c, taxId, 'A1', 'Aspirin + caffeine');
    const d = await medicine(c, taxId, 'M1', 'metformin');
    const quote = async (ids: string[]) =>
      (
        await send(c.s, 'post', '/v1/pharmacy/insurance/quote', {
          insurerId: insurer,
          warehouseId: c.wh,
          lines: ids.map((itemId) => ({ itemId, qty: '1' })),
        }).expect(200)
      ).body.warnings;
    expect(await quote([a, b])).toMatchObject([{ severity: 'major' }]);
    expect(await quote([a, d])).toEqual([]);
    // Not between the two halves of one combination.
    expect(await quote([b])).toEqual([]);
    await send(c.s, 'post', '/v1/pharmacy/interactions', {
      a: 'Warfarin',
      b: 'Metformin',
      severity: 'moderate',
      note: 'راجع الطبيب',
    }).expect(201);
    expect(await quote([a, d])).toMatchObject([{ severity: 'moderate', note: 'راجع الطبيب' }]);
    await send(c.s, 'post', '/v1/pharmacy/interactions', {
      a: 'metformin',
      b: 'Metformin',
      severity: 'major',
    }).expect(409);
  });

  it('keeps the patient file: what was dispensed, and when the refill is due', async () => {
    const { c, insurer, taxId } = await setup();
    const a = await medicine(c, taxId, 'W1', 'Warfarin sodium');
    const b = await medicine(c, taxId, 'A1', 'aspirin');
    const patient = (
      await send(c.s, 'post', '/v1/pharmacy/patients', {
        name: 'سعيد',
        phone: '٠٥٠٠ ١٢٣ ٤٥٦',
        chronic: 'سيولة',
      }).expect(201)
    ).body.id as string;
    const taken = await send(c.s, 'post', '/v1/pharmacy/patients', {
      name: 'آخر',
      phone: '0500123456',
    }).expect(409);
    expect(taken.body.code).toBe('PATIENT_PHONE_TAKEN');
    await send(c.s, 'put', `/v1/pharmacy/patients/${patient}/refills/${a}`, {
      days: 30,
      startedOn: day(-1),
    }).expect(200);
    // Never dispensed: due since the day it was asked for.
    const before = (await get(c.s, '/v1/pharmacy/refills').expect(200)).body;
    expect(before).toMatchObject([{ patientId: patient, itemId: a, daysLeft: -1 }]);

    await send(c.s, 'post', '/v1/pharmacy/insurance/sales', {
      insurerId: insurer,
      warehouseId: c.wh,
      lines: [
        { itemId: a, qty: '1' },
        { itemId: b, qty: '1' },
      ],
      requestId: randomUUID(),
      patientName: 'سعيد',
      patientPhone: '+966 50 012 3456',
      total: '46',
      patientShare: '0',
      picked: [
        { itemId: a, qty: '1' },
        { itemId: b, qty: '1' },
      ],
    }).expect(201);
    const file = (await get(c.s, `/v1/pharmacy/patients/${patient}`).expect(200)).body;
    expect(file.history.map((h: { itemId: string }) => h.itemId).sort()).toEqual([a, b].sort());
    expect(file.refills).toMatchObject([{ lastDispensed: day(), dueOn: day(30), daysLeft: 30 }]);
    expect(file.warnings).toMatchObject([{ severity: 'major' }]);
    expect((await get(c.s, '/v1/pharmacy/refills').expect(200)).body).toEqual([]);
    expect((await get(c.s, '/v1/pharmacy/patients?q=123456').expect(200)).body).toHaveLength(1);
    // A sale put in the wrong file is taken out of it.
    const sale = file.history[0].invoiceId as string;
    await send(c.s, 'delete', `/v1/pharmacy/patients/${patient}/sales/${sale}`).expect(200);
    expect((await get(c.s, `/v1/pharmacy/patients/${patient}`).expect(200)).body.history).toEqual(
      [],
    );
  });

  it('keeps patient files from the auditor and from other companies', async () => {
    const { c } = await setup();
    const id = (
      await send(c.s, 'post', '/v1/pharmacy/patients', { name: 'م', phone: '0500000009' }).expect(
        201,
      )
    ).body.id as string;
    const reader = await member(c, 'reader@example.com', ['pharmacy.drugs.view']);
    await get(reader, '/v1/pharmacy/patients').expect(403);
    const roles = (await get(c.s, '/v1/roles').expect(200)).body as {
      key: string;
      permissions: string[];
    }[];
    expect(roles.find((r) => r.key === 'auditor')!.permissions).not.toContain(
      'pharmacy.patients.view',
    );
    const other = await setup();
    await get(other.c.s, `/v1/pharmacy/patients/${id}`).expect(404);
  });
});
