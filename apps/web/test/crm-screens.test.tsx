import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/crm',
  useSearchParams: () => nav.params,
  useParams: () => ({ id: 'l1' }),
}));

import FollowUpsPage from '../app/(app)/crm/activities/page';
import LeadPage from '../app/(app)/crm/[id]/page';
import LeadsPage from '../app/(app)/crm/page';
import StagesPage from '../app/(app)/crm/stages/page';
import NewOrderPage from '../app/(app)/sales/orders/new/page';
import { dueText } from '../components/crm/data';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });

const LEAD = {
  id: 'l1',
  title: 'تجهيز مكتب',
  contactName: 'سالم',
  phone: '0500000001',
  email: null,
  source: 'phone',
  stageId: 's1',
  status: 'open',
  expectedValue: '1500',
  expectedClose: null,
  ownerId: 'u1',
  customerId: null as string | null,
  lostReason: null,
  closedAt: null,
  createdAt: '2026-12-01T10:00:00Z',
};
const DETAIL = {
  ...LEAD,
  notes: null,
  customer: null as object | null,
  activities: [] as object[],
  quotes: [] as object[],
};
const CUSTOMER = { id: 'c1', code: 'C1', nameAr: 'عميل أول', isActive: true };

function access(over: object = {}) {
  replies['GET /v1/me/access'] = ok({
    access: {
      companyId: 'co',
      company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
      isOwner: true,
      mfaSetupRequired: false,
      permissions: [],
      modules: ['crm', 'sales'],
      subscription: { status: 'active', writable: true, trialEndsAt: null },
      ...over,
    },
  });
}

beforeEach(() => {
  nav.push.mockReset();
  nav.params = new URLSearchParams();
  localStorage.clear();
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    'GET /v1/crm/owners': ok([
      { userId: 'u1', email: 'a@b.co' },
      { userId: 'u2', email: 'rep@b.co' },
    ]),
    'GET /v1/crm/stages': ok([
      { id: 's1', name: 'جديد' },
      { id: 's2', name: 'مؤهل' },
    ]),
    'GET /v1/crm/leads?status=open': ok({
      rows: [{ ...LEAD, next: { kind: 'call', dueDate: '2020-01-01' } }],
      totals: [{ stageId: 's1', count: 1, value: '1500' }],
    }),
    'GET /v1/crm/leads/l1': ok(DETAIL),
    'GET /v1/sales/customers?limit=200': ok([CUSTOMER]),
  };
  access();
  document.cookie = 'trova_csrf=abc123';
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

const mount = (page: React.ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {page}
    </SessionProvider>,
  );
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path).map((c) => c.body);

/** jsdom has no DataTransfer. */
function transfer() {
  const data = new Map<string, string>();
  return {
    setData: (k: string, v: string) => data.set(k, v),
    getData: (k: string) => data.get(k) ?? '',
    get types() {
      return [...data.keys()];
    },
    effectAllowed: '',
  };
}

