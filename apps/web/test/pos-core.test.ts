// @vitest-environment node
import { createHash, createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { exportPublicKey, generateDeviceKeys, signSale, type ChainState } from '../lib/pos/device';
import { discountLines, priceSale, SaleError, type CartLine } from '../lib/pos/sale';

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
