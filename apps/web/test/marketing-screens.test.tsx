import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), params: { id: 'c1', token: 't1' } }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/marketing',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => nav.params,
}));

import CampaignPage from '../app/(app)/marketing/[id]/page';
import CampaignsPage from '../app/(app)/marketing/page';
import UnsubscribePage from '../app/(public)/u/[token]/page';
import { articlesForScreen } from '../lib/help/articles';
import { visibleScreens, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });
const M = '/v1/marketing';

const ACCESS: Access = {
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [
    'marketing.campaigns.view',
    'marketing.campaigns.manage',
    'marketing.campaigns.send',
  ],
  modules: ['marketing', 'sales'],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};

const CAMPAIGN = {
  id: 'c1',
  name: 'عرض الصيف',
  channel: 'whatsapp',
  status: 'sending',
  subject: null,
  body: 'أهلاً {{الاسم}}',
  replyTo: null,
  audience: { source: 'customers' },
  scheduledAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  counts: { pending: 1, sent: 0, failed: 0, skipped: 0 },
};

beforeEach(() => {
  calls = [];
  nav.push.mockClear();
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', mfaEnabled: true, emailVerifiedAt: 'x' },
      companies: [],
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
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (page: React.ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {page}
    </SessionProvider>,
  );
const called = (method: string, path: string) =>
  calls.find((c) => c.method === method && c.path === path);

describe('campaigns', () => {
  it('scrolls a wide list inside its panel, not the whole phone screen', async () => {
    replies[`GET ${M}/campaigns`] = ok({ email: { limit: 20, left: 20 }, campaigns: [CAMPAIGN] });
    mount(<CampaignsPage />);
    const table = await screen.findByRole('table');
    expect(table.parentElement!.className).toBe('t-tablewrap');
  });

  it('creates one and counts who it reaches', async () => {
    replies[`GET ${M}/campaigns`] = ok({ email: { limit: 20, left: 20 }, campaigns: [] });
    replies[`POST ${M}/audience`] = ok({ count: 3, noAddress: 1, optedOut: 0, duplicates: 0 });
    replies[`POST ${M}/campaigns`] = ok({ id: 'new' }, 201);
    mount(<CampaignsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'حملة جديدة' }));
    expect(await screen.findByText(/ستصل إلى 3 مستلم/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('اسم الحملة (لك أنت)'), { target: { value: 'ح' } });
    fireEvent.change(screen.getByLabelText('عنوان الرسالة'), { target: { value: 'ع' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/marketing/new'));
    expect(called('POST', `${M}/campaigns`)!.body).toMatchObject({
      name: 'ح',
      channel: 'email',
      subject: 'ع',
      audience: { source: 'customers' },
      replyTo: null,
    });
  });

  it('sends WhatsApp one message at a time, opening WhatsApp first', async () => {
    replies[`GET ${M}/campaigns/c1`] = ok(CAMPAIGN);
    replies[`GET ${M}/campaigns/c1/recipients?page=1`] = ok({
      total: 1,
      pageSize: 100,
      recipients: [
        { id: 'r1', name: 'سارة', address: '966500000001', status: 'pending', error: null },
      ],
    });
    replies[`POST ${M}/campaigns/c1/recipients/r1/whatsapp`] = ok({
      optedOut: false,
      url: 'https://wa.me/966500000001?text=x',
    });
    replies[`POST ${M}/campaigns/c1/recipients/r1/sent`] = ok({ finished: true });
    const tab = { opener: {}, location: { href: '' }, close: vi.fn() };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    mount(<CampaignPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'فتح واتساب' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تم الإرسال' }));
    expect(tab.location.href).toBe('https://wa.me/966500000001?text=x');
    expect(tab.opener).toBeNull();
    await waitFor(() =>
      expect(called('POST', `${M}/campaigns/c1/recipients/r1/sent`)).toBeTruthy(),
    );
  });
});

describe('unsubscribing', () => {
  const path = '/v1/public/unsubscribe/t1';

  it('asks first, then stops the messages', async () => {
    const view = { company: 'متجر', address: 'sa***@x.com', channel: 'email', done: false };
    replies[`GET ${path}`] = ok(view);
    replies[`POST ${path}`] = ok({ ...view, done: true });
    render(<UnsubscribePage />);
    const button = await screen.findByRole('button', { name: 'أوقف الرسائل' });
    expect(called('POST', path)).toBeUndefined();
    fireEvent.click(button);
    expect(await screen.findByText(/بعد الآن/)).toBeTruthy();
  });

  it('says so when the link is wrong', async () => {
    render(<UnsubscribePage />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});

describe('navigation', () => {
  it('shows the screens only with the app and the permission, each with help', () => {
    const ids = (a: Access) => visibleScreens(a).map((s) => s.href);
    expect(ids(ACCESS)).toEqual(expect.arrayContaining(['/marketing', '/marketing/optouts']));
    expect(ids({ ...ACCESS, modules: ['sales'] })).not.toContain('/marketing');
    expect(ids({ ...ACCESS, permissions: [] })).not.toContain('/marketing');
    for (const href of ['/marketing', '/marketing/optouts']) {
      expect(articlesForScreen(ACCESS, href).length).toBeGreaterThan(0);
    }
  });
});
