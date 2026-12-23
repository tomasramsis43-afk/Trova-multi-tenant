import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

import DelegationsPage from '../app/(app)/approvals/delegations/page';
import PosAdminPage from '../app/(app)/pos-admin/page';
import { delegationRange } from '../lib/delegation';
import { groupOfPath, visibleScreens, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];

const ok = (body: unknown, status = 200): Reply => ({ status, body });
const ACCESS: Access = {
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: false,
  mfaSetupRequired: false,
  permissions: ['pos.devices.manage', 'pos.sales.view'],
  modules: ['pos'],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};
const allow = (...permissions: string[]) => {
  replies['GET /v1/me/access'] = ok({ access: { ...ACCESS, permissions } });
};

beforeEach(() => {
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', mfaEnabled: true, emailVerifiedAt: 'x' },
      companies: [{ id: 'c1', legalName: 'Co', tradeName: null, countryCode: 'SA' }],
      activeCompanyId: 'c1',
    }),
    'GET /v1/me/access': ok({ access: ACCESS }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = replies[`${method} ${path}`] ?? { status: 404, body: { code: 'NOT_FOUND' } };
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
        status: r.status,
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (ui: React.ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {ui}
    </SessionProvider>,
  );
const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);
const row = (text: string) => screen.getByText(text).closest('tr')!;

describe('navigation', () => {
  it('shows the POS management screen to device managers and sales reviewers only', () => {
    const ids = (permissions: string[], modules = ['pos']) =>
      visibleScreens({ ...ACCESS, permissions, modules }).map((s) => s.id);
    expect(ids(['pos.devices.manage'])).toContain('pos-admin');
    expect(ids(['pos.sales.view'])).toContain('pos-admin');
    expect(ids(['pos.sales.create'])).not.toContain('pos-admin');
    expect(ids(['pos.devices.manage'], [])).not.toContain('pos-admin');
    expect(ids([])).toContain('delegations');
    expect(groupOfPath('/pos-admin')).toBe('pos');
    expect(groupOfPath('/approvals/delegations')).toBe('approvals');
  });
});

