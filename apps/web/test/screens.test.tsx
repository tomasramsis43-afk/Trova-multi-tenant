import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  const push = vi.fn();
  // One router object for every render, as Next gives.
  return { replace, push, router: { replace, push }, path: '/', params: new URLSearchParams() };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => nav.path,
  useSearchParams: () => nav.params,
}));

import NewJournalPage from '../app/(app)/accounting/journal/new/page';
import PoliciesPage from '../app/(app)/settings/approval-policies/page';
import RolesPage from '../app/(app)/settings/roles/page';
import ApprovalsPage from '../app/(app)/approvals/page';
import LoginPage from '../app/(public)/login/page';
import { CommandBar } from '../components/shell/command-bar';
import { SectionsNav } from '../components/shell/sections-nav';
import { MFA_EVENT } from '../lib/api';
import { earlySessionScript } from '../lib/early-session';
import { loadSession, SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown; csrf: string | null }[];

beforeEach(() => {
  nav.replace.mockReset();
  nav.push.mockReset();
  nav.path = '/';
  nav.params = new URLSearchParams();
  calls = [];
  replies = {};
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      const headers = init.headers as Record<string, string>;
      calls.push({
        method,
        path,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        csrf: headers['x-csrf-token'] ?? null,
      });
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

const ME = {
  user: {
    id: 'u1',
    email: 'owner@example.com',
    phone: null,
    emailVerifiedAt: 'x',
    mfaEnabled: true,
  },
  companies: [{ id: 'c1', legalName: 'Co', tradeName: null, countryCode: 'SA' }],
  activeCompanyId: 'c1',
};
const ACCESS = {
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: [],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};

describe('sign-in page', () => {
  function fill() {
    fireEvent.change(screen.getByLabelText('البريد الإلكتروني'), {
      target: { value: 'a@example.com' },
    });
    fireEvent.change(screen.getByLabelText('كلمة المرور'), { target: { value: 'secret-pass' } });
    fireEvent.click(screen.getByRole('button', { name: 'دخول' }));
  }

  it('signs in and returns to the page asked for, with the CSRF header', async () => {
    nav.params = new URLSearchParams('next=/notifications');
    replies['POST /v1/auth/login'] = { status: 200, body: { status: 'signed_in' } };
    render(<LoginPage />);
    fill();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/notifications'));
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({
      method: 'POST',
      path: '/v1/auth/login',
      body: { email: 'a@example.com', password: 'secret-pass' },
      csrf: 'abc123',
    });
  });

  it('asks for the second step when MFA is on', async () => {
    replies['POST /v1/auth/login'] = { status: 200, body: { status: 'mfa_required' } };
    render(<LoginPage />);
    fill();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/login/mfa?next=%2F'));
  });

  it('never follows a link to another site after sign-in', async () => {
    nav.params = new URLSearchParams('next=//evil.example');
    replies['POST /v1/auth/login'] = { status: 200, body: { status: 'signed_in' } };
    render(<LoginPage />);
    fill();
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/'));
  });

  it('explains a wrong password, and offers a new link to an unverified email', async () => {
    replies['POST /v1/auth/login'] = { status: 401, body: { code: 'INVALID_CREDENTIALS' } };
    render(<LoginPage />);
    fill();
    expect(await screen.findByText('البريد الإلكتروني أو كلمة المرور غير صحيحة.')).toBeTruthy();

    replies['POST /v1/auth/login'] = { status: 403, body: { code: 'EMAIL_NOT_VERIFIED' } };
    replies['POST /v1/auth/resend-verification'] = { status: 202, body: { status: 'check_email' } };
    fireEvent.click(screen.getByRole('button', { name: 'دخول' }));
    fireEvent.click(await screen.findByRole('button', { name: 'أرسل رسالة التأكيد مرة أخرى' }));
    expect(await screen.findByText('أرسلنا رسالة تأكيد جديدة إلى بريدك.')).toBeTruthy();
  });
});

describe('opening the app', () => {
  it('sends a signed-out visit to sign in, keeping the page', async () => {
    replies['GET /v1/me'] = { status: 401, body: { code: 'NOT_SIGNED_IN' } };
    expect(await loadSession('/notifications')).toEqual({
      kind: 'redirect',
      to: '/login?next=%2Fnotifications',
    });
  });

  it('sends a half-signed-in visit to the second step', async () => {
    replies['GET /v1/me'] = { status: 401, body: { code: 'MFA_REQUIRED' } };
    expect(await loadSession('/')).toEqual({ kind: 'redirect', to: '/login/mfa?next=%2F' });
  });

  it('asks for a company first, then MFA for an owner without it', async () => {
    replies['GET /v1/me'] = { status: 200, body: { ...ME, activeCompanyId: null } };
    expect(await loadSession('/')).toEqual({ kind: 'redirect', to: '/onboarding' });

    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = {
      status: 200,
      body: { access: { ...ACCESS, mfaSetupRequired: true } },
    };
    expect(await loadSession('/')).toEqual({
      kind: 'redirect',
      to: '/account/security?required=1',
    });
    expect((await loadSession('/account/security')).kind).toBe('ok');
  });

  it('reports a server that does not answer as an error, not a sign-out', async () => {
    replies['GET /v1/me'] = { status: 502 };
    expect((await loadSession('/')).kind).toBe('error');
  });
});

describe('asking before the app has loaded', () => {
  const asked = () => calls.map((c) => c.path);
  const signedIn = () => {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = { status: 200, body: { access: ACCESS } };
  };
  const answer = (path: string) => {
    const r = replies[`GET ${path}`]!;
    return Promise.resolve(new Response(JSON.stringify(r.body), { status: r.status }));
  };
  const leave = (age = 0, me = answer('/v1/me'), access = answer('/v1/me/access')) => {
    Object.assign(window, {
      __trovaEarly: { at: Date.now() - age, '/v1/me': me, '/v1/me/access': access },
    });
  };

  it('asks for the user and the rights together, and judges the user first', async () => {
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        paths.push(path);
        if (path === '/v1/me/access') throw new TypeError('offline');
        await held;
        return new Response('{"code":"MFA_REQUIRED"}', { status: 401 });
      }),
    );
    const gate = loadSession('/');
    expect(paths).toEqual(['/v1/me', '/v1/me/access']);
    release();
    expect(await gate).toEqual({ kind: 'redirect', to: '/login/mfa?next=%2F' });
  });

  it('is what the inline script asks, and each answer is used once', async () => {
    signedIn();
    const early = vi.fn((path: string, _init?: RequestInit) => answer(path));
    new Function('fetch', earlySessionScript)(early);
    expect(early.mock.calls).toEqual(
      ['/v1/me', '/v1/me/access'].map((p) => [
        p,
        { credentials: 'same-origin', cache: 'no-store' },
      ]),
    );
    expect((await loadSession('/')).kind).toBe('ok');
    expect(asked()).toEqual([]);
    expect((await loadSession('/')).kind).toBe('ok');
    expect(asked()).toEqual(['/v1/me', '/v1/me/access']);
  });

  it('reads an early refusal like any other, and leaves nothing for after sign-in', async () => {
    signedIn();
    leave(0, Promise.resolve(new Response('', { status: 401 })));
    expect(await loadSession('/')).toEqual({ kind: 'redirect', to: '/login' });
    expect('__trovaEarly' in window).toBe(false);
    expect((await loadSession('/')).kind).toBe('ok');
    expect(asked()).toEqual(['/v1/me', '/v1/me/access']);
  });

  it('asks again when the early request never arrived, or is old', async () => {
    signedIn();
    const lost = Promise.reject(new TypeError('offline'));
    lost.catch(() => undefined);
    leave(0, lost);
    expect((await loadSession('/')).kind).toBe('ok');
    expect(asked()).toEqual(['/v1/me']);
    calls.length = 0;
    leave(61_000);
    expect((await loadSession('/')).kind).toBe('ok');
    expect(asked()).toEqual(['/v1/me', '/v1/me/access']);
  });

  it('uses it for the first load of the page only', async () => {
    signedIn();
    leave();
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <p>page</p>
      </SessionProvider>,
    );
    expect(await screen.findByText('page')).toBeTruthy();
    expect(asked()).toEqual([]);
    act(() => {
      window.dispatchEvent(new Event(MFA_EVENT));
    });
    await waitFor(() => expect(asked()).toEqual(['/v1/me', '/v1/me/access']));
  });
});

