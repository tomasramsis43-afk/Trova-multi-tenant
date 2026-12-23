import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/accounting/fx/revaluation',
  useSearchParams: () => new URLSearchParams(),
}));

import FxRevaluationPage from '../app/(app)/accounting/fx/revaluation/page';
import type { Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

let access: Access;
let calls: { method: string; path: string; body: unknown }[];

const ACCESS: Access = {
  companyId: 'co',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: ['accounting'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
};

beforeEach(() => {
  calls = [];
  access = ACCESS;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: url, body: init.body ? JSON.parse(init.body as string) : null });
    const body: unknown = url.startsWith('/v1/me/access')
      ? { access }
      : url === '/v1/me'
        ? { user: { id: 'u1' }, companies: [], activeCompanyId: 'co' }
        : url.includes('/preview')
          ? {
              date: '2027-01-31',
              currencies: [
                {
                  currency: 'USD',
                  rate: '3.8',
                  blocked: null,
                  gain: '0',
                  loss: '2.87',
                  rows: [
                    {
                      accountId: 'ap',
                      side: 'ap',
                      partyId: 's1',
                      name: 'مورد الدولار',
                      fx: '-57.5',
                      base: '-215.63',
                      revalued: '-218.50',
                      adjustment: '-2.87',
                      kind: 'unrealized',
                    },
                  ],
                },
              ],
            }
          : url === '/v1/accounting/fx-revaluations' && method === 'GET'
            ? [
                {
                  id: 'r1',
                  date: '2026-12-31',
                  currency: 'EUR',
                  rate: '4.1',
                  gain: '1',
                  loss: '0',
                  reversed: false,
                },
              ]
            : url.endsWith('/unrealized')
              ? { saved: false, gainAccountId: 'g', lossAccountId: 'l' }
              : url.endsWith('/accounts')
                ? []
                : {};
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <SessionProvider fallback={<div />} failed={() => <div />}>
      <FxRevaluationPage />
    </SessionProvider>,
  );
const posts = () => calls.filter((c) => c.method === 'POST');

describe('foreign balance revaluation screen', () => {
  it('previews per party, posts what was shown and reverses a run', async () => {
    mount();
    fireEvent.change(await screen.findByLabelText('تاريخ التقييم'), {
      target: { value: '2027-01-31' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'معاينة' }));
    expect(await screen.findByText('مورد الدولار')).toBeTruthy();
    expect(screen.getByText('خسارة 2.87')).toBeTruthy();

    // A rate changed after the preview cannot be posted unseen.
    const post = screen.getByRole('button', { name: 'ترحيل التقييم' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('سعر USD'), { target: { value: '3.9' } });
    expect(post.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('سعر USD'), { target: { value: '3.8' } });
    fireEvent.click(post);
    await waitFor(() =>
      expect(posts()[0]?.body).toEqual({
        date: '2027-01-31',
        rates: [{ currency: 'USD', rate: '3.8' }],
      }),
    );

    fireEvent.click(await screen.findByRole('button', { name: 'عكس' }));
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد العكس' }));
    await waitFor(() => expect(posts()[1]?.path).toBe('/v1/accounting/fx-revaluations/r1/reverse'));
  });

  it('offers no posting or reversing to someone who only views the journal', async () => {
    access = { ...ACCESS, isOwner: false, permissions: ['accounting.journal.view'] };
    mount();
    expect(await screen.findByText('31/12/2026')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'معاينة' }));
    expect(await screen.findByText('مورد الدولار')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ترحيل التقييم' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'عكس' })).toBeNull();
  });
});
