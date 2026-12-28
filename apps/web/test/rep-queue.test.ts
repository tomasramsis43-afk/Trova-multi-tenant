// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../lib/api';
import {
  enqueue,
  savedQueue,
  sync,
  typedNumber,
  withPending,
  type Call,
  type Op,
  type Snapshot,
} from '../lib/rep/queue';

const snapshot: Snapshot = {
  date: '2027-01-01',
  currency: 'SAR',
  rep: { id: 'r1', name: 'Sami' },
  items: [
    {
      itemId: 'i1',
      sku: 'A',
      name: 'A',
      unit: 'pcs',
      tracking: 'none',
      qty: '10',
      unitPrice: '10',
      priceWithTax: null,
      taxCodeId: 't',
      taxRate: '15',
    },
  ],
  customers: [
    {
      id: 'c1',
      nameAr: 'محل',
      phone: null,
      city: null,
      district: null,
      visit: null,
      balance: '0',
      prices: {},
      invoices: [],
    },
  ],
};

const sale: Op = {
  id: 'op1',
  at: '2027-01-01T08:00:00.000Z',
  customerId: 'c1',
  kind: 'sale',
  lines: [{ itemId: 'i1', qty: '3', unitPrice: '10', taxCodeId: 't' }],
  total: '34.5',
  paid: '0',
};

describe("the rep's queue", () => {
  beforeEach(() => localStorage.clear());

  it('reads the digits an Arabic keyboard types', () => {
    expect(typedNumber('١٬٢٥٠٫٥', 2)).toBe('1250.5');
    expect(typedNumber('۳', 4)).toBe('3');
    expect(typedNumber('1.234', 2)).toBeNull();
    expect(typedNumber('1,250.5', 2)).toBe('1250.5');
    expect(typedNumber('12,5', 2)).toBeNull();
  });

  it('shows the van and the debt with what still waits', () => {
    const seen = withPending(snapshot, [{ op: sale, status: 'pending' }]);
    expect(seen.items[0]!.qty).toBe('7');
    expect(seen.customers[0]).toMatchObject({ balance: '34.5', visit: 'sold' });
    expect(snapshot.items[0]!.qty).toBe('10');
  });

  it('keeps everything while there is no network, and sends it once there is', async () => {
    enqueue('r1', sale);
    const down: Call = () => Promise.reject(new ApiError(0, 'NETWORK_ERROR'));
    await expect(sync(down)).rejects.toThrow();
    expect(savedQueue('r1')).toHaveLength(1);
    const sent: unknown[] = [];
    const up = (async (path: string, init?: { body?: unknown }) => {
      if (!path.endsWith('/ops')) return snapshot;
      sent.push(init!.body);
      return { results: [{ id: 'op1', status: 'refused', errorCode: 'PRICE_CHANGED' }] };
    }) as Call;
    await sync(up);
    expect(sent).toHaveLength(1);
    expect(savedQueue('r1')).toMatchObject([{ status: 'refused', errorCode: 'PRICE_CHANGED' }]);
    await sync(up);
    expect(sent).toHaveLength(1);
  });

  it('keeps showing what was sent until a picture that has it arrives', async () => {
    enqueue('r1', sale);
    let gets = 0;
    const lost = (async (path: string) => {
      if (path.endsWith('/ops')) return { results: [{ id: 'op1', status: 'posted' }] };
      if (gets++) throw new ApiError(0, 'NETWORK_ERROR');
      return snapshot;
    }) as Call;
    await expect(sync(lost)).rejects.toThrow();
    expect(withPending(snapshot, savedQueue('r1')).items[0]!.qty).toBe('7');
    await sync((async () => snapshot) as Call);
    expect(savedQueue('r1')).toEqual([]);
  });

  it("never sends one rep's work as another's", async () => {
    enqueue('other', sale);
    const up = (async (path: string) => {
      expect(path.endsWith('/ops')).toBe(false);
      return snapshot;
    }) as Call;
    await sync(up);
    expect(savedQueue('other')).toHaveLength(1);
  });
});