describe('POS management', () => {
  const device = (id: string, code: string, isActive = true) => ({
    id,
    code,
    name: `كاشير ${code}`,
    warehouse: 'الرئيسي',
    isActive,
    createdAt: '2027-01-01T09:00:00.000Z',
    revokedAt: isActive ? null : '2027-01-09T09:00:00.000Z',
  });
  const sale = (id: string, seq: number, over: object = {}) => ({
    id,
    deviceId: 'd1',
    shiftId: 's1',
    seq,
    soldAt: '2027-01-10T09:00:00.000Z',
    total: '1046',
    status: 'failed',
    errorCode: 'TOTAL_MISMATCH',
    invoiceId: null,
    late: false,
    flags: [],
    ...over,
  });
  const FAILED = 'GET /v1/pos/sales?status=failed&limit=200';
  const REVIEW = 'GET /v1/pos/sales?status=review&limit=200';

  beforeEach(() => {
    replies['GET /v1/pos/devices'] = ok([device('d1', 'T1'), device('d2', 'T2', false)]);
    replies[FAILED] = ok([sale('a', 3, { flags: ['PRICE_DIFFERS', 'DISCOUNT_HIGH'], late: true })]);
    replies[REVIEW] = ok([
      sale('b', 7, { deviceId: 'd2', status: 'review', errorCode: 'DEVICE_REVOKED' }),
    ]);
    replies['GET /v1/pos/refused-sales?limit=200'] = ok([]);
    replies['GET /v1/pos/sales?kind=return&limit=200'] = ok([]);
  });

  it('lists the cash handed back, with the sale it came from', async () => {
    replies['GET /v1/pos/sales?kind=return&limit=200'] = ok([
      sale('r', 9, {
        kind: 'return',
        status: 'posted',
        errorCode: null,
        original: { deviceId: 'd2', seq: 7 },
      }),
    ]);
    mount(<PosAdminPage />);
    await screen.findByText('T1-9');
    expect(within(row('T1-9')).getByText('T2-7')).toBeTruthy();
    expect(within(row('T1-9')).getByText('مرحّل')).toBeTruthy();
  });

  it('shows drawer differences, and posts one that is waiting', async () => {
    const shift = (id: string, more: object) => ({
      id,
      deviceId: 'd1',
      openedAt: '2027-01-10T06:00:00.000Z',
      closedAt: '2027-01-10T15:00:00.000Z',
      expected: '500',
      counted: '500',
      difference: '0',
      nonCash: '0',
      differencePosted: false,
      differenceError: null,
      ...more,
    });
    const list = 'GET /v1/pos/shifts?limit=100';
    const short = { counted: '497', difference: '-3', nonCash: '120' };
    replies[list] = ok([
      shift('s1', { ...short, differenceError: 'CASH_DIFFERENCE_ACCOUNT_MISSING' }),
      shift('s2', {}),
    ]);
    replies['POST /v1/pos/shifts/s1/post-difference'] = ok({
      status: 'failed',
      errorCode: 'PERIOD_CLOSED',
    });
    mount(<PosAdminPage />);
    await screen.findByText('-3.00');
    expect(within(row('-3.00')).getByText('120.00')).toBeTruthy();
    expect(screen.getByText('لا يوجد فرق')).toBeTruthy();
    expect(screen.getAllByText(/اختر حساب فروق الصندوق/)).toHaveLength(1);

    const post = () => screen.getByRole('button', { name: /^ترحيل فرق/ });
    fireEvent.click(post());
    await waitFor(() => expect(sent('POST', '/v1/pos/shifts/s1/post-difference')).toHaveLength(1));
    // Answered 200, yet nothing was posted: the reason is shown and the button stays.
    await waitFor(() => expect(post().hasAttribute('disabled')).toBe(false));
    expect(screen.queryByText('مرحّل')).toBeNull();

    replies['POST /v1/pos/shifts/s1/post-difference'] = ok({ status: 'posted' });
    replies[list] = ok([shift('s1', { ...short, differencePosted: true })]);
    fireEvent.click(post());
    await screen.findByText('مرحّل');
  });

  it('adds a payment method and saves the difference account', async () => {
    const account = (id: string, type: string, controlKind: string | null = null) => ({
      id,
      code: id,
      nameAr: `حساب ${id}`,
      type,
      isPostable: true,
      isActive: true,
      controlKind,
    });
    replies['GET /v1/accounting/accounts'] = ok([
      account('1102', 'asset'),
      account('1103', 'asset', 'ar'),
      account('5108', 'expense'),
    ]);
    replies['GET /v1/pos/payment-methods'] = ok([]);
    replies['GET /v1/pos/settings'] = ok({ cashDifferenceAccountId: null });
    replies['POST /v1/pos/payment-methods'] = ok({ id: 'm1' }, 201);
    replies['PUT /v1/pos/settings'] = ok({ cashDifferenceAccountId: '5108' });
    mount(<PosAdminPage />);
    await screen.findByText('البيع نقدي فقط حاليًا');

    fireEvent.click(screen.getByRole('button', { name: 'طريقة دفع جديدة' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText(/الاسم/), { target: { value: ' مدى ' } });
    const select = dialog.getByLabelText(/الحساب/);
    expect(within(select).queryByText(/1103/)).toBeNull();
    fireEvent.change(select, { target: { value: '1102' } });
    replies['GET /v1/pos/payment-methods'] = ok([
      { id: 'm1', name: 'مدى', accountId: '1102', isActive: true },
    ]);
    fireEvent.click(dialog.getByRole('button', { name: 'حفظ' }));
    await screen.findByText('مدى');
    expect(sent('POST', '/v1/pos/payment-methods')[0]!.body).toEqual({
      name: 'مدى',
      accountId: '1102',
    });

    fireEvent.change(screen.getByLabelText(/حساب فروق الصندوق/), { target: { value: '5108' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الحساب' }));
    await waitFor(() =>
      expect(sent('PUT', '/v1/pos/settings')[0]?.body).toEqual({ cashDifferenceAccountId: '5108' }),
    );
  });

  it('revokes a device only after confirmation', async () => {
    replies['POST /v1/pos/devices/d1/revoke'] = ok({ id: 'd1' });
    mount(<PosAdminPage />);
    // The device that is already revoked has no button.
    expect(await screen.findAllByRole('button', { name: /^إيقاف الجهاز/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'إيقاف الجهاز T1' }));
    expect(sent('POST', '/v1/pos/devices/d1/revoke')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'تراجع' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'إيقاف الجهاز T1' }));
    replies['GET /v1/pos/devices'] = ok([device('d1', 'T1', false), device('d2', 'T2', false)]);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'إيقاف الجهاز' }),
    );
    await waitFor(() => expect(sent('POST', '/v1/pos/devices/d1/revoke')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^إيقاف الجهاز/ })).toBeNull());
  });

  it('lists sales to look at with their reason and flags', async () => {
    mount(<PosAdminPage />);
    await screen.findByText('T1-3');
    const failed = within(row('T1-3'));
    expect(failed.getByText('1,046.00')).toBeTruthy();
    expect(failed.getByText('لم تُرحّل')).toBeTruthy();
    expect(failed.getByText('إجمالي البيعة على الجهاز يخالف حساب الخادم.')).toBeTruthy();
    expect(failed.getByText('السعر يخالف سعر الصنف')).toBeTruthy();
    expect(failed.getByText('خصم أعلى من 10%')).toBeTruthy();
    expect(failed.getByText('وصلت متأخرة')).toBeTruthy();
    expect(within(row('T2-7')).getByText('قيد المراجعة')).toBeTruthy();
  });

  it('retries a failed sale, and says so when it fails again', async () => {
    replies['POST /v1/pos/sales/a/retry'] = ok({
      status: 'failed',
      seq: 3,
      id: 'a',
      errorCode: 'PERIOD_CLOSED',
    });
    mount(<PosAdminPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إعادة ترحيل T1-3' }));
    // The server answers 200 even when the sale still cannot post.
    expect(await screen.findByText('لم تُرحّل البيعة T1-3')).toBeTruthy();
    expect(screen.queryByText('رُحّلت البيعة T1-3.')).toBeNull();

    replies['POST /v1/pos/sales/a/retry'] = ok({ status: 'posted', seq: 3, id: 'a' });
    replies[FAILED] = ok([]);
    fireEvent.click(screen.getByRole('button', { name: 'إعادة ترحيل T1-3' }));
    expect(await screen.findByText('رُحّلت البيعة T1-3.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('T1-3')).toBeNull());
  });

  it('asks before posting a sale held because its device was revoked', async () => {
    replies['POST /v1/pos/sales/b/retry'] = ok({ status: 'posted', seq: 7, id: 'b' });
    mount(<PosAdminPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'اعتماد وترحيل T2-7' }));
    expect(sent('POST', '/v1/pos/sales/b/retry')).toHaveLength(0);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'اعتماد وترحيل' }),
    );
    expect(await screen.findByText('رُحّلت البيعة T2-7.')).toBeTruthy();
  });

  it('shows refused sales, even one whose contents cannot be read', async () => {
    const refused = (id: string, payload: string, errorCode: string) => ({
      id,
      deviceId: 'd1',
      errorCode,
      payload,
      signature: 'sig',
      createdAt: '2027-01-10T10:00:00.000Z',
    });
    replies['GET /v1/pos/refused-sales?limit=200'] = ok([
      refused(
        'x',
        JSON.stringify({ seq: 9, total: '23', soldAt: '2027-01-10T09:00:00.000Z' }),
        'CHAIN_BROKEN',
      ),
      refused('y', 'not json', 'BAD_PAYLOAD'),
      refused('z', JSON.stringify({ seq: {}, total: { a: 1 }, soldAt: [] }), 'BAD_SIGNATURE'),
    ]);
    mount(<PosAdminPage />);
    expect(await screen.findByText('T1-9')).toBeTruthy();
    expect(within(row('T1-9')).getByText('23.00')).toBeTruthy();
    expect(screen.getByText('محتوى البيعة غير مقروء.')).toBeTruthy();
    expect(screen.getByText('توقيع البيعة لا يطابق الجهاز.')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'التفاصيل' })[1]!);
    expect(within(screen.getByRole('dialog')).getByText('not json')).toBeTruthy();
  });

  it('gives a reviewer the lists without the actions, and a manager no sales', async () => {
    allow('pos.sales.view');
    mount(<PosAdminPage />);
    await screen.findByText('T1-3');
    expect(screen.queryByRole('button', { name: /إيقاف|ترحيل/ })).toBeNull();
    cleanup();

    calls = [];
    allow('pos.devices.manage');
    mount(<PosAdminPage />);
    await screen.findByRole('button', { name: 'إيقاف الجهاز T1' });
    expect(calls.some((c) => c.path.includes('sales'))).toBe(false);
  });
});

