import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// One router object, as Next gives: a new one each render would reload the session forever.
const nav = vi.hoisted(() => {
  const replace = vi.fn();
  const push = vi.fn();
  return { replace, push, router: { replace, push }, path: '/' };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(),
}));

import SectionsPage from '../app/(app)/sections/page';
import { AppShell } from '../components/shell/app-shell';
import { CommandBar } from '../components/shell/command-bar';
import { SectionsNav } from '../components/shell/sections-nav';
import { TopBar } from '../components/shell/top-bar';
import { MODULES } from '../../api/src/billing/modules';
import { GROUPS, SCREENS, searchScreens } from '../lib/nav';
import { SessionProvider } from '../lib/session';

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
const EVERYTHING = {
  permissions: SCREENS.flatMap((s) => s.anyOf ?? []),
  modules: MODULES.map((m) => m.key),
};

let rights: { permissions: string[]; modules: string[] };

beforeEach(() => {
  nav.push.mockReset();
  nav.path = '/';
  rights = EVERYTHING;
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const body =
        path === '/v1/me'
          ? ME
          : {
              access: {
                companyId: 'c1',
                company: {
                  legalName: 'Co',
                  tradeName: null,
                  countryCode: 'SA',
                  baseCurrency: 'SAR',
                },
                isOwner: false,
                mfaSetupRequired: false,
                subscription: { status: 'active', writable: true, trialEndsAt: null },
                ...rights,
              },
            };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount(ui: React.ReactNode) {
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <p data-testid="ready" />
      {ui}
    </SessionProvider>,
  );
  await screen.findByTestId('ready');
  // The shell's mount effects run after the paint: let them, before using it.
  await act(async () => {});
}

const pills = () =>
  within(screen.getByRole('navigation', { name: 'التنقل الرئيسي' }))
    .getAllByRole('button')
    .map((b) => b.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('pinned sections', () => {
  it('starts with the first four sections, without settings or approvals', async () => {
    await mount(<SectionsNav />);
    expect(pills()).toEqual(['نقطة البيع', 'المطاعم', 'المبيعات', 'الموقع والمتجر']);
  });

  it('pins and unpins from the sections page, the bar following at once, with no limit', async () => {
    await mount(
      <>
        <SectionsNav />
        <SectionsPage />
      </>,
    );
    press('ألغ التثبيت المطاعم');
    expect(pills()).toEqual(['نقطة البيع', 'المبيعات', 'الموقع والمتجر']);
    press('ثبّت المحاسبة');
    press('ثبّت الإعدادات');
    expect(pills()).toEqual(['نقطة البيع', 'المبيعات', 'الموقع والمتجر', 'المحاسبة', 'الإعدادات']);
    expect(document.querySelector('.t-navwrap.is-many')).toBeNull();
    press('ثبّت المخزون');
    expect(pills()).toContain('المخزون');
    expect(document.querySelector('.t-navwrap.is-many')).not.toBeNull();
    expect(
      screen.getByRole('button', { name: 'ألغ التثبيت المحاسبة' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(JSON.parse(window.localStorage.getItem('trova-pins:u1')!)).toHaveLength(6);
  });

  it('skips a pin the user can no longer see, without forgetting it', async () => {
    window.localStorage.setItem('trova-pins:u1', JSON.stringify(['accounting', 'sales']));
    rights = { permissions: ['sales.invoices.view'], modules: ['sales'] };
    await mount(
      <>
        <SectionsNav />
        <SectionsPage />
      </>,
    );
    expect(pills()).toEqual(['المبيعات']);
    press('ألغ التثبيت المبيعات');
    expect(JSON.parse(window.localStorage.getItem('trova-pins:u1')!)).toEqual(['accounting']);
  });
});

describe('section panel', () => {
  it('opens with Alt and a digit for a section that is not pinned, and closes on Escape', async () => {
    window.localStorage.setItem('trova-pins:u1', '[]');
    await mount(<SectionsNav />);
    expect(screen.queryByRole('button', { name: 'نقطة البيع' })).toBeNull();
    act(() => {
      fireEvent.keyDown(document, { key: '2', altKey: true });
    });
    expect(screen.getByRole('heading', { name: 'نقطة البيع' })).toBeTruthy();
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByRole('heading', { name: 'نقطة البيع' })).toBeNull();
  });

  it('shows what waits on a pinned section, and on all sections for the rest', async () => {
    window.localStorage.setItem('trova-pins:u1', JSON.stringify(['sales']));
    await mount(<SectionsNav badges={{ sales: 2, approvals: 3 }} />);
    const sales = screen.getByRole('button', { name: /المبيعات/ });
    expect(sales.textContent).toContain('2 بانتظارك');
    expect(screen.getByRole('link', { name: /كل الأقسام/ }).textContent).toContain('3 بانتظارك');
    fireEvent.click(sales);
    expect(sales.getAttribute('aria-expanded')).toBe('true');
    act(() => {
      fireEvent.mouseDown(document.body);
    });
    expect(sales.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('sections page', () => {
  it('shows only what the user may open, and drops empty columns', async () => {
    rights = { permissions: ['sales.invoices.view'], modules: ['sales'] };
    await mount(<SectionsPage />);
    expect(screen.getByRole('link', { name: 'فواتير المبيعات' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'سندات القبض' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'الناس والعمل' })).toBeNull();
    // Approvals is open to everyone, so money stays with that alone.
    expect(screen.queryByRole('heading', { name: 'المحاسبة' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'الموافقات' })).toBeTruthy();
  });

  it('has a place for every section, without the create shortcuts', async () => {
    await mount(<SectionsPage />);
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect([...titles].sort()).toEqual(
      GROUPS.filter((g) => g.id !== 'home')
        .map((g) => g.title)
        .sort(),
    );
    expect(screen.queryByRole('link', { name: 'قيد جديد' })).toBeNull();
  });

  it('is found by search, and today by its old name', () => {
    const found = (q: string) => searchScreens(q, [...SCREENS]).map((s) => s.href);
    expect(found('كل الأقسام')).toContain('/sections');
    expect(found('الرئيسية')).toContain('/');
    expect(searchScreens('الفلوس', [...SCREENS]).map((x) => x.href)).toContain('/money');
  });
});

describe('command bar', () => {
  it('moves with the arrows, then Escape clears and then closes', async () => {
    await mount(<CommandBar />);
    const box = screen.getByRole('combobox');
    expect(box.getAttribute('aria-expanded')).toBe('false');
    fireEvent.change(box, { target: { value: 'جرد' } });
    expect(box.getAttribute('aria-expanded')).toBe('true');
    fireEvent.change(box, { target: { value: 'المتجر' } });
    const options = screen.getAllByRole('option');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.getAttribute('aria-activedescendant')).toBe(options[1]!.id);
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.getAttribute('aria-activedescendant')).toBe(options[0]!.id);
    fireEvent.keyDown(box, { key: 'Escape' });
    expect((box as HTMLInputElement).value).toBe('');
    expect(box.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(box.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('never finds a screen the user may not open, and offers "+" only with something to create', async () => {
    rights = { permissions: ['sales.invoices.view'], modules: ['sales'] };
    await mount(<CommandBar />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'قيد' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText(/لا توجد شاشة بهذا الاسم/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'إنشاء مستند جديد' })).toBeNull();
  });

  it('lists what can be created under "+"', async () => {
    await mount(<CommandBar />);
    press('إنشاء مستند جديد');
    expect(screen.getByRole('link', { name: 'قيد جديد' })).toBeTruthy();
  });
});

describe('account menu', () => {
  it('switches the theme and the table density, saying which is on', async () => {
    await mount(<TopBar unread={3} />);
    expect(screen.getByRole('link', { name: 'الإشعارات: 3 غير مقروءة' })).toBeTruthy();
    press('حسابك: owner@example.com');
    for (const name of ['الوضع الداكن', 'جداول مضغوطة']) {
      const item = screen.getByRole('menuitemcheckbox', { name });
      expect(item.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(item);
      expect(item.getAttribute('aria-checked')).toBe('true');
    }
    expect(document.documentElement.dataset).toMatchObject({ theme: 'dark', density: 'compact' });
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
  });
});

// Last: what could not be stored stays in memory for the rest of the file.
describe('pins without storage', () => {
  it('still pins when storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await mount(
      <>
        <SectionsNav />
        <SectionsPage />
      </>,
    );
    press('ثبّت المخزون');
    expect(pills()).toContain('المخزون');
  });
});

describe('the unread count', () => {
  let hidden = false;
  const polls = () =>
    vi.mocked(fetch).mock.calls.filter((c) => String(c[0]).startsWith('/v1/notifications')).length;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const show = (on: boolean) =>
    act(async () => {
      hidden = !on;
      document.dispatchEvent(new Event('visibilitychange'));
    });

  beforeEach(() => {
    hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is not asked for while the page is hidden, and once when it is seen again', async () => {
    render(
      <AppShell>
        <p>page</p>
      </AppShell>,
    );
    await pass(0);
    expect(polls()).toBe(1);
    await pass(60_000);
    expect(polls()).toBe(2);
    await show(false);
    await pass(10 * 60_000);
    expect(polls()).toBe(2);
    await show(true);
    expect(polls()).toBe(3);
    // Back again within the minute: nothing new to ask.
    await show(false);
    await show(true);
    expect(polls()).toBe(3);
  });
});

describe('opening screen', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('explains the wait after five seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    render(
      <AppShell>
        <p>page</p>
      </AppShell>,
    );
    await act(() => vi.advanceTimersByTimeAsync(4_900));
    expect(screen.queryByText(/الخادم كان نائمًا/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByText(/الخادم كان نائمًا/).closest('[role="status"]')).toBeTruthy();
  });
});
