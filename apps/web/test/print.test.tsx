// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import LabelsPage from '../app/(app)/inventory/labels/page';
import { A4Document } from '../components/print/a4-document';
import { code128 } from '../lib/barcode';
import { SessionProvider } from '../lib/session';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/inventory/labels',
}));

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;

const ITEM = {
  id: 'i1',
  sku: 'SKU1',
  barcode: '6281000000017',
  nameAr: 'صنف',
  isStocked: true,
  isActive: true,
  salePrice: '10.00',
  saleTaxCodeId: 't1',
};

beforeEach(() => {
  replies = {
    'GET /v1/me': {
      status: 200,
      body: { user: { id: 'u1' }, companies: [], activeCompanyId: 't' },
    },
    'GET /v1/me/access': {
      status: 200,
      body: {
        access: {
          companyId: 't',
          company: { legalName: 'شركة', baseCurrency: 'SAR' },
          permissions: ['inventory.items.view'],
          modules: ['inventory'],
        },
      },
    },
    'GET /v1/inventory/items': { status: 200, body: [ITEM] },
    'GET /v1/sales/tax-codes': { status: 200, body: [{ id: 't1', rate: '15' }] },
  };
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
    const path = url.split('?')[0]!;
    const reply = replies[`${init?.method ?? 'GET'} ${path}`] ?? { status: 404 };
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrap = (node: React.ReactNode) =>
  render(
    <SessionProvider fallback={null} failed={() => null}>
      {node}
    </SessionProvider>,
  );
const printed = () => document.querySelector('body > .print-portal');

describe('code128', () => {
  it('encodes digits and Latin text, starting and ending with the standard bars', () => {
    const bars = code128('6281000000017')!;
    expect(bars.startsWith('11010')).toBe(true);
    expect(bars.endsWith('1100011101011')).toBe(true);
    expect(code128('AB-1')).not.toBeNull();
  });
  it('refuses what a scanner could not read back', () => {
    expect(code128('صنف')).toBeNull();
    expect(code128('')).toBeNull();
  });
});

describe('barcode labels', () => {
  it('prints the chosen number of labels with the tax-inclusive price', async () => {
    wrap(<LabelsPage />);
    const box = await screen.findByLabelText('بحث بالاسم أو الرمز أو الباركود');
    fireEvent.change(box, { target: { value: ITEM.barcode } });
    fireEvent.keyDown(box, { key: 'Enter' });
    const copies = await screen.findByLabelText('عدد نسخ صنف');
    fireEvent.change(copies, { target: { value: '3' } });
    await waitFor(() => expect(printed()?.querySelectorAll('.lbl')).toHaveLength(3));
    expect(printed()!.textContent).toContain('11.50');
    expect(printed()!.textContent).toContain(ITEM.barcode);
  });

  it('prints the price typed with tax as it is', async () => {
    replies['GET /v1/inventory/items'] = {
      status: 200,
      body: [{ ...ITEM, salePrice: '8.695652', salePriceGross: '10' }],
    };
    wrap(<LabelsPage />);
    const box = await screen.findByLabelText('بحث بالاسم أو الرمز أو الباركود');
    fireEvent.change(box, { target: { value: ITEM.barcode } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await screen.findByLabelText('عدد نسخ صنف');
    await waitFor(() => expect(printed()?.querySelectorAll('.lbl')).toHaveLength(1));
    expect(printed()!.textContent).toContain('10.00');
    expect(printed()!.textContent).not.toContain('8.70');
  });
});

describe('A4 document', () => {
  const doc = {
    title: 'فاتورة مبيعات',
    number: 'INV-1',
    warning: null,
    dates: [['التاريخ', '2026-12-01']] as [string, string][],
    customer: { nameAr: 'عميل', vatNumber: '300', address: 'الرياض' },
    lines: [
      {
        key: 1,
        name: 'صنف',
        qty: '2',
        unitPrice: '50',
        discount: '0',
        net: '100.00',
        tax: '15.00',
        taxRate: '15',
      },
    ],
    totals: { netTotal: '100.00', taxTotal: '15.00', total: '115.00' },
    notes: [null],
  };

  it('shows the seller from the print header, without company settings rights', async () => {
    replies['GET /v1/sales/print-header'] = {
      status: 200,
      body: { legalName: 'شركة', tradeName: null, vatNumber: '3111', crNumber: '1010' },
    };
    wrap(<A4Document {...doc} />);
    await waitFor(() => expect(printed()?.textContent).toContain('3111'));
    expect(printed()!.textContent).toContain('1010');
    expect(printed()!.textContent).toContain('115.00');
  });

  it('prints the price and discount with tax under those before it', async () => {
    const [line] = doc.lines;
    wrap(
      <A4Document
        {...doc}
        lines={[{ ...line!, discount: '1', grossUnitPrice: '57.5', grossDiscount: '1.15' }]}
      />,
    );
    await waitFor(() => expect(printed()?.textContent).toContain('شامل الضريبة 57.50'));
    expect(printed()!.textContent).toContain('شامل الضريبة 1.15');
    expect(printed()!.textContent).toContain('50.00');
  });

  it('falls back to the company settings on a server without the print header', async () => {
    replies['GET /v1/company'] = { status: 200, body: { legalName: 'شركة', vatNumber: '3222' } };
    wrap(<A4Document {...doc} />);
    await waitFor(() => expect(printed()?.textContent).toContain('3222'));
  });
});
