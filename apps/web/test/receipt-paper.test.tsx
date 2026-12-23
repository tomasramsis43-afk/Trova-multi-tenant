// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ReceiptPaper } from '../components/sales/receipt-paper';
import { activate } from '../lib/i18n';
import en from '../lib/i18n/en';
import { SessionProvider } from '../lib/session';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/sales/receipts/r1',
}));

afterEach(() => {
  cleanup();
  activate(null);
  vi.unstubAllGlobals();
});

it('prints the receipt voucher in Arabic while the screen is in English', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    const replies: Record<string, unknown> = {
      '/v1/me': { user: { id: 'u1' }, companies: [], activeCompanyId: 't' },
      '/v1/me/access': {
        access: {
          companyId: 't',
          company: { legalName: 'شركة', baseCurrency: 'SAR' },
          permissions: [],
          modules: ['sales'],
        },
      },
    };
    const body = replies[url.split('?')[0]!];
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 });
  });
  activate(en);
  render(
    <SessionProvider fallback={null} failed={() => null}>
      <ReceiptPaper
        receipt={{
          id: 'r1',
          number: 'RV-1',
          customerId: 'c1',
          branchId: 'b1',
          date: '2026-12-23',
          amount: '100.00',
          accountId: 'a1',
          reference: null,
          memo: null,
          reversal: null,
          allocations: [{ invoiceId: 'i1', amount: '60.00' }],
        }}
        customer={undefined}
        account={null}
        numbers={new Map([['i1', 'INV-1']])}
        left="40.00"
      />
    </SessionProvider>,
  );
  const paper = () => document.querySelector('body > .print-portal')?.textContent ?? '';
  await waitFor(() => expect(paper()).toContain('سند قبض'));
  expect(paper()).toContain('ر.س');
  expect(paper()).toContain('INV-1');
  expect(paper()).toContain('غير الموزع: 40.00');
  expect(paper()).not.toMatch(/Receipt|Invoice|Amount/);
});
