import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/payouts/d1',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'd1' }),
}));

import DoctorPayoutsPage from '../app/(app)/clinic/payouts/[id]/page';
import { SessionProvider } from '../lib/session';

const account = (id: string) => ({ id, code: id, name: id });
const STATEMENT = {
  doctor: { id: 'd1', name: 'د. سالم' },
  brought: '0',
  items: [],
  balance: '0',
  settledUntil: null,
  opened: false,
  accounts: {
    expense: [account('5300')],
    payable: [account('2300')],
    equity: [],
    cash: [],
    last: { expense: '5300', payable: '2300' },
  },
};
const LINE = {
  date: '2026-01-05',
  fileNo: 'F-1',
  kind: 'visit',
  role: 'doctor',
  invoice: 'INV-1',
  service: null,
  patient: null,
  base: '200',
  mode: 'percent',
  value: '40',
  basis: 'collected',
  amount: '80',
  over: false,
};

let calls: { method: string; path: string; body: unknown }[];
let statement: Response | object;
let refuse: boolean;

beforeEach(() => {
  calls = [];
  statement = STATEMENT;
  refuse = false;
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const url = path.split('?')[0]!;
      if (url === '/v1/clinic/payouts/d1' && statement instanceof Response) return statement;
      if (method !== 'GET' && refuse)
        return new Response(JSON.stringify({ code: 'SHARE_CHANGED' }), { status: 409 });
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
                  permissions: ['clinic.payouts.manage'],
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : url.endsWith('/preview')
              ? { until: path.split('until=')[1], total: '80', lines: [LINE] }
              : url.endsWith('/rules')
                ? { rules: [], tests: [], procedures: [], settledUntil: null }
                : method !== 'GET'
                  ? { id: 'new' }
                  : statement;
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(cleanup);

const show = () =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <DoctorPayoutsPage />
    </SessionProvider>,
  );
const open = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

describe("a doctor's shares", () => {
  it('settles the amount on screen, and says when it has changed', async () => {
    refuse = true;
    show();
    await open('التسوية القادمة');
    await open('اعتماد التسوية وتسجيل القيد');
    await screen.findByText('تغيّر المبلغ المستحق. راجع البنود ثم أعد الاعتماد.');
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({
      amount: '80',
      expenseAccountId: '5300',
      payableAccountId: '2300',
    });
  });

  it('gives a doctor looking at their own nothing to press', async () => {
    statement = { ...STATEMENT, accounts: null };
    show();
    await screen.findByRole('button', { name: 'كشف الحساب' });
    expect(screen.queryByRole('button', { name: 'دفعة' })).toBeNull();
    await open('التسوية القادمة');
    await screen.findByText('الإجمالي', { exact: false });
    expect(screen.queryByRole('button', { name: 'اعتماد التسوية وتسجيل القيد' })).toBeNull();
    await open('القواعد');
    await screen.findByText('لا توجد قواعد، فلا تُحسب مستحقات');
    expect(screen.queryByRole('button', { name: 'إضافة القاعدة' })).toBeNull();
  });

  it('says that a share for requesting tests may be prohibited', async () => {
    show();
    await open('القواعد');
    fireEvent.change(await screen.findByLabelText('نوع الخدمة'), { target: { value: 'lab' } });
    expect(screen.getByText(/قد تحظر الأنظمة/)).toBeDefined();
  });

  it('says it is unavailable against an older server', async () => {
    statement = new Response('{}', { status: 404 });
    show();
    await waitFor(() =>
      expect(screen.getByText('مستحقات الأطباء غير متاحة الآن. حاول بعد قليل.')).toBeDefined(),
    );
  });
});
