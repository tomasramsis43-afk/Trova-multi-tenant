import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.fn();
let search = '';
let params: Record<string, string> = {};
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push }),
  usePathname: () => '/help',
  useSearchParams: () => new URLSearchParams(search),
  useParams: () => params,
}));

import HelpPage from '../app/(app)/help/page';
import TicketsPage from '../app/(app)/help/tickets/page';
import SupportDeskPage from '../app/platform/support/page';
import { startTour, Tour } from '../components/shell/tour';
import { articlesForScreen, TOPICS, topicsFor } from '../lib/help/articles';
import { SCREENS, type Access } from '../lib/nav';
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
  permissions: [],
  modules: ['sales'],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};

beforeEach(() => {
  calls = [];
  search = '';
  params = {};
  push.mockReset();
  window.localStorage.clear();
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

describe('help articles', () => {
  const all = TOPICS.flatMap((t) => t.articles);

  it('have unique ids and point only at screens that exist', () => {
    expect(new Set(all.map((a) => a.id)).size).toBe(all.length);
    const hrefs = new Set(SCREENS.map((s) => s.href));
    for (const a of all) for (const s of a.screens) expect(hrefs, `${a.id}: ${s}`).toContain(s);
  });

  it('hide switched-off modules and fold Arabic spelling in search', () => {
    const ids = (q = '') => topicsFor(ACCESS, q).flatMap((t) => t.articles.map((a) => a.id));
    expect(ids()).toContain('sales-invoice');
    expect(ids()).not.toContain('pos');
    expect(ids('فاتوره تحصيل')).toEqual(['sales-invoice']);
    expect(articlesForScreen(ACCESS, '/sales/invoices/123').map((a) => a.id)).toEqual([
      'sales-invoice',
    ]);
    expect(articlesForScreen(ACCESS, '/pos')).toEqual([]);
  });

  it('show the article for the screen the person came from', async () => {
    search = 'from=%2Fsales%2Fsettings';
    mount(<HelpPage />);
    const here = await screen.findByRole('region', { name: 'عن الشاشة الحالية' });
    expect(here.textContent).toContain('رموز الضريبة وحسابات المبيعات');
  });
});

describe('tickets', () => {
  it('opens a new ticket and goes to it', async () => {
    replies['GET /v1/support/tickets'] = ok([]);
    replies['POST /v1/support/tickets'] = ok({ id: 't1' }, 201);
    mount(<TicketsPage />);
    await screen.findByText('لا توجد تذاكر');
    fireEvent.click(screen.getByRole('button', { name: 'تذكرة جديدة' }));
    fireEvent.change(screen.getByLabelText('الموضوع'), { target: { value: 'سؤال عن الضريبة' } });
    fireEvent.change(screen.getByLabelText('التفاصيل'), { target: { value: 'كيف أضيف رمزًا؟' } });
    fireEvent.click(screen.getByRole('button', { name: 'إرسال' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/help/tickets/t1'));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      category: 'question',
      subject: 'سؤال عن الضريبة',
      body: 'كيف أضيف رمزًا؟',
    });
  });
});

describe('support desk', () => {
  const row = {
    id: 't1',
    category: 'problem',
    subject: 'لا تترحل',
    status: 'open',
    createdAt: '2026-12-22T00:00:00Z',
    lastMessageAt: '2026-12-22T00:00:00Z',
    companyName: 'شركة أ',
    authorEmail: 'x@y.co',
  };

  it('lists the queue and sends a reply', async () => {
    replies['GET /v1/platform/support/tickets?status=open'] = ok([row]);
    replies['GET /v1/platform/support/tickets/t1'] = ok({ ...row, messages: [] });
    replies['POST /v1/platform/support/tickets/t1/messages'] = ok({ id: 'm1' }, 201);
    render(<SupportDeskPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'لا تترحل' }));
    fireEvent.change(await screen.findByLabelText('ردك'), { target: { value: 'جرّب الآن' } });
    fireEvent.click(screen.getByRole('button', { name: 'إرسال' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ body: 'جرّب الآن' }),
    );
  });

  it('shows nothing to people who are not staff', async () => {
    render(<SupportDeskPage />);
    expect(await screen.findByText('الصفحة غير متاحة')).toBeTruthy();
  });
});

describe('tour', () => {
  it('runs once by itself and again when asked', () => {
    const first = render(<Tour userId="u1" auto />);
    expect(screen.getByRole('dialog').textContent).toContain('1 من 5');
    fireEvent.click(screen.getByRole('button', { name: 'تخطي' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    first.unmount();

    render(<Tour userId="u1" auto />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(document.body);
    startTour();
    return waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  });
});
