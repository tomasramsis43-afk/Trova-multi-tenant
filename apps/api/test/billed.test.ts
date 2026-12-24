import type { TenantTx } from '@trova/db';
import { Prisma } from '@trova/db';
import { describe, expect, it } from 'vitest';
import { liveInvoices } from '../src/projects/billed.js';

const money = (v: string) => new Prisma.Decimal(v);

describe('which invoices still bill', () => {
  it('counts a free one, and drops one credited in full', async () => {
    const found = [
      { id: 'free', total: money('0') },
      { id: 'part', total: money('10') },
      { id: 'back', total: money('10') },
    ];
    const notes = [
      { invoiceId: 'part', total: money('4') },
      { invoiceId: 'back', total: money('10') },
    ];
    const tx = {
      salesInvoice: { findMany: async () => found },
      salesCreditNote: { findMany: async () => notes },
    } as unknown as TenantTx;
    const live = await liveInvoices(tx, ['free', 'part', 'back']);
    expect([...live]).toEqual(['free', 'part']);
  });
});
