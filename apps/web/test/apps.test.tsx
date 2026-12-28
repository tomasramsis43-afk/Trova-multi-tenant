import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

import { MODULES, SECTOR_MODULES, SPECIALTY_MODULES } from '../../api/src/billing/modules';
import AppsPage from '../app/(app)/settings/apps/page';
import OnboardingPage from '../app/(public)/onboarding/page';
import {
  APPS,
  INDUSTRY_GROUPS,
  offeredTo,
  presetOf,
  READY,
  toggleApp,
  withNeeds,
} from '../lib/apps';
import { MODULE_CHOICES } from '../lib/labels';
import type { Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });
const ALL = MODULES.map((m) => m.key);

const ACCESS: Access = {
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: ['company.settings.view', 'company.settings.manage'],
  modules: ALL,
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};

function company(modules: string[], sector: string | null = null, status = 'trialing') {
  replies['GET /v1/subscription'] = ok({ status, modules, history: [] });
  replies['GET /v1/company'] = ok({ id: 'c1', legalName: 'Co', sector });
}

beforeEach(() => {
  calls = [];
  replace.mockClear();
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', mfaEnabled: true, emailVerifiedAt: 'x' },
      companies: [],
      activeCompanyId: 'c1',
    }),
    'GET /v1/me/access': ok({ access: ACCESS }),
    'PUT /v1/subscription/modules': ok({ modules: [] }),
    'PATCH /v1/company': ok({}),
    'POST /v1/companies': ok({ id: 'c2' }, 201),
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
  vi.stubGlobal('scrollTo', vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <AppsPage />
    </SessionProvider>,
  );
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const sent = (method: string) => calls.filter((c) => c.method === method);
const modulesOf = (body: unknown) => [...(body as { modules: string[] }).modules].sort();

describe('the catalogue', () => {
  it('has exactly the modules the server knows as ready apps', () => {
    expect(READY.map((a) => a.key).sort()).toEqual([...ALL].sort());
    expect([...MODULE_CHOICES].sort()).toEqual([...ALL].sort());
    expect(new Set(APPS.map((a) => a.key)).size).toBe(APPS.length);
  });

  it('never needs or suggests an app that is not built, and only promises planned ones', () => {
    const ready = new Set(READY.map((a) => a.key));
    const soon = new Set(APPS.filter((a) => a.soon).map((a) => a.key));
    for (const a of APPS) for (const n of a.needs ?? []) expect(ready).toContain(n);
    const items = INDUSTRY_GROUPS.flatMap((g) => g.items);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    for (const i of items) {
      const preset = presetOf(i);
      for (const k of preset) expect(ready).toContain(k);
      expect(withNeeds(preset)).toEqual(preset);
      for (const k of i.later) expect(soon).toContain(k);
    }
  });

  it("the server's list of each line of business's own apps matches", () => {
    const own = INDUSTRY_GROUPS.flatMap((g) => g.items).map((i) => [
      i.key,
      [...presetOf(i)].filter((k) => SPECIALTY_MODULES.has(k)).sort(),
    ]);
    const server = Object.entries(SECTOR_MODULES).map(([k, v]) => [k, [...v].sort()]);
    expect(Object.fromEntries(server)).toEqual(Object.fromEntries(own));
    // Offered to everyone or only to some: the two sides agree on which.
    const shared = offeredTo(null);
    expect(MODULES.map((m) => m.key).filter((k) => !shared.has(k))).toEqual(
      MODULES.map((m) => m.key).filter((k) => SPECIALTY_MODULES.has(k)),
    );
  });

  it('brings what an app needs, and takes away what cannot work without it', () => {
    const on = toggleApp(new Set(), 'pos');
    expect([...on.next].sort()).toEqual(['accounting', 'inventory', 'pos', 'sales']);
    expect(on.also.sort()).toEqual(['accounting', 'inventory', 'sales']);
    const off = toggleApp(new Set(ALL), 'inventory');
    expect([...off.next].sort()).toEqual([
      'accounting',
      'approvals',
      'clinic',
      'crm',
      'fixed_assets',
      'hr',
      'maintenance',
      'marketing',
      'payroll',
      'projects',
      'website',
    ]);
    const pay = toggleApp(new Set(), 'payroll');
    expect([...pay.next].sort()).toEqual(['accounting', 'hr', 'payroll']);
    expect([...toggleApp(pay.next, 'hr').next]).toEqual(['accounting']);
  });
});