describe('delegation range', () => {
  const now = new Date(2027, 0, 10, 15);
  it('covers whole days, from the start of the first to the end of the last', () => {
    expect(delegationRange('2027-01-10', '2027-01-12', now)).toEqual({
      startsAt: new Date(2027, 0, 10).toISOString(),
      endsAt: new Date(new Date(2027, 0, 13).getTime() - 1).toISOString(),
    });
  });
  it('refuses a backward, past, too long or incomplete range', () => {
    expect(delegationRange('2027-01-12', '2027-01-11', now)).toBeNull();
    expect(delegationRange('2027-01-01', '2027-01-09', now)).toBeNull();
    expect(delegationRange('2027-01-10', '', now)).toBeNull();
    expect(delegationRange('2027-01-11', '2027-04-10', now)).not.toBeNull(); // 90 days
    expect(delegationRange('2027-01-11', '2027-04-11', now)).toBeNull();
  });
});

describe('delegations', () => {
  const LIST = 'GET /v1/approval-delegations';
  const day = 86_400_000;
  const at = (days: number) => new Date(Date.now() + days * day).toISOString();
  const ymd = (days: number) => {
    const d = new Date(Date.now() + days * day);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  beforeEach(() => {
    replies[LIST] = ok([]);
    replies['GET /v1/approval-delegations/candidates'] = ok([
      { userId: 'u2', email: 'sara@example.com' },
      { userId: 'u3', email: 'omar@example.com' },
    ]);
  });

  it('delegates to a colleague for whole days', async () => {
    replies['POST /v1/approval-delegations'] = ok({ id: 'g1' }, 201);
    mount(<DelegationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تفويض جديد' }));
    const dialog = within(screen.getByRole('dialog'));
    // The colleagues load on their own: picking one before that picks nobody.
    await dialog.findByRole('option', { name: 'sara@example.com' });
    const save = dialog.getByRole('button', { name: 'تفويض' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const set = (label: string, value: string) =>
      fireEvent.change(dialog.getByLabelText(label), { target: { value } });
    set('الزميل', 'u2');
    set('من يوم', ymd(5));
    set('إلى يوم', ymd(2));
    expect(save.disabled).toBe(true);
    set('إلى يوم', ymd(7));
    expect(save.disabled).toBe(false);
    replies[LIST] = ok([
      { id: 'g1', fromUser: 'u1', toUser: 'u2', startsAt: at(5), endsAt: at(7) },
    ]);
    fireEvent.click(save);
    expect(await screen.findByText('يبدأ لاحقًا')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(sent('POST', '/v1/approval-delegations')[0]!.body).toEqual({
      toUserId: 'u2',
      ...delegationRange(ymd(5), ymd(7)),
    });
  });

  it('keeps the dialog open and explains a colleague who left', async () => {
    replies['POST /v1/approval-delegations'] = ok({ code: 'NOT_A_MEMBER' }, 400);
    mount(<DelegationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تفويض جديد' }));
    const dialog = within(screen.getByRole('dialog'));
    // The colleagues load on their own: picking one before that picks nobody.
    await dialog.findByRole('option', { name: 'sara@example.com' });
    fireEvent.change(dialog.getByLabelText('الزميل'), { target: { value: 'u2' } });
    fireEvent.change(dialog.getByLabelText('إلى يوم'), { target: { value: ymd(3) } });
    fireEvent.click(dialog.getByRole('button', { name: 'تفويض' }));
    expect(await dialog.findByText('الزميل المختار لم يعد عضوًا نشطًا في الشركة.')).toBeTruthy();
  });

  it('cancels my own delegation after confirmation, never one given to me', async () => {
    replies[LIST] = ok([
      { id: 'g1', fromUser: 'u1', toUser: 'u2', startsAt: at(-1), endsAt: at(1) },
      { id: 'g2', fromUser: 'u3', toUser: 'u1', startsAt: at(-1), endsAt: at(1) },
    ]);
    replies['DELETE /v1/approval-delegations/g1'] = { status: 204 };
    mount(<DelegationsPage />);
    expect(await screen.findByText('omar@example.com')).toBeTruthy();
    const cancels = screen.getAllByRole('button', { name: /^إلغاء التفويض/ });
    expect(cancels).toHaveLength(1);
    fireEvent.click(cancels[0]!);
    expect(sent('DELETE', '/v1/approval-delegations/g1')).toHaveLength(0);
    replies[LIST] = ok([]);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'إلغاء التفويض' }),
    );
    await waitFor(() => expect(sent('DELETE', '/v1/approval-delegations/g1')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('sara@example.com')).toBeNull());
  });
});
