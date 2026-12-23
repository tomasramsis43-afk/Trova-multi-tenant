import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/accounting/fx',
  useSearchParams: () => new URLSearchParams(),
}));

import FxPage from '../app/(app)/accounting/fx/page';
import { visibleScreens, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown): Reply => ({ status: 200, body });
const sent = (method: string) => calls.filter((c) => c.method === method);

const ACCESS: Access = {
  companyId: 'co',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: ['accounting'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
};
const account = (id: string, code: string, type: string) => ({
  id,
  code,
  nameAr: `حساب ${code}`,
  type,
  isPostable: true,
  isActive: true,
  controlKind: null,
});

beforeEach(() => {
  calls = [];
  replies = {
    'GET /v1/me': ok({ user: { id: 'u1' }, companies: [], activeCompanyId: 'co' }),
    'GET /v1/me/access': ok({ access: ACCESS }),
    'GET /v1/accounting/fx-rates': ok([
      { currency: 'USD', rateDate: '2027-02-01', rate: '3.75', source: 'manual' },
    ]),
    'GET /v1/accounting/fx-settings': ok({ saved: false, realizedAccountId: 'r1' }),
    'GET /v1/accounting/accounts': ok([
      account('r1', '4104', 'revenue'),
      account('r2', '4103', 'revenue'),
      account('c1', '1101', 'asset'),
    ]),
    'PUT /v1/accounting/fx-rates': ok({}),
    'PUT /v1/accounting/fx-settings': ok({}),
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: url, body: init.body ? JSON.parse(init.body as string) : null });
    const r = replies[`${method} ${url}`] ?? { status: 404, body: { code: 'NOT_FOUND' } };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <SessionProvider fallback={<div />} failed={() => <div />}>
      <FxPage />
    </SessionProvider>,
  );
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('exchange rates screen', () => {
  it('lists rates and adds one, never in the base currency', async () => {
    mount();
    expect(await screen.findByText('01/02/2027')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'سعر جديد' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('option', { name: 'SAR' })).toBeNull();
    type('العملة', 'EUR');
    type('التاريخ', '2027-03-01');
    type('السعر', '4.1');
    fireEvent.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(sent('PUT')[0]?.body).toEqual({ currency: 'EUR', date: '2027-03-01', rate: '4.1' }),
    );
  });

  it('offers only revenue accounts for the differences and saves the choice', async () => {
    mount();
    const select = await screen.findByLabelText('الحساب');
    expect(within(select).queryByRole('option', { name: '1101 حساب 1101' })).toBeNull();
    fireEvent.change(select, { target: { value: 'r2' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الحساب' }));
    await waitFor(() => expect(sent('PUT')[0]?.body).toEqual({ realizedAccountId: 'r2' }));
  });

  it('is read only without the right to manage accounts', async () => {
    replies['GET /v1/me/access'] = ok({
      access: { ...ACCESS, isOwner: false, permissions: ['accounting.journal.view'] },
    });
    mount();
    expect(await screen.findByText('01/02/2027')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'سعر جديد' })).toBeNull();
    expect(screen.queryByLabelText('الحساب')).toBeNull();
    expect(calls.some((c) => c.path === '/v1/accounting/accounts')).toBe(false);
  });

  it('is listed under accounting', () => {
    const seen = (permissions: string[]) =>
      visibleScreens({ ...ACCESS, permissions }).find((s) => s.href === '/accounting/fx');
    expect(seen(['accounting.journal.view'])).toMatchObject({ group: 'accounting' });
    expect(seen([])).toBeUndefined();
  });
});
