import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, send, useApp, type Co } from './harness.js';

useApp();

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

interface Card {
  id: string;
  code: string;
  balance: string;
  entries: { kind: string; amount: string }[];
}

async function shop() {
  const c = await company(`${DAY.slice(0, 4)}-01-01`);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const meal = await post(c, '/v1/inventory/items', {
    sku: 'MEAL',
    nameAr: 'وجبة',
    nameEn: 'Meal',
    baseUnit: 'pcs',
    isStocked: false,
    salePrice: '100',
    saleTaxCodeId: tax.id,
  });
  const walkIn = await post(c, '/v1/sales/customers', {
    code: 'CASH',
    nameAr: 'عميل نقدي',
    nameEn: 'Walk-in',
  });
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const device = await post(c, '/v1/pos/devices', {
    code: 'T1',
    name: 'Till',
    warehouseId: c.wh,
    cashAccountId: c.acc['1101'],
    customerId: walkIn.id,
    publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  });
  await post(c, `/v1/pos/devices/${device.id}/blocks`, { size: 20 });
  const shift = await post(c, `/v1/pos/devices/${device.id}/shifts`, { cash: '0' });
  let prevHash = '';
  let seq = 0;
  const document = (body: object) => {
    seq += 1;
    const payload = JSON.stringify({
      deviceId: device.id,
      shiftId: shift.id,
      clientTxnId: randomUUID(),
      seq,
      prevHash,
      soldAt: new Date().toISOString(),
      ...body,
    });
    prevHash = createHash('sha256').update(payload).digest('hex');
    const signature = sign('sha256', Buffer.from(payload), {
      key: keys.privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64');
    return { payload, signature };
  };
  const sync = async (...sales: object[]) =>
    (await send(c.s, 'post', `/v1/pos/devices/${device.id}/sync`, { sales }).expect(200)).body
      .results as { status: string; errorCode?: string }[];
  const line = { itemId: meal.id, qty: '1', unitPrice: '100', taxCodeId: tax.id };
  const load = (body: object) =>
    send(c.s, 'post', '/v1/restaurant/gift-cards', {
      requestId: randomUUID(),
      branchId: c.branch,
      accountId: c.acc['1101'],
      ...body,
    });
  return { c, document, sync, line, load, shift: shift.id };
}

/** What the accounts hold, in debits less credits. */
const balanceOf = async (c: Co, code: string) => {
  const tb = (await get(c.s, '/v1/accounting/reports/trial-balance?to=2099-12-31').expect(200))
    .body as { rows: { code: string; closing: string }[] };
  return Number(tb.rows.find((r) => r.code === code)?.closing ?? 0);
};

describe('gift cards and prepaid balance', () => {
  it('loads a card, pays with it at the till and takes a return back onto it', async () => {
    const { c, document, sync, line, load } = await shop();
    const card = (await load({ amount: '200', code: 'ab 1234' }).expect(201)).body as Card;
    expect(card.code).toBe('AB1234');
    expect(card.balance).toBe('200');
    expect(await balanceOf(c, '2118')).toBe(-200);
    // Cash in hand stayed in the drawer: the shift expects it.
    expect(await balanceOf(c, '1101')).toBe(200);
    const methods = (await get(c.s, '/v1/pos/payment-methods').expect(200)).body as {
      id: string;
      isGiftCard: boolean;
    }[];
    const method = methods.find((m) => m.isGiftCard)!.id;

    const sale = document({
      total: '115',
      lines: [line],
      payments: [{ methodId: method, amount: '115', card: 'AB1234' }],
    });
    expect((await sync(sale))[0]!.status).toBe('posted');
    const after = (await get(c.s, `/v1/restaurant/gift-cards/${card.id}`).expect(200)).body as Card;
    expect(after.balance).toBe('85');
    expect(await balanceOf(c, '2118')).toBe(-85);
    expect(await balanceOf(c, '1109')).toBe(0);

    // Loading a card that exists by typing its code is refused.
    await load({ amount: '5', code: 'ab1234' }).expect(409);
    const back = document({
      kind: 'return',
      originalTxnId: JSON.parse(sale.payload).clientTxnId,
      reason: 'خطأ',
      total: '115',
      methodId: method,
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect((await sync(back))[0]!.status).toBe('posted');
    const returned = (await get(c.s, `/v1/restaurant/gift-cards/${card.id}`).expect(200))
      .body as Card;
    expect(returned.balance).toBe('200');
    expect(await balanceOf(c, '2118')).toBe(-200);
    expect(await balanceOf(c, '1109')).toBe(0);
  });

  it('flags a card that cannot cover a sale, and refunds only what is left', async () => {
    const { c, document, sync, line, load } = await shop();
    const card = (await load({ amount: '50', phone: '0500000000' }).expect(201)).body as Card;
    expect(card.code).toMatch(/^\d{10}$/);
    const method = (
      (await get(c.s, '/v1/pos/payment-methods').expect(200)).body as {
        id: string;
        isGiftCard: boolean;
      }[]
    ).find((m) => m.isGiftCard)!.id;
    const sale = document({
      total: '115',
      lines: [line],
      payments: [{ methodId: method, amount: '115', card: card.code }],
    });
    expect((await sync(sale))[0]!.status).toBe('posted');
    const sales = (await get(c.s, '/v1/pos/sales').expect(200)).body as { flags: string[] }[];
    expect(sales[0]!.flags).toContain('GIFT_CARD_SHORT');
    await send(c.s, 'post', `/v1/restaurant/gift-cards/${card.id}/refund`, {
      requestId: randomUUID(),
      branchId: c.branch,
      amount: '1',
      accountId: c.acc['1101'],
    }).expect(400);
  });

  it('flags card money returned as cash, and leaves the card as it is', async () => {
    const { c, document, sync, line, load } = await shop();
    const card = (await load({ amount: '200', code: 'CASHED1' }).expect(201)).body as Card;
    const method = (
      (await get(c.s, '/v1/pos/payment-methods').expect(200)).body as {
        id: string;
        isGiftCard: boolean;
      }[]
    ).find((m) => m.isGiftCard)!.id;
    const sale = document({
      total: '115',
      lines: [line],
      payments: [{ methodId: method, amount: '115', card: 'CASHED1' }],
    });
    const back = document({
      kind: 'return',
      originalTxnId: JSON.parse(sale.payload).clientTxnId,
      reason: 'خطأ',
      total: '115',
      lines: [{ lineNo: 1, qty: '1' }],
    });
    expect((await sync(sale, back)).map((r) => r.status)).toEqual(['posted', 'posted']);
    const after = (await get(c.s, `/v1/restaurant/gift-cards/${card.id}`).expect(200)).body as Card;
    expect(after.balance).toBe('85');
    expect(await balanceOf(c, '2118')).toBe(-85);
    const sales = (await get(c.s, '/v1/pos/sales').expect(200)).body as { flags: string[] }[];
    expect(sales.flatMap((x) => x.flags)).toContain('GIFT_CARD_CASHED');
  });

  it('loads once when the same request comes again', async () => {
    const { load } = await shop();
    const requestId = randomUUID();
    const first = (await load({ requestId, amount: '30', code: 'CARD1' }).expect(201)).body as Card;
    const again = (await load({ requestId, amount: '30', code: 'CARD1' }).expect(201)).body as Card;
    expect(again.id).toBe(first.id);
    expect(again.balance).toBe('30');
    await load({ requestId, amount: '31', code: 'CARD1' }).expect(400);
  });
});

describe('gift card report', () => {
  it('shows each card with what moved and what is left', async () => {
    const { c, load } = await shop();
    await load({ amount: '80', code: 'REPORT1', holder: 'سارة' }).expect(201);
    const report = (await get(c.s, `/v1/reports/rest-gift-cards?from=${DAY}&to=${DAY}`).expect(200))
      .body as { rows: Record<string, string>[] };
    expect(report.rows).toEqual([
      expect.objectContaining({
        code: 'REPORT1',
        loaded: '80.00',
        spent: '0.00',
        balance: '80.00',
      }),
    ]);
  });
});
