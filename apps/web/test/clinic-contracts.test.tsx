import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic',
  useSearchParams: () => new URLSearchParams(),
}));

import { ApprovalPanel } from '../components/clinic/approvals';
import { ContractDialog } from '../components/clinic/contract-dialog';
import type { Bill, Insurer } from '../components/clinic/data';
import { TestsFeeDialog } from '../components/clinic/tests-fee-dialog';
import { SessionProvider } from '../lib/session';

const BILL: Bill = {
  contract: true,
  covered: '160.00',
  uncovered: '50.00',
  uncoveredCount: 1,
  share: '32.00',
  patient: '82.00',
  billed: '128.00',
  approval: { missing: 0, exceeded: null, emergency: false },
};

let calls: { method: string; path: string; body: unknown }[];
/** What the tests-fee preview answers beside the usual fields. */
let insurance: object | null;
let approvals: Response | null;

beforeEach(() => {
  calls = [];
  insurance = null;
  approvals = null;
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const url = path.split('?')[0]!;
      if (url === '/v1/clinic/approvals' && approvals) return approvals;
      const body =
        url === '/v1/me'
          ? {
              user: { id: 'u1', email: 'a@b.co', emailVerifiedAt: 'x', mfaEnabled: true },
              companies: [],
              activeCompanyId: 'c1',
            }
          : url === '/v1/me/access'
            ? {
                access: {
                  company: { legalName: 'Co', countryCode: 'SA', baseCurrency: 'SAR' },
                  isOwner: false,
                  permissions: ['clinic.billing.collect', 'clinic.setup.manage'],
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : method !== 'GET'
              ? { id: 'new' }
              : url.endsWith('/tests-fee')
                ? {
                    patient: 'مريض أول',
                    count: 2,
                    total: '210.00',
                    content: 'tests',
                    accounts: [{ id: 'cash', code: '1101', nameAr: 'الصندوق' }],
                    insurance,
                  }
                : url.endsWith('/contract')
                  ? { rates: [], prices: [] }
                  : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(cleanup);

const show = (ui: ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {ui}
    </SessionProvider>,
  );
const posted = () => calls.find((c) => c.method !== 'GET')?.body as Record<string, unknown>;
const collect = async () => {
  const button = await screen.findByRole('button', { name: 'تحصيل' });
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  fireEvent.click(button);
  await waitFor(() => expect(posted()).toBeDefined());
};
const dialog = () => show(<TestsFeeDialog appointmentId="a" onClose={vi.fn()} onSaved={vi.fn()} />);

describe('collecting under a contract', () => {
  it('sends nothing new to a server that knows no contracts', async () => {
    insurance = { insurer: 'شركة', share: '20.00' };
    dialog();
    await collect();
    expect(posted()).toEqual({
      amount: '20.00',
      accountId: 'cash',
      insured: true,
      total: '210.00',
    });
  });

  it('shows the breakdown and sends the figure the desk saw', async () => {
    insurance = { insurer: 'شركة', share: '82.00', bill: BILL };
    dialog();
    await screen.findByText(/المغطى بسعر العقد/);
    expect(screen.getByText(/غير المغطى/)).toBeDefined();
    await collect();
    expect(posted()).toMatchObject({ amount: '82.00', billed: '128.00' });
  });

  it('waits for a missing approval', async () => {
    insurance = {
      insurer: 'شركة',
      share: '82.00',
      bill: { ...BILL, approval: { missing: 2, exceeded: null, emergency: false } },
    };
    dialog();
    await screen.findByText('بنود تحتاج إلى موافقة مسبقة: 2');
    expect(screen.getByRole('button', { name: 'تحصيل' })).toHaveProperty('disabled', true);
  });

  it('never holds an emergency', async () => {
    insurance = {
      insurer: 'شركة',
      share: '82.00',
      bill: { ...BILL, approval: { missing: 2, exceeded: null, emergency: true } },
    };
    dialog();
    await screen.findByText(/حالة طوارئ/);
    await collect();
    expect(posted()).toMatchObject({ billed: '128.00' });
  });
});

describe('prior approvals and contract screens', () => {
  it('shows nothing when the server has no approvals', async () => {
    approvals = new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 });
    show(<ApprovalPanel source={{ appointmentId: 'a' }} />);
    await waitFor(() => expect(calls.some((c) => c.path.includes('/approvals'))).toBe(true));
    expect(screen.queryByText('الموافقات المسبقة')).toBeNull();
  });

  it('saves all seven kinds of service', async () => {
    show(<ContractDialog insurer={{ id: 'i', name: 'شركة' } as Insurer} onClose={vi.fn()} />);
    const save = await screen.findByRole('button', { name: 'حفظ أسعار الأنواع' });
    fireEvent.change(screen.getAllByLabelText('الخصم %')[1]!, { target: { value: '٢٠' } });
    fireEvent.click(save);
    await waitFor(() => expect(posted()).toBeDefined());
    const rates = posted().rates as { kind: string; discountPercent: string }[];
    expect(rates).toHaveLength(7);
    expect(rates[1]).toMatchObject({ kind: 'lab', discountPercent: '20' });
  });
});
