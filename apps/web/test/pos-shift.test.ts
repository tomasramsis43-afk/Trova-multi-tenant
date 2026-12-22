// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import { checkout } from '../lib/pos/checkout';
import { generateDeviceKeys } from '../lib/pos/device';
import { filterCatalog, findByCode, toCartLines, type CatalogItem } from '../lib/pos/cart';
import { fetchCatalog, loadCatalog, lotsLeft } from '../lib/pos/lots';
import { hashPin, verifyPin } from '../lib/pos/pin';
import { closeShift, openShift, registerDevice, retireDevice, type Call } from '../lib/pos/shift';
import { openPosStore, type PosStore } from '../lib/pos/store';
import { reserveBlock, syncPending, type Post } from '../lib/pos/sync';

const DEVICE = '33333333-3333-4333-8333-333333333333';
const SHIFT = '44444444-4444-4444-8444-444444444444';
const ITEM: CatalogItem = {
  id: '22222222-2222-4222-8222-222222222221',
  sku: 'WAT-600',
  barcode: '6281001',
  nameAr: 'مياه معدنية',
  nameEn: 'Water',
  baseUnit: 'pc',
  unitPrice: '10',
  taxCodeId: '11111111-1111-4111-8111-111111111111',
  taxRate: '15',
};

let n = 0;
async function store(shiftId: string | null = SHIFT, reservedTo = 10): Promise<PosStore> {
  const s = await openPosStore(`shift-${++n}`);
  await s.saveDevice({
    deviceId: DEVICE,
    keys: await generateDeviceKeys(),
    chain: { seq: 0, hash: '' },
    shiftId,
    reservedTo,
    blockSize: 10,
  });
  return s;
}
const sell = (s: PosStore) =>
  checkout(s, { lines: toCartLines([{ item: ITEM, qty: 1 }]), currency: 'SAR', receipt: null });

type Handler = (path: string, body: unknown) => unknown;
const fake = (handler: Handler): Call =>
  (async (path: string, init?: { body?: unknown }) => handler(path, init?.body)) as Call;

describe('reserveBlock', () => {
  it('keeps the chain position of a sale taken while the request was in flight', async () => {
    const s = await store();
    await reserveBlock(
      s,
      fake(async () => {
        await sell(s);
        return { rangeStart: 11, rangeEnd: 20 };
      }),
    );
    const device = (await s.loadDevice())!;
    expect(device.chain.seq).toBe(1);
    expect(device.reservedTo).toBe(20);
  });
});

describe('registerDevice', () => {
  it('sends the public key and stores a fresh device with no shift', async () => {
    const s = await openPosStore(`shift-${++n}`);
    let sent: Record<string, unknown> = {};
    await registerDevice(
      s,
      fake((_p, body) => ((sent = body as never), { id: DEVICE })),
      {
        code: 'POS01',
        name: 'الكاشير 1',
        warehouseId: 'w',
        cashAccountId: 'a',
        customerId: 'c',
      },
    );
    expect(typeof sent.publicKey).toBe('string');
    expect(await s.loadDevice()).toMatchObject({
      deviceId: DEVICE,
      shiftId: null,
      reservedTo: 0,
      chain: { seq: 0, hash: '' },
    });
  });
});

describe('openShift', () => {
  it('opens a shift and reserves numbers when none are left', async () => {
    const s = await store(null, 0);
    await openShift(
      s,
      fake((path) => (path.endsWith('/shifts') ? { id: SHIFT } : { rangeStart: 1, rangeEnd: 500 })),
      '100',
    );
    expect(await s.loadDevice()).toMatchObject({ shiftId: SHIFT, reservedTo: 500 });
  });

  it('adopts the shift the server already has open', async () => {
    const s = await store(null);
    await openShift(
      s,
      fake((path) => {
        if (path.endsWith('/shifts')) throw new ApiError(409, 'SHIFT_ALREADY_OPEN');
        return { openShiftId: SHIFT };
      }),
      '0',
    );
    expect((await s.loadDevice())!.shiftId).toBe(SHIFT);
  });
});

describe('closeShift', () => {
  it('refuses while a sale is still waiting to reach the server', async () => {
    const s = await store();
    await sell(s);
    const offline = fake(() => {
      throw new ApiError(0, 'NETWORK_ERROR');
    });
    await expect(closeShift(s, offline, '11.5')).rejects.toMatchObject({ code: 'UNSYNCED_SALES' });
    expect((await s.loadDevice())!.shiftId).toBe(SHIFT);
  });

  it('syncs first, then closes and clears the shift', async () => {
    const s = await store();
    await sell(s);
    const calls: string[] = [];
    const result = await closeShift(
      s,
      fake((path) => {
        calls.push(path);
        return path.endsWith('/sync')
          ? { results: [{ status: 'posted', seq: 1, id: 'x' }] }
          : { expected: '11.5', counted: '11.5', difference: '0' };
      }),
      '11.5',
    );
    expect(calls).toEqual([`/v1/pos/devices/${DEVICE}/sync`, `/v1/pos/shifts/${SHIFT}/close`]);
    expect(result.difference).toBe('0');
    expect((await s.loadDevice())!.shiftId).toBeNull();
  });
});

describe('meta', () => {
  it('keeps values such as the catalogue across reopen', async () => {
    const s = await openPosStore('meta-test');
    await s.setMeta('catalog', [ITEM]);
    const again = await openPosStore('meta-test');
    expect(await again.getMeta('catalog')).toEqual([ITEM]);
  });
});

