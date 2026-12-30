import { describe, expect, it } from 'vitest';
import { receiptOf } from '../components/rep/receipt';
import type { Shop, Snapshot, VanItem } from '../lib/rep/queue';

const shop = { id: 'c1', nameAr: 'محل', invoices: [] } as unknown as Shop;
const items = [{ itemId: 'i1', name: 'صنف', taxRate: '15' }] as unknown as VanItem[];
const shot = { currency: 'SAR', rep: { name: 'سامي' } } as unknown as Snapshot;

describe("the rep's receipt", () => {
  it('lists lines with tax and offer, adding up to the total', () => {
    const receipt = receiptOf(
      {
        id: '00000000-0000-0000-0000-0000abcd1234',
        at: '2026-12-30T10:00:00Z',
        customerId: 'c1',
        kind: 'sale',
        lines: [{ itemId: 'i1', qty: '3', unitPrice: '10', taxCodeId: 't', discount: '3' }],
        total: '31.05',
        paid: '0',
      } as never,
      shot,
      shop,
      items,
    )!;
    expect(receipt.lines).toEqual([{ name: 'صنف', qty: '3', amount: '31.05' }]);
  });
});
