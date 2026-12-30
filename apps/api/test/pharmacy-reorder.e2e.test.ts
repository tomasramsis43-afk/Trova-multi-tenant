import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp } from './harness.js';

useApp();

const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    Date.now() + offset * 86_400_000,
  );

describe('pharmacy: purchase suggestion', () => {
  it('suggests what will not last, in whole boxes, without counting expired stock', async () => {
    const c = await company('2026-01-01');
    const item = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'PAN',
        nameAr: 'باندول',
        nameEn: 'Panadol',
        baseUnit: 'شريط',
        tracking: 'batch',
        reorderLevel: '20',
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'put', `/v1/inventory/items/${item}/units`, {
      units: [{ unit: 'علبة', factor: '3' }],
    }).expect(200);
    await send(c.s, 'put', `/v1/pharmacy/drugs/${item}`, {
      ingredient: 'paracetamol',
      scanUnit: 'علبة',
    }).expect(200);
    const draft = await send(c.s, 'post', '/v1/inventory/adjustments', {
      kind: 'adjustment',
      warehouseId: c.wh,
      date: day(),
      offsetAccountId: c.pick('expense'),
      lines: [
        { itemId: item, qty: '6', unitCost: '1', lotCode: 'OK', expiryDate: day(200) },
        { itemId: item, qty: '50', unitCost: '1', lotCode: 'OLD', expiryDate: day(-1) },
      ],
    }).expect(201);
    await send(c.s, 'post', `/v1/inventory/adjustments/${draft.body.id}/post`).expect(200);
    const rows = (await get(c.s, `/v1/pharmacy/reorder?warehouseId=${c.wh}`).expect(200)).body;
    // Reorder level 20, six usable: fourteen base units, shown with the box of three.
    expect(rows).toMatchObject([
      { itemId: item, suggested: '14', packUnit: 'علبة', supplierId: null, price: null },
    ]);
    // What is already on a draft order is not suggested again.
    const supplierId = (
      await send(c.s, 'post', '/v1/purchases/suppliers', {
        code: 'S1',
        nameAr: 'مورد',
        nameEn: 'Supplier',
      }).expect(201)
    ).body.id as string;
    const taxId = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'ضريبة 15',
        nameEn: 'VAT 15',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', '/v1/purchases/orders', {
      supplierId,
      warehouseId: c.wh,
      date: day(),
      lines: [{ itemId: item, qty: '12', unitPrice: '1', taxCodeId: taxId }],
    }).expect(201);
    const after = (await get(c.s, `/v1/pharmacy/reorder?warehouseId=${c.wh}`).expect(200)).body;
    expect(after).toMatchObject([{ onOrder: '12.0000', suggested: '2' }]);
    const cashier = await member(c, 'till@example.com', ['pharmacy.drugs.view']);
    await get(cashier, `/v1/pharmacy/reorder?warehouseId=${c.wh}`).expect(403);
  });
});
