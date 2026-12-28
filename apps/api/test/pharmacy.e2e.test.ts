import { describe, expect, it } from 'vitest';
import { company, get, join, member, send, useApp, type Co } from './harness.js';

useApp();

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function drug(c: Co, sku: string, name: string, info: object | null) {
  const id = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku,
      nameAr: name,
      nameEn: name,
      baseUnit: 'box',
      tracking: 'batch',
    }).expect(201)
  ).body.id as string;
  if (info) await send(c.s, 'put', `/v1/pharmacy/drugs/${id}`, info).expect(200);
  return id;
}

async function stock(c: Co, lines: object[]) {
  const draft = await send(c.s, 'post', '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: day(0),
    offsetAccountId: c.pick('expense'),
    lines,
  }).expect(201);
  await send(c.s, 'post', `/v1/inventory/adjustments/${draft.body.id}/post`).expect(200);
}

const PANADOL = { ingredient: 'Paracetamol', strength: '500 mg', form: 'أقراص' };

async function setup() {
  const c = await company('2026-01-01');
  const panadol = await drug(c, 'P1', 'بانادول', PANADOL);
  const generic = await drug(c, 'P2', 'باراسيتامول محلي', {
    ...PANADOL,
    ingredient: ' paracetamol ',
  });
  const syrup = await drug(c, 'P3', 'شراب أطفال', {
    ...PANADOL,
    strength: '120 mg',
    form: 'شراب',
  });
  const antibiotic = await drug(c, 'A1', 'أموكسيسيلين', {
    ingredient: 'Amoxicillin',
    prescription: true,
  });
  await stock(c, [
    { itemId: generic, qty: '4', unitCost: '3', lotCode: 'G1', expiryDate: day(30) },
    { itemId: generic, qty: '6', unitCost: '3', lotCode: 'G2', expiryDate: day(400) },
    { itemId: antibiotic, qty: '2', unitCost: '10', lotCode: 'OLD', expiryDate: day(-5) },
  ]);
  return { c, panadol, generic, syrup, antibiotic };
}

interface Row {
  itemId: string;
  qty: string;
  nextExpiry: string | null;
  prescription: boolean;
  sameStrengthAndForm?: boolean;
}

describe('pharmacy: medicines, alternatives and expiry', () => {
  it('lists medicines with what is on hand and finds them by ingredient', async () => {
    const { c, generic, antibiotic } = await setup();
    const all = (await get(c.s, '/v1/pharmacy/drugs').expect(200)).body as Row[];
    expect(all).toHaveLength(4);
    expect(Number(all.find((r) => r.itemId === generic)!.qty)).toBe(10);
    expect(all.find((r) => r.itemId === generic)!.nextExpiry).toBe(day(30));
    expect(all.find((r) => r.itemId === antibiotic)!.prescription).toBe(true);
    const found = (await get(c.s, '/v1/pharmacy/drugs?q=amoxi').expect(200)).body as Row[];
    expect(found.map((r) => r.itemId)).toEqual([antibiotic]);
    const none = (await get(c.s, '/v1/pharmacy/drugs?q=%25').expect(200)).body;
    expect(none).toEqual([]);
  });

  it('offers the same ingredient, the same strength and what is in stock first', async () => {
    const { c, panadol, generic, syrup } = await setup();
    const rows = (await get(c.s, `/v1/pharmacy/drugs/${panadol}/alternatives`).expect(200))
      .body as Row[];
    expect(rows.map((r) => [r.itemId, r.sameStrengthAndForm])).toEqual([
      [generic, true],
      [syrup, false],
    ]);
  });

  it('shows expired and near batches with their cost, nearest first', async () => {
    const { c, generic, antibiotic } = await setup();
    const rows = (await get(c.s, '/v1/pharmacy/expiry?days=60').expect(200)).body as {
      itemId: string;
      lotCode: string;
      daysLeft: number;
      cost: string;
    }[];
    expect(rows.map((r) => [r.itemId, r.lotCode, Number(r.cost)])).toEqual([
      [antibiotic, 'OLD', 20],
      [generic, 'G1', 12],
    ]);
    expect(rows[0]!.daysLeft).toBeLessThan(0);
  });

  it('gives the pharmacist role what adding a medicine needs', async () => {
    const c = await company('2026-01-01');
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'Z',
      nameAr: 'صفرية',
      nameEn: 'Zero',
      rate: '0',
      category: 'Z',
    }).expect(201);
    const pharmacist = await join(c.s, `ph@pharm.example`, c.o.roles.std_pharmacist!);
    const { taxCodeId } = (await get(pharmacist, '/v1/pharmacy/sale-tax').expect(200)).body;
    expect(taxCodeId).toBeTruthy();
    const id = (
      await send(pharmacist, 'post', '/v1/inventory/items', {
        sku: 'M-1',
        nameAr: 'دواء',
        nameEn: 'Drug',
        baseUnit: 'box',
        tracking: 'batch',
        salePriceGross: '5',
        saleTaxCodeId: taxCodeId,
      }).expect(201)
    ).body.id;
    await send(pharmacist, 'put', `/v1/pharmacy/drugs/${id}`, PANADOL).expect(200);
  });

  it('keeps each company to itself and asks for the right to see cost', async () => {
    const { c, panadol } = await setup();
    const other = await company('2026-01-01');
    await get(other.s, `/v1/pharmacy/drugs/${panadol}/alternatives`).expect(404);
    await send(other.s, 'put', `/v1/pharmacy/drugs/${panadol}`, PANADOL).expect(404);
    expect((await get(other.s, '/v1/pharmacy/drugs').expect(200)).body).toEqual([]);
    const viewer = await member(c, 'viewer@pharm.example', ['pharmacy.drugs.view']);
    await get(viewer, '/v1/pharmacy/drugs').expect(200);
    await get(viewer, '/v1/pharmacy/expiry').expect(403);
    await send(viewer, 'put', `/v1/pharmacy/drugs/${panadol}`, PANADOL).expect(403);
  });
});