describe('pin', () => {
  it('accepts only the right PIN and does not store it', async () => {
    const record = await hashPin('4821');
    expect(JSON.stringify(record)).not.toContain('4821');
    expect(await verifyPin('4821', record)).toBe(true);
    expect(await verifyPin('4822', record)).toBe(false);
  });
  it('refuses a PIN that is not 4 to 6 digits', async () => {
    await expect(hashPin('12')).rejects.toThrow('PIN_INVALID');
  });
});

describe('cart', () => {
  it('finds by barcode or sku, and searches Arabic names loosely', () => {
    expect(findByCode([ITEM], '6281001')).toBe(ITEM);
    expect(findByCode([ITEM], 'wat-600')).toBe(ITEM);
    expect(findByCode([ITEM], '999')).toBeNull();
    expect(filterCatalog([ITEM], 'معدنيه')).toEqual([ITEM]);
    expect(filterCatalog([ITEM], 'قهوة')).toEqual([]);
  });
});

describe('after the server refuses a sale', () => {
  async function refused() {
    const s = await store();
    await sell(s);
    await sell(s);
    const sent: number[] = [];
    const call = fake((_p, body) => {
      const n = (body as { sales: unknown[] }).sales.length;
      sent.push(n);
      return { results: [{ status: 'rejected', errorCode: 'CHAIN_BROKEN' }] };
    });
    await syncPending(s, call as Post, DEVICE);
    return { s, sent, call };
  }

  it('sends nothing more, so later sales stay pending on the device', async () => {
    const { s, sent, call } = await refused();
    const again = await syncPending(s, call as Post, DEVICE);
    expect(again.stopped).toBe('rejected');
    expect(sent).toEqual([2]);
    expect(await s.listSales('pending')).toHaveLength(1);
  });

  it('can hand the unsent sales over and start again, erasing nothing until then', async () => {
    const { s } = await refused();
    await expect(
      retireDevice(
        s,
        fake((path) => {
          if (path.endsWith('/revoke')) throw new ApiError(403, 'PERMISSION_DENIED');
          return { kept: 2 };
        }),
      ),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(await s.listSales()).toHaveLength(2);

    const sent: [string, number][] = [];
    await retireDevice(
      s,
      fake((path, body) => {
        sent.push([path.split('/').pop()!, (body as { sales?: unknown[] })?.sales?.length ?? 0]);
        return {};
      }),
    );
    expect(sent).toEqual([
      ['unsent', 2],
      ['revoke', 0],
    ]);
    expect(await s.loadDevice()).toBeNull();
    expect(await s.listSales()).toEqual([]);
  });

  it('finishes on a till that was revoked already', async () => {
    const { s } = await refused();
    await retireDevice(
      s,
      fake((path) => {
        if (path.endsWith('/revoke')) throw new ApiError(409, 'DEVICE_REVOKED');
        return {};
      }),
    );
    expect(await s.loadDevice()).toBeNull();
  });

  it('takes no new sale and does not close the shift', async () => {
    const { s, call } = await refused();
    await expect(sell(s)).rejects.toMatchObject({ code: 'SALE_REJECTED' });
    await expect(closeShift(s, call, '23')).rejects.toMatchObject({ code: 'UNSYNCED_SALES' });
  });
});

describe('closeShift with a lost reply', () => {
  it('clears the shift when the server says it is already closed', async () => {
    const s = await store();
    await expect(
      closeShift(
        s,
        fake(() => {
          throw new ApiError(409, 'SHIFT_CLOSED');
        }),
        '0',
      ),
    ).rejects.toMatchObject({ code: 'SHIFT_CLOSED' });
    expect((await s.loadDevice())!.shiftId).toBeNull();
  });
});

describe('fetchCatalog', () => {
  const PHONE: CatalogItem = {
    ...ITEM,
    tracking: 'serial',
    lots: [
      { code: 'S1', qty: '1', expiryDate: null },
      { code: 'S2', qty: '1', expiryDate: null },
    ],
  };
  const sellSerial = (s: PosStore, lotCode: string) =>
    checkout(s, {
      lines: toCartLines([{ item: PHONE, qty: 1, lotCode }]),
      currency: 'SAR',
      receipt: null,
    });
  const left = async (s: PosStore) => {
    const c = await loadCatalog(s);
    return lotsLeft(c.items[0]!, await s.listSales(), c.since).map((l) => l.code);
  };

  it('takes off the sales the server had not seen, and not the ones it had', async () => {
    const s = await store();
    await sellSerial(s, 'S0');
    await s.updateSale(1, { status: 'synced' });
    let asked = '';
    // S1 is sold while the answer is on its way.
    const call = fake(async (path) => {
      asked = path;
      await sellSerial(s, 'S1');
      return [PHONE];
    });
    expect((await fetchCatalog(s, call)).since).toBe(2);
    expect(asked).toBe(`/v1/pos/catalog?deviceId=${DEVICE}`);
    expect(await left(s)).toEqual(['S2']);

    // Still unsent at the next fetch, it stays off the list; once received the server counts it.
    await fetchCatalog(
      s,
      fake(() => [PHONE]),
    );
    expect(await left(s)).toEqual(['S2']);
    await s.updateSale(2, { status: 'synced' });
    await fetchCatalog(
      s,
      fake(() => [{ ...PHONE, lots: [PHONE.lots![1]!] }]),
    );
    expect(await left(s)).toEqual(['S2']);
  });

  it('keeps the last catalogue when the server cannot be reached', async () => {
    const s = await store();
    await fetchCatalog(
      s,
      fake(() => [PHONE]),
    );
    const down = fake(() => {
      throw new ApiError(0, 'NETWORK_ERROR');
    });
    await expect(fetchCatalog(s, down)).rejects.toThrow();
    expect(await left(s)).toEqual(['S1', 'S2']);
  });
});
