import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => {
  const replace = vi.fn();
  return { replace, router: { replace }, params: new URLSearchParams() };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => '/',
  useSearchParams: () => nav.params,
}));

import LoginPage from '../app/(public)/login/page';
import PasswordPage from '../app/(public)/login/password/page';
import RegisterPage from '../app/(public)/register/page';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];

const BUTTON = 'المتابعة بحساب Google';
const on = () => {
  replies['GET /v1/auth/providers'] = { status: 200, body: { google: true } };
};
const asked = () => waitFor(() => expect(calls.length).toBeGreaterThan(0));

beforeEach(() => {
  nav.params = new URLSearchParams();
  nav.replace.mockReset();
  calls = [];
  replies = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = replies[`${method} ${path}`] ?? { status: 404, body: { code: 'NOT_FOUND' } };
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Google button', () => {
  it.each([
    ['an older server', undefined],
    ['keys not set', { status: 200, body: { google: false } }],
    ['a failing server', { status: 500, body: {} }],
  ])('is absent with %s', async (_name, reply) => {
    if (reply) replies['GET /v1/auth/providers'] = reply;
    render(<LoginPage />);
    await asked();
    expect(screen.queryByText(BUTTON)).toBeNull();
    expect(screen.queryByText('أو')).toBeNull();
  });

  it('carries next and the language, on the email tab only', async () => {
    on();
    nav.params = new URLSearchParams('next=/notifications');
    render(<LoginPage />);
    const link = await screen.findByRole('link', { name: BUTTON });
    expect(link.getAttribute('href')).toBe('/v1/auth/google/start?next=%2Fnotifications&locale=ar');
    // jsdom does not navigate; the link only shows that it is busy.
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(link.getAttribute('aria-busy')).toBe('true');
    fireEvent(window, new Event('pageshow'));
    expect(link.getAttribute('aria-busy')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'موظف باسم مستخدم' }));
    expect(screen.queryByText(BUTTON)).toBeNull();
  });

  it('is on sign-up too, and passes a safe next on', async () => {
    on();
    nav.params = new URLSearchParams({ next: '/accept-invitation?token=abc' });
    render(<RegisterPage />);
    const link = await screen.findByRole('link', { name: BUTTON });
    expect(link.getAttribute('href')).toBe(
      `/v1/auth/google/start?next=${encodeURIComponent('/accept-invitation?token=abc')}&locale=ar`,
    );
    cleanup();
    nav.params = new URLSearchParams('next=//evil.example');
    render(<RegisterPage />);
    expect((await screen.findByRole('link', { name: BUTTON })).getAttribute('href')).toBe(
      '/v1/auth/google/start?next=%2F&locale=ar',
    );
  });
});

describe('coming back with an error', () => {
  it.each([
    ['google_off', /غير مفعّل الآن/],
    ['google_cancelled', /ألغيت الدخول/],
    ['google_failed', /لم يكتمل الدخول/],
    ['google_use_password', /لهذا البريد حساب بالفعل/],
    ['google_refused', /لا يمكن الدخول بحساب Google/],
  ])('explains %s', (code, text) => {
    nav.params = new URLSearchParams({ error: code });
    render(<LoginPage />);
    expect(screen.getByRole('alert').textContent).toMatch(text);
  });

  it.each(['nope', '__proto__', 'constructor'])('shows nothing for %s', (code) => {
    nav.params = new URLSearchParams({ error: code });
    render(<LoginPage />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('an account with no password', () => {
  const me = (user: object) => {
    replies['GET /v1/me'] = { status: 200, body: { user } };
  };

  it('sets one without a current password', async () => {
    me({ hasPassword: false });
    replies['POST /v1/me/password'] = { status: 200, body: { status: 'password_changed' } };
    render(<PasswordPage />);
    expect(await screen.findByRole('heading', { name: 'تعيين كلمة مرور' })).toBeTruthy();
    expect(screen.queryByLabelText('كلمة المرور الحالية')).toBeNull();
    for (const label of ['كلمة المرور الجديدة', 'أعد كتابة كلمة المرور الجديدة']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'my own pass phrase' } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/'));
    expect(calls.at(-1)!.body).toEqual({ newPassword: 'my own pass phrase' });
  });

  it('is assumed to have one when the server does not say', async () => {
    me({});
    render(<PasswordPage />);
    expect(await screen.findByLabelText('كلمة المرور الحالية')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'تغيير كلمة المرور' })).toBeTruthy();
  });
});