describe('owner without MFA', () => {
  it('opens the security page after the redirect, inside the same layout', async () => {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = {
      status: 200,
      body: { access: { ...ACCESS, mfaSetupRequired: true } },
    };
    const ui = () => (
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <p>page</p>
      </SessionProvider>
    );
    const view = render(ui());
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/account/security?required=1'));
    expect(screen.queryByText('page')).toBeNull();
    nav.path = '/account/security';
    view.rerender(ui());
    expect(await screen.findByText('page')).toBeTruthy();

    // Still the only screen open to them.
    nav.replace.mockReset();
    nav.path = '/accounting/journal';
    view.rerender(ui());
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/account/security?required=1'));
  });
});

describe('top bar and search', () => {
  async function renderShell() {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = { status: 200, body: { access: ACCESS } };
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <SectionsNav />
        <CommandBar />
      </SessionProvider>,
    );
    await screen.findByRole('navigation', { name: 'التنقل الرئيسي' });
  }

  it('shows only groups with screens the user can open', async () => {
    await renderShell();
    expect(screen.getByRole('link', { name: 'اليوم' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'المحاسبة' })).toBeNull();
  });

  it('opens search with Ctrl K, filters, and opens the picked screen with Enter', async () => {
    await renderShell();
    const box = await screen.findByRole('combobox');
    // The bar listens for the keys just after it is drawn: on a busy machine, press again.
    await waitFor(() => {
      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      expect(document.activeElement).toBe(box);
    });
    fireEvent.change(box, { target: { value: 'الامان' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['الأمان والأجهزة']);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(nav.push).toHaveBeenCalledWith('/account/security');
  });
});

describe('approvals inbox', () => {
  const REQUEST = {
    id: 'r1',
    docType: 'accounting.journal',
    docId: 'j1',
    status: 'pending',
    currentLevel: 1,
    levels: [{ level: 1, approverType: 'user', approverId: 'u1', minApprovals: 1 }],
    facts: { amount: '2500', currency: 'SAR' },
    requestedBy: 'u2',
  };

  function mount(ui: React.ReactNode) {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = { status: 200, body: { access: ACCESS } };
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        {ui}
      </SessionProvider>,
    );
  }

  it('lists what waits for the user and approves with the CSRF header', async () => {
    replies['GET /v1/approvals/inbox'] = { status: 200, body: [REQUEST] };
    replies['POST /v1/approvals/requests/r1/approve'] = { status: 200, body: {} };
    mount(<ApprovalsPage />);
    expect(await screen.findByText('قيد يومية')).toBeTruthy();
    expect(screen.getByText(/2,500\.00 SAR/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'اعتماد' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'اعتماد' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/approve'))).toMatchObject({
        method: 'POST',
        csrf: 'abc123',
      }),
    );
  });

  it('will not reject without a reason', async () => {
    replies['GET /v1/approvals/inbox'] = { status: 200, body: [REQUEST] };
    mount(<ApprovalsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'رفض' }));
    const dialog = screen.getByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'رفض' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('سبب الرفض'), { target: { value: 'مكرر' } });
    expect(submit.disabled).toBe(false);
  });
});

