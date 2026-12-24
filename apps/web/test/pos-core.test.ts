// @vitest-environment node
import { createHash, createPublicKey, verify } from 'node:crypto';
import { add } from '@trova/money';
import { describe, expect, it } from 'vitest';
import { exportPublicKey, generateDeviceKeys, signSale, type ChainState } from '../lib/pos/device';
import { toCartLines, type CatalogItem } from '../lib/pos/cart';
import { priceReturn, type ReturnableSale } from '../lib/pos/returns';
import { discountLines, priceSale, SaleError, shelfPrice, type CartLine } from '../lib/pos/sale';

const TAX = '11111111-1111-4111-8111-111111111111';
const ITEM = (n: number) => `22222222-2222-4222-8222-22222222222${n}`;

const line = (over: Partial<CartLine> = {}): CartLine => ({
  itemId: ITEM(1),
  qty: '1',
  unitPrice: '10',
  taxCodeId: TAX,
  taxRate: '15',
  ...over,
});

describe('priceSale', () => {
  it('adds tax on top of the net, rounded per line', () => {
    const r = priceSale(
      [line({ unitPrice: '1.005', qty: '3' }), line({ unitPrice: '0.10' })],
      'SAR',
    );
    expect(r.lines[0]).toMatchObject({ net: '3.02', tax: '0.45' });
    expect(r.lines[1]).toMatchObject({ net: '0.10', tax: '0.02' });
    expect(r.net).toBe('3.12');
    expect(r.tax).toBe('0.47');
    expect(r.total).toBe('3.59');
  });

  it('rounds each line on its own, not the sum', () => {
    const r = priceSale(
      Array.from({ length: 3 }, () => line({ unitPrice: '0.10' })),
      'SAR',
    );
    expect(r.tax).toBe('0.06');
    expect(r.total).toBe('0.36');
  });

  it('applies a discount before tax', () => {
    const r = priceSale([line({ unitPrice: '100', discount: '10' })], 'SAR');
    expect(r).toMatchObject({ net: '90', tax: '13.5', total: '103.5' });
    expect(r.lines[0]!.discount).toBe('10');
  });

  it('refuses empty, zero quantity, oversize discounts and zero value', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (e as SaleError).code;
      }
    };
    expect(code(() => priceSale([], 'SAR'))).toBe('EMPTY');
    expect(code(() => priceSale([line({ qty: '0' })], 'SAR'))).toBe('QTY_INVALID');
    expect(code(() => priceSale([line({ discount: '11' })], 'SAR'))).toBe('DISCOUNT_TOO_LARGE');
    expect(code(() => priceSale([line({ unitPrice: '0' })], 'SAR'))).toBe('ZERO_VALUE');
  });

  it('uses the currency decimals', () => {
    expect(priceSale([line({ unitPrice: '1.0005' })], 'KWD').net).toBe('1.001');
  });
});

describe('discountLines', () => {
  it('spreads a percentage over the lines in whole currency units', () => {
    const out = discountLines([line({ unitPrice: '33.33', qty: '3' }), line()], '10', 'SAR');
    expect(out.map((l) => l.discount)).toEqual(['10.00', '1.00']);
    expect(priceSale(out, 'SAR').total).toBe('113.84');
  });

  it('leaves lines alone at zero', () => {
    const lines = [line()];
    expect(discountLines(lines, '0', 'SAR')).toBe(lines);
  });
});

