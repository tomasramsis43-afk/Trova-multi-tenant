import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

import MembersPage from '../app/(app)/settings/members/page';
import { offsetAccountOptions } from '../components/inventory/common';
import { SCREENS, canCompany, canSee, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

let calls: { method: string; path: string; body: unknown }[];

const ACCESS: Access = {
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: ['sales'],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};
const REPLIES: Record<string, unknown> = {
  'GET /v1/me': {
    user: { id: 'u1', email: 'a@b.co', mfaEnabled: true, emailVerifiedAt: 'x' },
    companies: [{ id: 'c1', legalName: 'Co', tradeName: null, countryCode: 'SA' }],
    activeCompanyId: 'c1',
  },
  'GET /v1/me/access': { access: ACCESS },
  'GET /v1/roles': [
    { id: 'owner', key: 'owner', nameAr: 'المالك' },
    { id: 'seller', key: 'seller', nameAr: 'موظف مبيعات' },
  ],
  'GET /v1/branches': [
    { id: 'b1', nameAr: 'الرياض' },
    { id: 'b2', nameAr: 'جدة' },
  ],
  'GET /v1/invitations': [],
  'GET /v1/members': [
    {
      id: 'm2',
      userId: 'u2',
      email: 's@b.co',
      status: 'active',
      joinedAt: null,
      roles: [{ roleId: 'seller', roleKey: 'seller', scopeType: 'branch', scopeId: 'b1' }],
    },
  ],
  'PUT /v1/members/m2/roles': { id: 'm2' },
  'POST /v1/invitations': { id: 'i1' },
};

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const body = REPLIES[`${method} ${path}`];
      return new Response(JSON.stringify(body ?? { code: 'NOT_FOUND' }), {
        status: body === undefined ? 404 : 200,
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = async () => {
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <MembersPage />
    </SessionProvider>,
  );
  await screen.findByText('موظف مبيعات (الرياض)');
};
const bodyOf = async (method: string) => {
  await waitFor(() => expect(calls.some((c) => c.method === method)).toBe(true));
  return calls.find((c) => c.method === method)!.body;
};

describe('giving a role for some branches', () => {
  it('invites to one branch, and never offers that for the owner', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'دعوة مستخدم' }));
    expect(screen.queryByLabelText('نطاق الدور')).toBeNull();
    fireEvent.change(screen.getByLabelText('البريد الإلكتروني'), { target: { value: 'n@b.co' } });
    fireEvent.change(screen.getByLabelText('الدور'), { target: { value: 'seller' } });
    fireEvent.change(screen.getByLabelText('نطاق الدور'), { target: { value: 'b2' } });
    fireEvent.click(screen.getByRole('button', { name: 'إرسال الدعوة' }));
    expect(await bodyOf('POST')).toEqual({
      email: 'n@b.co',
      roleId: 'seller',
      scopeType: 'branch',
      scopeId: 'b2',
    });
  });

  it('keeps the branches of a member and adds another', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'الأدوار' }));
    const dialog = within(screen.getByRole('dialog'));
    expect((dialog.getByLabelText('الرياض') as HTMLInputElement).checked).toBe(true);
    fireEvent.click(dialog.getByLabelText('جدة'));
    fireEvent.click(dialog.getByRole('button', { name: 'حفظ' }));
    expect(await bodyOf('PUT')).toEqual({
      roles: [
        { roleId: 'seller', scopeType: 'branch', scopeId: 'b1' },
        { roleId: 'seller', scopeType: 'branch', scopeId: 'b2' },
      ],
    });
  });
});

describe('the scope of a role', () => {
  const scope = () => screen.getByLabelText('نطاق دور موظف مبيعات') as HTMLSelectElement;
  const openDialog = () => {
    fireEvent.click(screen.getByRole('button', { name: 'الأدوار' }));
    return within(screen.getByRole('dialog'));
  };

  it('comes back as it was when the role is checked again', async () => {
    await mount();
    const dialog = openDialog();
    fireEvent.click(dialog.getByLabelText('موظف مبيعات'));
    fireEvent.click(dialog.getByLabelText('موظف مبيعات'));
    expect(scope().value).toBe('branches');
    fireEvent.click(dialog.getByRole('button', { name: 'حفظ' }));
    expect(await bodyOf('PUT')).toEqual({
      roles: [{ roleId: 'seller', scopeType: 'branch', scopeId: 'b1' }],
    });
  });

  it('is never assumed when the branches fail to load', async () => {
    const branches = REPLIES['GET /v1/branches'];
    delete REPLIES['GET /v1/branches'];
    try {
      render(
        <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
          <MembersPage />
        </SessionProvider>,
      );
      await screen.findByText('موظف مبيعات (فرع محدد)');
      expect(screen.getByRole('alert').textContent).toContain('تعذّر تحميل الفروع');

      fireEvent.click(screen.getByRole('button', { name: 'دعوة مستخدم' }));
      fireEvent.change(screen.getByLabelText('البريد الإلكتروني'), {
        target: { value: 'n@b.co' },
      });
      fireEvent.change(screen.getByLabelText('الدور'), { target: { value: 'seller' } });
      const send = screen.getByRole('button', { name: 'إرسال الدعوة' }) as HTMLButtonElement;
      expect(send.disabled).toBe(true);
      fireEvent.change(screen.getByLabelText('نطاق الدور'), { target: { value: 'company' } });
      fireEvent.click(send);
      expect(await bodyOf('POST')).toEqual({
        email: 'n@b.co',
        roleId: 'seller',
        scopeType: 'tenant',
      });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      // The branches the member already has are kept as they are.
      const dialog = openDialog();
      fireEvent.click(dialog.getByLabelText('موظف مبيعات'));
      fireEvent.click(dialog.getByLabelText('موظف مبيعات'));
      fireEvent.click(dialog.getByRole('button', { name: 'حفظ' }));
      expect(await bodyOf('PUT')).toEqual({
        roles: [{ roleId: 'seller', scopeType: 'branch', scopeId: 'b1' }],
      });
    } finally {
      REPLIES['GET /v1/branches'] = branches;
    }
  });
});

describe('what a role held for some branches sees', () => {
  const branchUser: Access = {
    ...ACCESS,
    isOwner: false,
    permissions: ['pos.sales.create', 'inventory.items.manage', 'inventory.adjustments.create'],
    branchOnly: ['pos.sales.create', 'inventory.items.manage', 'inventory.adjustments.create'],
    modules: ['pos', 'inventory'],
  };

  it('hides the till and company-wide actions', () => {
    const cashier = SCREENS.find((s) => s.id === 'cashier')!;
    expect(canSee(cashier, branchUser)).toBe(false);
    expect(canSee(cashier, { ...branchUser, branchOnly: [] })).toBe(true);
    expect(canCompany(branchUser, 'inventory.items.manage')).toBe(false);
  });

  it('takes accounts from the options, and from the chart on an older server', async () => {
    REPLIES['GET /v1/accounting/accounts'] = [{ id: 'chart' }];
    expect(await offsetAccountOptions()).toEqual([{ id: 'chart' }]);
    REPLIES['GET /v1/inventory/adjustments/options'] = { accounts: [{ id: 'own' }] };
    expect(await offsetAccountOptions()).toEqual([{ id: 'own' }]);
  });
});
