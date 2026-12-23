// @vitest-environment node
import 'fake-indexeddb/auto';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { checkout, PosError, rangeStatus } from '../lib/pos/checkout';
import { exportPublicKey, generateDeviceKeys } from '../lib/pos/device';
import { openPosStore, type PosStore } from '../lib/pos/store';
import { reserveBlock, syncPending, type Post } from '../lib/pos/sync';

const DEVICE = '33333333-3333-4333-8333-333333333333';
const SHIFT = '44444444-4444-4444-8444-444444444444';
const ITEM = '22222222-2222-4222-8222-222222222221';
const TAX = '11111111-1111-4111-8111-111111111111';
const lines = [{ itemId: ITEM, qty: '2', unitPrice: '10', taxCodeId: TAX, taxRate: '15' }];

let n = 0;
async function freshStore(over: { reservedTo?: number; shiftId?: string | null } = {}) {
  const store = await openPosStore(`test-${++n}`);
  await store.saveDevice({
    deviceId: DEVICE,
    keys: await generateDeviceKeys(),
    chain: { seq: 0, hash: '' },
    shiftId: over.shiftId === undefined ? SHIFT : over.shiftId,
    reservedTo: over.reservedTo ?? 10,
    blockSize: 10,
  });
  return store;
}

const sell = (store: PosStore) => checkout(store, { lines, currency: 'SAR', receipt: { n } });

describe('checkout', () => {
  it('signs sales into a chain the server would accept, and persists the position', async () => {
    const store = await freshStore();
    const a = await sell(store);
    const b = await sell(store);
    expect(a.sale.total).toBe('23');
    expect(a.sale.seq).toBe(1);
    expect(b.sale.seq).toBe(2);
    expect(JSON.parse(b.sale.payload).prevHash).toBe(
      createHash('sha256').update(a.sale.payload).digest('hex'),
    );
    const device = (await store.loadDevice())!;
    expect(device.chain).toEqual({
      seq: 2,
      hash: createHash('sha256').update(b.sale.payload).digest('hex'),
    });
    const key = createPublicKey({
      key: Buffer.from(await exportPublicKey(device.keys.publicKey), 'base64'),
      format: 'der',
      type: 'spki',
    });
    expect(
      verify(
        'sha256',
        Buffer.from(b.sale.payload),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(b.sale.signature, 'base64'),
      ),
    ).toBe(true);
  });

  it('keeps a numbering gap-free when two sales are rung at once', async () => {
    const store = await freshStore();
    const results = await Promise.all([sell(store), sell(store), sell(store)]);
    expect(results.map((r) => r.sale.seq).sort()).toEqual([1, 2, 3]);
    const sales = await store.listSales();
    for (let i = 1; i < sales.length; i++) {
      expect(JSON.parse(sales[i]!.payload).prevHash).toBe(
        createHash('sha256')
          .update(sales[i - 1]!.payload)
          .digest('hex'),
      );
    }
  });

  it('stops when the reserved numbers run out instead of inventing one', async () => {
    const store = await freshStore({ reservedTo: 1 });
    await sell(store);
    await expect(sell(store)).rejects.toMatchObject({ code: 'NUMBER_RANGE_EXHAUSTED' });
    expect((await store.listSales()).length).toBe(1);
  });

  it('needs an open shift and a registered device', async () => {
    const store = await freshStore({ shiftId: null });
    await expect(sell(store)).rejects.toBeInstanceOf(PosError);
    await expect(sell(store)).rejects.toMatchObject({ code: 'NO_OPEN_SHIFT' });
    const empty = await openPosStore(`test-${++n}`);
    await expect(sell(empty)).rejects.toMatchObject({ code: 'DEVICE_NOT_REGISTERED' });
  });

  it('warns when under a fifth of the block is left', () => {
    const d = (seq: number) => ({ chain: { seq }, reservedTo: 500, blockSize: 500 });
    expect(rangeStatus(d(300))).toMatchObject({ left: 200, low: false, exhausted: false });
    expect(rangeStatus(d(401))).toMatchObject({ left: 99, low: true });
    expect(rangeStatus(d(500))).toMatchObject({ left: 0, low: true, exhausted: true });
  });
});

describe('syncPending', () => {
  const serverSays =
    (results: unknown[]): Post =>
    async () =>
      ({ results }) as never;

  it('marks posted and failed sales and leaves nothing pending', async () => {
    const store = await freshStore();
    await sell(store);
    await sell(store);
    const out = await syncPending(
      store,
      serverSays([
        { status: 'posted', seq: 1, id: 'a' },
        { status: 'failed', seq: 2, id: 'b', errorCode: 'TOTAL_MISMATCH' },
      ]),
      DEVICE,
    );
    expect(out).toMatchObject({ synced: 1, failed: 1, stopped: null });
    expect((await store.listSales()).map((s) => [s.status, s.errorCode])).toEqual([
      ['synced', undefined],
      ['failed', 'TOTAL_MISMATCH'],
    ]);
  });

  it('keeps everything pending when the network is down', async () => {
    const store = await freshStore();
    await sell(store);
    const out = await syncPending(
      store,
      async () => {
        throw new ApiError(0, 'NETWORK_ERROR');
      },
      DEVICE,
    );
    expect(out.stopped).toBe('network');
    expect((await store.listSales('pending')).length).toBe(1);
  });

  it('stops at a refused sale and keeps the ones after it pending', async () => {
    const store = await freshStore();
    for (let i = 0; i < 3; i++) await sell(store);
    const out = await syncPending(
      store,
      serverSays([
        { status: 'posted', seq: 1, id: 'a' },
        { status: 'rejected', errorCode: 'CHAIN_BROKEN' },
      ]),
      DEVICE,
    );
    expect(out).toMatchObject({ synced: 1, stopped: 'rejected', errorCode: 'CHAIN_BROKEN' });
    expect((await store.listSales()).map((s) => s.status)).toEqual([
      'synced',
      'rejected',
      'pending',
    ]);
  });

  it('sends the signed bytes untouched and in order', async () => {
    const store = await freshStore();
    const a = await sell(store);
    const b = await sell(store);
    let sent: unknown;
    await syncPending(
      store,
      (async (_path: string, init: { body?: unknown }) => {
        sent = init.body;
        return { results: [] };
      }) as Post,
      DEVICE,
    );
    expect(sent).toEqual({
      sales: [
        { payload: a.sale.payload, signature: a.sale.signature },
        { payload: b.sale.payload, signature: b.sale.signature },
      ],
    });
  });

  it('does nothing when the queue is empty', async () => {
    const store = await freshStore();
    let called = false;
    await syncPending(
      store,
      (async () => {
        called = true;
      }) as unknown as Post,
      DEVICE,
    );
    expect(called).toBe(false);
  });
});

describe('reserveBlock', () => {
  let store: PosStore;
  beforeEach(async () => {
    store = await freshStore({ reservedTo: 5 });
  });

  it('records the new range on the device', async () => {
    const post = (async (path: string) => {
      expect(path).toBe(`/v1/pos/devices/${DEVICE}/blocks`);
      return { rangeStart: 6, rangeEnd: 15 };
    }) as unknown as Post;
    await reserveBlock(store, post);
    expect((await store.loadDevice())!.reservedTo).toBe(15);
  });
});