describe('journal editor', () => {
  it('saves only when debits equal credits', async () => {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = { status: 200, body: { access: ACCESS } };
    const acct = (id: string, code: string) => ({
      id,
      code,
      nameAr: `حساب ${code}`,
      nameEn: code,
      type: 'asset',
      parentId: null,
      isPostable: true,
      controlKind: null,
      currency: null,
      isActive: true,
      version: 1,
    });
    replies['GET /v1/accounting/accounts'] = {
      status: 200,
      body: [acct('a1', '1101'), acct('a2', '1102')],
    };
    replies['POST /v1/accounting/journal'] = { status: 201, body: { id: 'j9' } };
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <NewJournalPage />
      </SessionProvider>,
    );
    const save = (await screen.findByRole('button', { name: 'حفظ كمسودة' })) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('الحساب، السطر 1'), { target: { value: 'a1' } });
    fireEvent.change(screen.getByLabelText('الحساب، السطر 2'), { target: { value: 'a2' } });
    fireEvent.change(screen.getByLabelText('مدين، السطر 1'), { target: { value: '100.50' } });
    fireEvent.change(screen.getByLabelText('دائن، السطر 2'), { target: { value: '100' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('دائن، السطر 2'), { target: { value: '100.5' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/accounting/journal/j9'));
    const post = calls.find((c) => c.method === 'POST' && c.path === '/v1/accounting/journal');
    expect(post?.body).toMatchObject({
      lines: [
        { accountId: 'a1', debit: '100.50' },
        { accountId: 'a2', credit: '100.5' },
      ],
    });
  });
});

describe('approval policies', () => {
  it('sends the amount condition and levels without level numbers', async () => {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = {
      status: 200,
      body: { access: { ...ACCESS, modules: ['accounting'] } },
    };
    replies['GET /v1/approval-policies'] = { status: 200, body: [] };
    replies['GET /v1/approval-doc-types'] = {
      status: 200,
      body: [{ key: 'accounting.journal', module: 'accounting', nameAr: 'قيد يومية', nameEn: 'J' }],
    };
    replies['GET /v1/roles'] = {
      status: 200,
      body: [
        {
          id: 'r1',
          key: 'acc',
          nameAr: 'محاسب',
          nameEn: 'Acc',
          isSystem: false,
          permissions: [],
          memberCount: 0,
        },
      ],
    };
    replies['GET /v1/members'] = { status: 200, body: [] };
    replies['POST /v1/approval-policies'] = { status: 201, body: {} };
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <PoliciesPage />
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'سياسة جديدة' }));
    const dialog = screen.getByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('اسم السياسة'), { target: { value: 'كبيرة' } });
    fireEvent.change(within(dialog).getByLabelText('المبلغ'), { target: { value: '5000' } });
    fireEvent.change(within(dialog).getByLabelText('المعتمد، المرحلة 1'), {
      target: { value: 'r1' },
    });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      docType: 'accounting.journal',
      name: 'كبيرة',
      priority: 100,
      isActive: true,
      conditions: [{ field: 'amount', op: 'gte', value: '5000' }],
      levels: [{ approverType: 'role', approverId: 'r1', minApprovals: 1 }],
    });
  });
});