describe('signed chain', () => {
  const ctx = {
    deviceId: '33333333-3333-4333-8333-333333333333',
    shiftId: '44444444-4444-4444-8444-444444444444',
  };
  const sale = (n: number) => ({
    clientTxnId: `55555555-5555-4555-8555-55555555555${n}`,
    soldAt: new Date('2026-12-21T10:00:00.000Z'),
    total: '11.50',
    lines: [{ itemId: ITEM(1), qty: '1', unitPrice: '10', taxCodeId: TAX }],
  });

  it('produces what the server accepts: P1363 signature over the stored bytes, chained by hash', async () => {
    const keys = await generateDeviceKeys();
    const spki = await exportPublicKey(keys.publicKey);
    const serverKey = createPublicKey({
      key: Buffer.from(spki, 'base64'),
      format: 'der',
      type: 'spki',
    });
    expect(serverKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');

    let state: ChainState = { seq: 0, hash: '' };
    const hashes: string[] = [];
    for (let n = 1; n <= 3; n++) {
      const { signed, next } = await signSale(keys, ctx, state, sale(n));
      const ok = verify(
        'sha256',
        Buffer.from(signed.payload),
        { key: serverKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signed.signature, 'base64'),
      );
      expect(ok).toBe(true);
      const parsed = JSON.parse(signed.payload);
      expect(parsed.seq).toBe(n);
      expect(parsed.prevHash).toBe(hashes.at(-1) ?? '');
      expect(next.hash).toBe(createHash('sha256').update(signed.payload).digest('hex'));
      hashes.push(next.hash);
      state = next;
    }
  });

  it('breaks verification if the payload changes after signing', async () => {
    const keys = await generateDeviceKeys();
    const serverKey = createPublicKey({
      key: Buffer.from(await exportPublicKey(keys.publicKey), 'base64'),
      format: 'der',
      type: 'spki',
    });
    const { signed } = await signSale(keys, ctx, { seq: 0, hash: '' }, sale(1));
    const tampered = signed.payload.replace('"total":"11.50"', '"total":"1.50"');
    expect(
      verify(
        'sha256',
        Buffer.from(tampered),
        { key: serverKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signed.signature, 'base64'),
      ),
    ).toBe(false);
  });

  it('keeps the private key inside the browser', async () => {
    const keys = await generateDeviceKeys();
    await expect(crypto.subtle.exportKey('pkcs8', keys.privateKey)).rejects.toThrow();
  });
});

describe('a price with the tax inside', () => {
  const inside = (over: Partial<CartLine> = {}) => line({ priceIncludesTax: true, ...over });

  it('charges exactly the price, and takes the tax out of it', () => {
    const r = priceSale([inside()], 'SAR');
    expect(r).toMatchObject({ net: '8.7', tax: '1.3', total: '10' });
    expect(r.lines[0]).toMatchObject({ unitPrice: '10', priceIncludesTax: true });
    expect(priceSale([inside({ qty: '3' })], 'SAR')).toMatchObject({
      net: '26.09',
      tax: '3.91',
      total: '30',
    });
  });

  it('takes a discount off what the customer pays', () => {
    const ten = discountLines([inside()], '10', 'SAR');
    expect(ten[0]!.discount).toBe('1.00');
    expect(priceSale(ten, 'SAR')).toMatchObject({ net: '7.83', tax: '1.17', total: '9' });
    const small = discountLines([inside()], '3.3', 'SAR');
    expect(small[0]!.discount).toBe('0.33');
    expect(priceSale(small, 'SAR')).toMatchObject({ net: '8.41', tax: '1.26', total: '9.67' });
    expect(() => priceSale([inside({ discount: '10.01' })], 'SAR')).toThrow('DISCOUNT_TOO_LARGE');
  });

  it('sits beside lines priced before tax, which are unchanged', () => {
    const r = priceSale([inside(), line({ itemId: ITEM(2) })], 'SAR');
    expect(r.lines[1]).toMatchObject({ net: '10.00', tax: '1.50' });
    expect(r.lines[1]).not.toHaveProperty('priceIncludesTax');
    expect(r.total).toBe('21.5');
  });

  const goods = (over: Partial<CatalogItem> = {}): CatalogItem => ({
    id: ITEM(1),
    sku: 'A',
    barcode: null,
    nameAr: 'صنف',
    nameEn: null,
    baseUnit: 'pc',
    unitPrice: '8.695652',
    taxCodeId: TAX,
    taxRate: '15',
    ...over,
  });

  it('shows what the customer pays, for either kind of item', () => {
    expect(shelfPrice(goods({ priceWithTax: '10' }), 'SAR')).toBe('10');
    expect(shelfPrice(goods({ unitPrice: '40' }), 'SAR')).toBe('46');
    expect(shelfPrice(goods({ unitPrice: '0' }), 'SAR')).toBe('0');
  });

  it('signs the flag only for items the catalogue gave a price with tax', async () => {
    const lines = toCartLines([
      { item: goods({ priceWithTax: '10' }), qty: 1 },
      { item: goods({ id: ITEM(2), unitPrice: '10' }), qty: 1 },
    ]);
    const priced = priceSale(lines, 'SAR');
    const keys = await generateDeviceKeys();
    const { signed } = await signSale(
      keys,
      { deviceId: 'd', shiftId: 's' },
      { seq: 0, hash: '' },
      {
        clientTxnId: 'c',
        soldAt: new Date('2027-01-10T09:00:00Z'),
        total: priced.total,
        lines: priced.lines,
      },
    );
    expect(JSON.parse(signed.payload).lines).toEqual([
      { itemId: ITEM(1), qty: '1', unitPrice: '10', taxCodeId: TAX, priceIncludesTax: true },
      { itemId: ITEM(2), qty: '1', unitPrice: '10', taxCodeId: TAX },
    ]);
  });

  it('gives back half of a line at 10.00 twice as 10.00 each', () => {
    // Two units at 10.00, the tax inside.
    const sale = (returned: string): ReturnableSale => ({
      txnId: 't',
      number: 'POS01-1',
      soldAt: '2027-01-10T09:00:00.000Z',
      lines: [
        {
          lineNo: 1,
          name: 'صنف',
          qty: '2',
          net: '17.39',
          tax: '2.61',
          returned,
          priceIncludesTax: true,
        },
      ],
    });
    const first = priceReturn(sale('0'), { 1: 1 }, 'SAR')!;
    const second = priceReturn(sale('1'), { 1: 1 }, 'SAR')!;
    expect([first.total, second.total]).toEqual(['10', '10']);
    expect(add(first.net, second.net)).toBe('17.39');
    expect(add(first.tax, second.tax)).toBe('2.61');
  });
});