describe('choosing apps in settings', () => {
  it('promises nothing now that every app is built', async () => {
    company(['accounting']);
    mount();
    await screen.findByText('التسويق');
    expect(screen.queryByText('قريبًا')).toBeNull();
    expect(box('الموافقات اعتماد المستندات بمستويات وتفويض أساسي').disabled).toBe(true);
  });

  it('picking a business keeps to its apps, naming what stops before saving', async () => {
    company(['accounting', 'fixed_assets', 'approvals'], 'أدوية');
    mount();
    fireEvent.click(await screen.findByRole('radio', { name: 'صيدلية' }));
    expect(box('الأصول الثابتة سجل الأصول والإهلاك').checked).toBe(false);
    expect(box('نقاط البيع كاشير يعمل بدون إنترنت').checked).toBe(true);
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);

    expect(screen.getByText(/سيُوقف: الأصول الثابتة/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(sent('PUT')).toHaveLength(1));
    expect(sent('PATCH')[0]!.body).toEqual({ sector: 'pharmacy' });
    expect(modulesOf(sent('PUT')[0]!.body)).toEqual(
      [
        'accounting',
        'approvals',
        'e_invoicing',
        'hr',
        'inventory',
        'pharmacy',
        'pos',
        'purchases',
        'sales',
        'shop',
        'website',
      ].sort(),
    );
    expect(await screen.findByText('حُفظت التغييرات.')).toBeTruthy();
  });

  it("lists no other business's apps once a business is picked and saved", async () => {
    company(['accounting', 'approvals'], 'law');
    mount();
    await screen.findByRole('checkbox', { name: /^المشاريع/ });
    expect(screen.queryByRole('checkbox', { name: /^المطاعم/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /^نقاط البيع/ })).toBeNull();
  });

  it('is read-only once the plan decides', async () => {
    company(['accounting', 'sales'], 'law', 'active');
    mount();
    expect(await screen.findByText('الأقسام تحددها باقة اشتراكك.')).toBeTruthy();
    expect(box('المحاسبة الحسابات والقيود والتقارير المالية').disabled).toBe(true);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'حفظ' })).toBeNull();
  });
});

describe('creating a company', () => {
  async function toApps() {
    render(<OnboardingPage />);
    fireEvent.change(await screen.findByLabelText(/الاسم القانوني/), {
      target: { value: 'شركة الاختبار' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'التالي: اختيار الأقسام' }));
    await screen.findByText('ما نشاط شركتك؟');
  }

  it('starts with the apps of the chosen business', async () => {
    await toApps();
    expect(sent('POST')).toHaveLength(0);
    fireEvent.click(screen.getByRole('radio', { name: 'محاماة' }));
    fireEvent.click(screen.getByRole('button', { name: 'إنشاء الشركة' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    const body = sent('POST')[0]!.body;
    expect(body).toMatchObject({ legalName: 'شركة الاختبار', countryCode: 'SA', sector: 'law' });
    expect(modulesOf(body)).toEqual([
      'accounting',
      'approvals',
      'crm',
      'e_invoicing',
      'inventory',
      'projects',
      'sales',
    ]);
  });

  it('asks for the business before creating', async () => {
    await toApps();
    fireEvent.click(screen.getByRole('button', { name: 'إنشاء الشركة' }));
    expect(await screen.findByText('اختر نشاط شركتك أولًا.')).toBeTruthy();
    expect(sent('POST')).toHaveLength(0);
  });

  it("offers no other business's apps", async () => {
    await toApps();
    fireEvent.click(screen.getByRole('radio', { name: 'مقاولات' }));
    expect(screen.getByRole('checkbox', { name: /^المشاريع/ })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /^المطاعم/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /^نقاط البيع/ })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /^التصنيع/ })).toBeNull();
  });
});