describe('roles of a company', () => {
  it('offers its own apps and keeps what a role holds of the others', async () => {
    replies['GET /v1/me'] = { status: 200, body: ME };
    replies['GET /v1/me/access'] = {
      status: 200,
      body: { access: { ...ACCESS, modules: ['sales'] } },
    };
    replies['GET /v1/permissions'] = {
      status: 200,
      body: [
        { key: 'members.view', module: 'core', nameAr: 'عرض المستخدمين', nameEn: 'members.view' },
        {
          key: 'sales.invoices.view',
          module: 'sales',
          nameAr: 'عرض الفواتير',
          nameEn: 'sales.invoices.view',
        },
        {
          key: 'clinic.patients.view',
          module: 'clinic',
          nameAr: 'عرض المرضى',
          nameEn: 'clinic.patients.view',
        },
      ],
    };
    replies['GET /v1/roles'] = {
      status: 200,
      body: [
        {
          id: 'r1',
          key: 'desk',
          nameAr: 'استقبال',
          nameEn: 'Desk',
          isSystem: false,
          permissions: ['clinic.patients.view'],
          memberCount: 0,
        },
      ],
    };
    replies['PATCH /v1/roles/r1'] = { status: 200, body: {} };
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <RolesPage />
      </SessionProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل' }));
    expect(screen.queryByText('عرض المرضى')).toBeNull();
    fireEvent.click(screen.getByLabelText('عرض الفواتير'));
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({
      permissions: ['clinic.patients.view', 'sales.invoices.view'],
    });
  });
});