describe('the tracks', () => {
  const PATCH = '/v1/crm/leads/l1';
  const slider = () => screen.findByRole('slider', { name: 'مرحلة تجهيز مكتب' });
  const stageNow = async () => (await slider()).getAttribute('aria-valuetext');

  beforeEach(() => {
    replies[`PATCH ${PATCH}`] = ok({ id: 'l1' });
    replies['GET /v1/crm/stages'] = ok([
      { id: 's1', name: 'جديد' },
      { id: 's2', name: 'مؤهل' },
      { id: 's3', name: 'تفاوض' },
    ]);
  });

  it('says who waits, what is open, and what is next', async () => {
    mount(<LeadsPage />);
    expect(await screen.findByRole('heading', { name: 'فرصة واحدة تنتظرك اليوم' })).toBeTruthy();
    expect(screen.getByText(/فرصة مفتوحة واحدة بقيمة 1,500.00 ر.س/).textContent).toContain(
      'سُمك الخط على قدر المبلغ.',
    );
    expect(screen.getByText(/اتصال متأخر/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'تجهيز مكتب' }).getAttribute('href')).toBe('/crm/l1');
  });

  it('does not count what the server left out', async () => {
    replies['GET /v1/crm/leads?status=open'] = ok({
      rows: [{ ...LEAD, next: null }],
      totals: [{ stageId: 's1', count: 300, value: '1500' }],
    });
    mount(<LeadsPage />);
    expect(await screen.findByRole('heading', { name: 'فرصك المفتوحة' })).toBeTruthy();
    expect(screen.queryByText('لا شيء متأخر اليوم')).toBeNull();
  });

  it('moves by pressing a dot, and says so', async () => {
    mount(<LeadsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'انقل إلى مؤهل' }));
    expect(await stageNow()).toBe('مؤهل');
    await waitFor(() => expect(sent('PATCH', PATCH)).toEqual([{ stageId: 's2' }]));
    expect(await screen.findByText('نُقلت «تجهيز مكتب» إلى «مؤهل».')).toBeTruthy();
  });

  it('moves by the keyboard, right to left, only once confirmed', async () => {
    mount(<LeadsPage />);
    const ring = await slider();
    fireEvent.keyDown(ring, { key: 'ArrowLeft' });
    fireEvent.keyDown(ring, { key: 'ArrowLeft' });
    fireEvent.keyDown(ring, { key: 'ArrowLeft' });
    expect(await stageNow()).toBe('تفاوض');
    fireEvent.keyDown(ring, { key: 'Escape' });
    expect(await stageNow()).toBe('جديد');
    fireEvent.keyDown(ring, { key: 'Enter' });
    expect(sent('PATCH', PATCH)).toEqual([]);
    fireEvent.keyDown(ring, { key: 'ArrowLeft' });
    fireEvent.keyDown(ring, { key: 'Enter' });
    await waitFor(() => expect(sent('PATCH', PATCH)).toEqual([{ stageId: 's2' }]));
  });

  it('drags the ring to a stage, and never wins the deal by a drop', async () => {
    mount(<LeadsPage />);
    const ring = await slider();
    ring.parentElement!.getBoundingClientRect = () => ({ right: 300, width: 300 }) as DOMRect;
    // jsdom has no PointerEvent, and only a MouseEvent carries where it happened.
    const point = (type: string, clientX: number) =>
      fireEvent(ring, new MouseEvent(type, { bubbles: true, clientX }));
    const drop = (clientX: number) => {
      point('pointerdown', clientX);
      point('pointermove', clientX);
      point('pointerup', clientX);
    };
    drop(0);
    expect(nav.push).toHaveBeenCalledWith('/crm/l1');
    expect(sent('PATCH', PATCH)).toEqual([]);
    drop(90);
    await waitFor(() => expect(sent('PATCH', PATCH)).toEqual([{ stageId: 's3' }]));
    expect(calls.some((c) => c.path.endsWith('/close'))).toBe(false);
  });

  it('puts the ring back when the server refuses', async () => {
    replies[`PATCH ${PATCH}`] = { status: 409, body: { code: 'LEAD_CLOSED' } };
    mount(<LeadsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'انقل إلى مؤهل' }));
    expect((await screen.findByRole('alert')).textContent).toContain('لم تُنقل الفرصة.');
    expect(await stageNow()).toBe('جديد');
  });

  it('offers a select instead of dragging on a phone', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    mount(<LeadsPage />);
    const select = await screen.findByLabelText<HTMLSelectElement>('المرحلة');
    expect(screen.queryByRole('slider')).toBeNull();
    expect(select.value).toBe('s1');
    fireEvent.change(select, { target: { value: 's2' } });
    await waitFor(() => expect(sent('PATCH', PATCH)).toEqual([{ stageId: 's2' }]));
  });

  it('gives no controls without the manage permission', async () => {
    access({ isOwner: false, permissions: ['crm.leads.view'] });
    mount(<LeadsPage />);
    expect(await screen.findByText('المرحلة: جديد')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button', { name: /انقل إلى/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /رابحة/ })).toBeNull();
  });

  it('switches to the columns and remembers it', async () => {
    mount(<LeadsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'أعمدة' }));
    expect(await screen.findByRole('region', { name: 'جديد' })).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    cleanup();
    mount(<LeadsPage />);
    expect(await screen.findByRole('region', { name: 'جديد' })).toBeTruthy();
  });
});

describe('the board', () => {
  beforeEach(() => localStorage.setItem('trova-leads-view', 'board'));

  it('shows stage totals and overdue follow-ups, and moves a dragged card', async () => {
    replies['PATCH /v1/crm/leads/l1'] = ok({ id: 'l1' });
    mount(<LeadsPage />);
    const first = await screen.findByRole('region', { name: 'جديد' });
    const second = screen.getByRole('region', { name: 'مؤهل' });
    expect(within(first).getAllByText('1,500.00')).toHaveLength(2);
    expect(within(first).getByText(/اتصال تأخير/)).toBeTruthy();
    const dataTransfer = transfer();
    fireEvent.dragStart(within(first).getByRole('link'), { dataTransfer });
    fireEvent.drop(first, { dataTransfer });
    expect(sent('PATCH', '/v1/crm/leads/l1')).toEqual([]);
    fireEvent.drop(second, { dataTransfer });
    await waitFor(() => expect(sent('PATCH', '/v1/crm/leads/l1')).toEqual([{ stageId: 's2' }]));
  });

  it('creates an opportunity for the person who opened it', async () => {
    replies['POST /v1/crm/leads'] = ok({ id: 'l9' }, 201);
    mount(<LeadsPage />);
    await screen.findByRole('region', { name: 'جديد' });
    fireEvent.click(button('فرصة جديدة'));
    type('ماذا يريد العميل؟', ' صيانة ');
    type(/القيمة المتوقعة/, '١٢٠٠٫٥');
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/crm/l9'));
    expect(sent('POST', '/v1/crm/leads')).toEqual([
      expect.objectContaining({
        title: 'صيانة',
        expectedValue: '1200.5',
        phone: null,
        stageId: 's1',
        ownerId: 'u1',
      }),
    ]);
  });

  it('is only for looking without the manage permission', async () => {
    access({ isOwner: false, permissions: ['crm.leads.view'] });
    mount(<LeadsPage />);
    const first = await screen.findByRole('region', { name: 'جديد' });
    expect(within(first).getByRole('link').getAttribute('draggable')).toBe('false');
    expect(screen.queryByRole('button', { name: 'فرصة جديدة' })).toBeNull();
  });
});

describe('an opportunity', () => {
  it('takes follow-ups and moves by its stages', async () => {
    replies['POST /v1/crm/leads/l1/activities'] = ok({ id: 'a1' }, 201);
    replies['PATCH /v1/crm/leads/l1'] = ok({ id: 'l1' });
    mount(<LeadPage />);
    await screen.findByRole('heading', { name: 'تجهيز مكتب' });
    type('المطلوب', 'أرسل الكتالوج');
    type('الموعد', '2027-01-05');
    fireEvent.click(button('إضافة متابعة'));
    const path = '/v1/crm/leads/l1/activities';
    await waitFor(() => expect(sent('POST', path)).toHaveLength(1));
    expect(sent('POST', path)[0]).toEqual({
      kind: 'call',
      summary: 'أرسل الكتالوج',
      dueDate: '2027-01-05',
    });
    await waitFor(() => expect(button('مؤهل').disabled).toBe(false));
    fireEvent.click(button('مؤهل'));
    await waitFor(() => expect(sent('PATCH', '/v1/crm/leads/l1')).toEqual([{ stageId: 's2' }]));
  });

  it('becomes a new customer, and only then offers a quote', async () => {
    replies['POST /v1/crm/leads/l1/customer'] = ok({ id: 'c1' }, 201);
    mount(<LeadPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تحويل إلى عميل' }));
    expect(screen.queryByRole('link', { name: 'عرض سعر جديد' })).toBeNull();
    type('رمز العميل', 'C1');
    type('الاسم بالإنجليزية', 'Salem');
    replies['GET /v1/crm/leads/l1'] = ok({ ...DETAIL, customerId: 'c1', customer: CUSTOMER });
    fireEvent.click(button('إنشاء العميل'));
    const quote = await screen.findByRole('link', { name: 'عرض سعر جديد' });
    expect(quote.getAttribute('href')).toBe('/sales/orders/new?kind=quote&lead=l1');
    expect(sent('POST', '/v1/crm/leads/l1/customer')).toEqual([
      { code: 'C1', nameAr: 'سالم', nameEn: 'Salem', phone: '0500000001', email: null },
    ]);
  });

  it('asks why it was lost', async () => {
    replies['POST /v1/crm/leads/l1/close'] = ok({ id: 'l1' });
    mount(<LeadPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إغلاق كخاسرة' }));
    const confirm = within(screen.getByRole('dialog')).getByRole('button', {
      name: 'إغلاق كخاسرة',
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    type('السبب', 'السعر');
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(sent('POST', '/v1/crm/leads/l1/close')).toEqual([{ status: 'lost', reason: 'السعر' }]),
    );
  });

  it('hides customers and quotes when the company has no sales app', async () => {
    access({ modules: ['crm'] });
    mount(<LeadPage />);
    await screen.findByRole('heading', { name: 'تجهيز مكتب' });
    expect(screen.queryByText('العميل وعروض الأسعار')).toBeNull();
  });
});

it('a quote for an opportunity is written to its customer and names it', async () => {
  nav.params = new URLSearchParams('kind=quote&lead=l1');
  replies['GET /v1/crm/leads/l1'] = ok({ ...DETAIL, customerId: 'c1', customer: CUSTOMER });
  replies['GET /v1/sales/customers?limit=200&q=C1'] = ok([CUSTOMER]);
  replies['GET /v1/inventory/warehouses'] = ok([
    { id: 'w1', branchId: 'b1', code: 'W1', nameAr: 'رئيسي', isActive: true },
  ]);
  replies['GET /v1/sales/tax-codes'] = ok([
    { id: 't1', code: 'VAT', nameAr: 'مضافة', rate: '15', category: 'S', isActive: true },
  ]);
  replies['GET /v1/inventory/items?limit=200'] = ok([
    {
      id: 'i1',
      sku: 'A',
      nameAr: 'صنف',
      baseUnit: 'pc',
      tracking: 'none',
      salePrice: '10',
      saleTaxCodeId: 't1',
      isActive: true,
    },
  ]);
  replies['POST /v1/sales/quotes'] = ok({ id: 'q1' }, 201);
  mount(<NewOrderPage />);
  const customer = await screen.findByLabelText<HTMLSelectElement>('العميل');
  expect(customer.value).toBe('c1');
  expect(customer.disabled).toBe(true);
  expect(screen.queryByLabelText('بحث عن عميل')).toBeNull();
  type('الصنف، السطر 1', 'i1');
  // Saving waits for the customer's price list: a click before that does nothing.
  await waitFor(() => expect(button('حفظ كمسودة').disabled).toBe(false));
  fireEvent.click(button('حفظ كمسودة'));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/sales/orders/q1?kind=quote'));
  expect(sent('POST', '/v1/sales/quotes')[0]).toMatchObject({ leadId: 'l1', customerId: 'c1' });
});

it('follow-ups are ticked off from their own list', async () => {
  const lead = { id: 'l1', title: 'تجهيز مكتب', contactName: null, phone: null, ownerId: 'u1' };
  replies['GET /v1/crm/activities?mine=true'] = ok([
    { id: 'a1', kind: 'call', summary: 'كلّمه', dueDate: '2020-01-01', lead },
  ]);
  replies['PATCH /v1/crm/activities/a1'] = ok({ id: 'a1' });
  mount(<FollowUpsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'تمت: كلّمه' }));
  await waitFor(() => expect(sent('PATCH', '/v1/crm/activities/a1')).toEqual([{ done: true }]));
});

it('stages are reordered, and a removed one says where its opportunities go', async () => {
  replies['PUT /v1/crm/stages/order'] = ok({});
  replies['DELETE /v1/crm/stages/s1?moveTo=s2'] = { status: 204 };
  mount(<StagesPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'تأخير جديد' }));
  await waitFor(() => expect(sent('PUT', '/v1/crm/stages/order')).toEqual([{ ids: ['s2', 's1'] }]));
  fireEvent.click(button('حذف جديد'));
  await waitFor(() => expect(button('حذف المرحلة').disabled).toBe(false));
  fireEvent.click(button('حذف المرحلة'));
  await waitFor(() => expect(sent('DELETE', '/v1/crm/stages/s1?moveTo=s2')).toHaveLength(1));
});

it('says how far a day is', () => {
  const at = (day: string) => dueText(day, '2026-12-31').text;
  expect(at('2026-12-31')).toBe('اليوم');
  expect(at('2027-01-01')).toBe('غدًا');
  expect(at('2027-01-03')).toBe('بعد 3 أيام');
  expect(at('2026-12-30')).toBe('تأخير يوم واحد');
  expect(at('2026-12-29')).toBe('تأخير يومين');
  expect(at('2027-01-02')).toBe('بعد يومين');
});
