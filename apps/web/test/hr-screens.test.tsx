import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), id: 'e1' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/hr',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: nav.id }),
}));

import { PERMISSIONS } from '../../api/src/authz/permissions';
import { MODULES } from '../../api/src/billing/modules';
import EmployeePage from '../app/(app)/hr/[id]/page';
import EmployeesPage from '../app/(app)/hr/page';
import { bankCsv } from '../components/hr/bank-file';
import EmployeePayPage from '../app/(app)/payroll/employees/[id]/page';
import PayrollPage from '../app/(app)/payroll/page';
import RunPage from '../app/(app)/payroll/runs/[id]/page';
import PayrollSettingsPage from '../app/(app)/payroll/settings/page';
import { SectionsNav } from '../components/shell/sections-nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });

const EMPLOYEE = {
  id: 'e1',
  branchId: 'b1',
  costCenterId: null,
  code: '7',
  nameAr: 'سارة',
  nameEn: null,
  nationalId: null,
  nationality: 'SA',
  birthDate: null,
  phone: null,
  email: null,
  jobTitle: null,
  department: null,
  hireDate: '2025-01-01',
  contractType: 'open',
  contractEnd: null,
  endDate: null,
  endReason: null,
  annualLeaveDays: null,
  openingLeaveDays: '0',
  openingLeaveDate: null,
  notes: null,
  leaveBalance: '12',
  leaves: [],
};
const PAY = {
  code: '7',
  nameAr: 'سارة',
  jobTitle: null,
  hireDate: '2025-01-01',
  endDate: null,
  pay: null,
  salaries: [],
  loans: [],
  slips: [],
};
const slip = (id: string, nameAr: string, over: object = {}) => ({
  id,
  employeeId: `e-${id}`,
  employee: {
    code: id,
    nameAr,
    nationalId: null,
    jobTitle: null,
    department: null,
    hireDate: '2025-01-01',
    endDate: null,
    endReason: null,
    pay: { payMethod: 'bank', bankName: null, iban: null },
  },
  absenceDays: '0',
  overtimeHours: '0',
  nightHours: '0',
  bonus: '0',
  penalty: '0',
  note: null,
  insuranceDue: null,
  endOfService: null,
  leaveDays: null,
  gross: '4000',
  deductions: '0',
  net: '4000',
  employerCost: '0',
  warnings: [] as string[],
  paid: false,
  items: [],
  ...over,
});
const RUN = {
  id: 'r1',
  number: null as string | null,
  kind: 'monthly',
  month: '2027-01',
  date: '2027-01-31',
  branchId: 'b1',
  status: 'draft',
  journalEntryId: null,
  reversalReason: null,
  payments: [] as object[],
  slips: [slip('s1', 'سارة'), slip('s2', 'خالد')],
};
const account = (id: string, type: string) => ({
  id,
  code: id,
  nameAr: `حساب ${id}`,
  type,
  isPostable: true,
  isActive: true,
  controlKind: null,
});

function access(over: object = {}, country = 'SA') {
  replies['GET /v1/me/access'] = ok({
    access: {
      companyId: 'co',
      company: { legalName: 'Co', tradeName: null, countryCode: country, baseCurrency: 'SAR' },
      isOwner: true,
      mfaSetupRequired: false,
      permissions: [],
      modules: ['accounting', 'hr', 'payroll'],
      subscription: { status: 'active', writable: true, trialEndsAt: null },
      ...over,
    },
  });
}
const only = (...permissions: string[]) => access({ isOwner: false, permissions });

beforeEach(() => {
  nav.push.mockReset();
  nav.id = 'e1';
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    'GET /v1/branches': ok([{ id: 'b1', nameAr: 'الرئيسي', isActive: true }]),
    'GET /v1/hr/employees?status=active': ok({ total: 0, rows: [] }),
    'GET /v1/hr/employees/e1': ok(EMPLOYEE),
    'GET /v1/payroll/employees/e1': ok(PAY),
    'GET /v1/payroll/runs': ok([]),
    'GET /v1/payroll/runs/r1': ok(RUN),
    'GET /v1/accounting/accounts': ok([
      account('x', 'expense'),
      account('l', 'liability'),
      account('a', 'asset'),
    ]),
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
const noButton = (name: string | RegExp) =>
  expect(screen.queryByRole('button', { name })).toBeNull();
const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole('button', { name }));
const inDialog = (name: string) =>
  within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', { name });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path).map((c) => c.body);

describe('employees', () => {
  it('sends the search to the server', async () => {
    mount(<EmployeesPage />);
    await screen.findByText('لم تُضف موظفين بعد');
    type('بحث', ' سارة ');
    const path = `/v1/hr/employees?${new URLSearchParams({ status: 'active', q: 'سارة' })}`;
    await waitFor(() => expect(sent('GET', path)).toHaveLength(1));
  });

  it('adds one with trimmed values, nulls for empties and Latin digits', async () => {
    replies['POST /v1/hr/employees'] = ok({ id: 'e9' }, 201);
    mount(<EmployeesPage />);
    await press('موظف جديد');
    await screen.findByRole('option', { name: 'الرئيسي' });
    type('الاسم', ' منى ');
    type('رقم الموظف', '١٠٢');
    type('المسمى الوظيفي', '  ');
    type('الجوال', '٠٥٠ ١٢٣');
    const warning = 'حدد رصيد الإجازات السابق وتاريخه.';
    expect(screen.queryByText(warning)).toBeNull();
    // Someone hired years ago would start with every day earned since then.
    type('تاريخ التعيين', '2019-03-01');
    expect(screen.getByText(warning)).toBeTruthy();
    type('تاريخ التعيين', '2026-03-01');
    type('رصيد إجازات سابق', '٧٫٥');
    // Leave owed as of an unknown day cannot be saved.
    expect(button('حفظ').disabled).toBe(true);
    expect(screen.getByText('حدد تاريخ الرصيد السابق')).toBeTruthy();
    type('الرصيد حتى تاريخ', '2026-02-28');
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/hr/e9'));
    expect(sent('POST', '/v1/hr/employees')).toStrictEqual([
      {
        branchId: 'b1',
        costCenterId: null,
        code: '102',
        nameAr: 'منى',
        nameEn: null,
        nationalId: null,
        nationality: 'SA',
        birthDate: null,
        phone: '050123',
        email: null,
        jobTitle: null,
        department: null,
        hireDate: '2026-03-01',
        contractType: 'open',
        contractEnd: null,
        annualLeaveDays: null,
        openingLeaveDays: '7.5',
        openingLeaveDate: '2026-02-28',
        notes: null,
      },
    ]);
  });

  it('ends a service only with a reason', async () => {
    replies['POST /v1/hr/employees/e1/end'] = ok({ id: 'e1' });
    mount(<EmployeePage />);
    await press('إنهاء الخدمة');
    type('آخر يوم عمل', '2027-01-15');
    expect(inDialog('إنهاء الخدمة').disabled).toBe(true);
    type('السبب', 'resignation');
    fireEvent.click(inDialog('إنهاء الخدمة'));
    await waitFor(() =>
      expect(sent('POST', '/v1/hr/employees/e1/end')).toEqual([
        { endDate: '2027-01-15', reason: 'resignation' },
      ]),
    );
  });

  it('is only for looking with the view permission, and hides pay', async () => {
    only('hr.employees.view');
    replies['GET /v1/hr/employees/e1'] = ok({
      ...EMPLOYEE,
      leaves: [
        {
          id: 'v1',
          type: 'annual',
          startDate: '2026-05-01',
          endDate: '2026-05-02',
          days: '2',
          payPercent: null,
          notes: null,
        },
      ],
    });
    mount(<EmployeePage />);
    await screen.findByRole('heading', { name: 'سارة' });
    for (const name of ['تعديل', 'إنهاء الخدمة', 'تسجيل إجازة', 'حذف الموظف', /حذف إجازة/]) {
      noButton(name);
    }
    expect(screen.queryByRole('link', { name: 'الأجر والسلف' })).toBeNull();
  });

  it.each([
    ['the permission and the app', ['accounting', 'hr', 'payroll'], ['payroll.runs.view'], true],
    ['the permission without the app', ['hr'], ['payroll.runs.view'], false],
    ['the app without the permission', ['accounting', 'hr', 'payroll'], [], false],
  ])('links to pay with %s: %#', async (_, modules, extra, shown) => {
    access({ isOwner: false, modules, permissions: ['hr.employees.view', ...extra] });
    mount(<EmployeePage />);
    await screen.findByRole('heading', { name: 'سارة' });
    expect(screen.queryByRole('link', { name: 'الأجر والسلف' }) !== null).toBe(shown);
  });

  it('never counts more leave days than the period, and unpaid leave has no pay rate', async () => {
    replies['POST /v1/hr/employees/e1/leaves'] = ok({ id: 'v1' }, 201);
    mount(<EmployeePage />);
    await press('تسجيل إجازة');
    type('من يوم', '2027-01-03');
    type('إلى يوم', '2027-01-05');
    type('الأيام المحسوبة', '٤');
    expect(button('حفظ').disabled).toBe(true);
    expect(screen.getByText('لا تزيد على أيام المدة')).toBeTruthy();
    type('الأيام المحسوبة', '2');
    type('نسبة الأجر %', '150');
    // The days are fine: only the pay rate is wrong.
    expect(screen.queryByText('لا تزيد على أيام المدة')).toBeNull();
    type('نسبة الأجر %', '50');
    type('نوع الإجازة', 'unpaid');
    expect(screen.queryByLabelText('نسبة الأجر %')).toBeNull();
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(sent('POST', '/v1/hr/employees/e1/leaves')).toHaveLength(1));
    expect(sent('POST', '/v1/hr/employees/e1/leaves')[0]).toStrictEqual({
      type: 'unpaid',
      startDate: '2027-01-03',
      endDate: '2027-01-05',
      days: '2',
      notes: null,
    });
  });
});

describe('payroll list', () => {
  const create = async () => {
    mount(<PayrollPage />);
    await screen.findByText('لا توجد مسيرات بعد');
    type('الشهر', '2027-01');
    await waitFor(() => expect(button('إنشاء مسير الشهر').disabled).toBe(false));
    fireEvent.click(button('إنشاء مسير الشهر'));
  };

  it('opens the new run when nobody is left out', async () => {
    replies['POST /v1/payroll/runs'] = ok({ id: 'r9', skipped: [] }, 201);
    await create();
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/payroll/runs/r9'));
    expect(sent('POST', '/v1/payroll/runs')).toEqual([{ branchId: 'b1', month: '2027-01' }]);
  });

  it('stays to say who was left out and why, and warns of unsaved accounts', async () => {
    replies['GET /v1/payroll/settings'] = ok({ saved: false, country: 'SA' });
    replies['POST /v1/payroll/runs'] = ok(
      { id: 'r9', skipped: [{ code: '7', reason: 'no_salary' }] },
      201,
    );
    await create();
    expect(await screen.findByText(/7: لم يُحدد راتبه\./)).toBeTruthy();
    expect(screen.getByText('أكّد حسابات الرواتب قبل أول ترحيل.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'افتح المسير' }).getAttribute('href')).toBe(
      '/payroll/runs/r9',
    );
    expect(nav.push).not.toHaveBeenCalled();
  });
});

describe('a run', () => {
  const POSTED = { ...RUN, status: 'posted', number: 'PR-1' };
  const open = async (run: object = RUN, title = 'رواتب 01/2027') => {
    nav.id = 'r1';
    replies['GET /v1/payroll/runs/r1'] = ok(run);
    mount(<RunPage />);
    await screen.findByRole('heading', { name: title });
  };

  it.each([
    ['draft', RUN, ['ترحيل', 'حذف المسودة', 'إعادة الحساب']],
    ['posted', POSTED, ['صرف الرواتب', 'عكس المسير']],
    [
      'partly paid',
      { ...POSTED, payments: [{ id: 'p1', date: '2027-02-01', amount: '1', reversed: false }] },
      ['صرف الرواتب', 'عكس الصرف'],
    ],
    ['pending', { ...RUN, status: 'pending_approval' }, []],
    ['reversed', { ...RUN, status: 'reversed' }, []],
  ])('offers only what a %s run allows, and nothing to a viewer', async (_, run, shown) => {
    const all = ['ترحيل', 'حذف المسودة', 'إعادة الحساب', 'صرف الرواتب', 'عكس المسير', 'عكس الصرف'];
    await open(run);
    for (const name of all) {
      expect([name, screen.queryByRole('button', { name }) !== null]).toEqual([
        name,
        shown.includes(name),
      ]);
    }
    cleanup();
    only('payroll.runs.view');
    await open(run);
    for (const name of all) noButton(name);
    fireEvent.click(button('سارة'));
    noButton('حفظ وإعادة الحساب');
    noButton('إزالة من المسير');
  });

  it.each([
    [{ status: 'posted', number: 'PR-1' }, 'رُحّل المسير برقم PR-1.'],
    [{ status: 'pending_approval' }, 'أُرسل المسير للموافقة، ويُرحّل عند اعتماده.'],
  ])('says what posting did: %#', async (answer, message) => {
    replies['POST /v1/payroll/runs/r1/post'] = ok(answer);
    await open();
    fireEvent.click(button('ترحيل'));
    fireEvent.click(inDialog('ترحيل'));
    expect(await screen.findByText(message)).toBeTruthy();
  });

  it('pays only the chosen people', async () => {
    replies['POST /v1/payroll/runs/r1/payments'] = ok({ id: 'p1' }, 201);
    await open(POSTED);
    fireEvent.click(button('صرف الرواتب'));
    await screen.findByRole('option', { name: 'a حساب a' });
    type('من حساب', 'a');
    type('تاريخ الصرف', '2027-02-01');
    fireEvent.click(screen.getByRole('checkbox', { name: 'خالد' }));
    fireEvent.click(button('صرف 4,000.00 SAR'));
    await waitFor(() =>
      expect(sent('POST', '/v1/payroll/runs/r1/payments')).toEqual([
        { date: '2027-02-01', accountId: 'a', slipIds: ['s1'] },
      ]),
    );
  });

  const edit = async (run: object, title?: string) => {
    replies['PATCH /v1/payroll/runs/r1/slips/s1'] = ok({ id: 's1' });
    await open(run, title);
    fireEvent.click(button('سارة'));
  };
  const saved = async () => {
    fireEvent.click(button('حفظ وإعادة الحساب'));
    await waitFor(() => expect(sent('PATCH', '/v1/payroll/runs/r1/slips/s1')).toHaveLength(1));
    return sent('PATCH', '/v1/payroll/runs/r1/slips/s1')[0] as Record<string, unknown>;
  };

  it('a monthly slip has no settlement figures, and outside Egypt no night hours', async () => {
    await edit({
      ...RUN,
      slips: [slip('s1', 'سارة', { warnings: ['DEDUCTIONS_OVER_HALF'] })],
    });
    expect(screen.getByText(/الجزاءات والسلف أكثر من نصف الأجر/)).toBeTruthy();
    expect(screen.queryByLabelText('ساعات إضافية ليلية')).toBeNull();
    expect(screen.queryByLabelText(/مكافأة نهاية الخدمة/)).toBeNull();
    type('أيام الغياب بدون أجر', '٢');
    const body = await saved();
    expect(body).toMatchObject({ absenceDays: '2', bonus: '0', insuranceDue: null });
    expect(body).not.toHaveProperty('endOfService');
    expect(body).not.toHaveProperty('leaveDays');
  });

  it('an empty settlement figure is null, not zero, and Egypt has night hours', async () => {
    access({}, 'EG');
    const run = {
      ...RUN,
      kind: 'settlement',
      slips: [slip('s1', 'سارة', { endOfService: '100', leaveDays: '3' })],
    };
    await edit(run, 'تصفية نهائية: سارة');
    type('ساعات إضافية ليلية', '3');
    type(/مكافأة نهاية الخدمة/, '');
    type('أيام إجازة تُصرف نقدًا', '');
    expect(await saved()).toMatchObject({
      nightHours: '3',
      endOfService: null,
      leaveDays: null,
    });
  });

  it('names the month in the way of a reversal', async () => {
    replies['POST /v1/payroll/runs/r1/reverse'] = {
      status: 409,
      body: { code: 'LATER_PAYROLL', month: '2027-02' },
    };
    await open(POSTED);
    fireEvent.click(button('عكس المسير'));
    type('سبب العكس', 'خطأ');
    fireEvent.click(button('تأكيد العكس'));
    expect((await screen.findByRole('alert')).textContent).toContain('الشهر: 02/2027.');
  });
});

describe('payroll settings', () => {
  const settings = (country: string) => ({
    saved: false,
    country,
    salaryExpenseId: 'x',
    insuranceExpenseId: 'x',
    endOfServiceExpenseId: 'x',
    salariesPayableId: 'l',
    insurancePayableId: 'l',
    taxPayableId: null,
    advancesId: 'a',
  });

  it.each(['SA', 'EG'])('asks for the tax account only in Egypt (%s)', async (country) => {
    access({}, country);
    replies['GET /v1/payroll/settings'] = ok(settings(country));
    replies['PUT /v1/payroll/settings'] = ok({});
    mount(<PayrollSettingsPage />);
    await screen.findByRole('heading', { name: 'حسابات الرواتب' });
    const tax = screen.queryByLabelText('ضريبة مرتبات مستحقة');
    expect(tax !== null).toBe(country === 'EG');
    if (tax) {
      expect(button('حفظ').disabled).toBe(true);
      fireEvent.change(tax, { target: { value: 'l' } });
    }
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(sent('PUT', '/v1/payroll/settings')).toHaveLength(1));
    expect(sent('PUT', '/v1/payroll/settings')[0]).toMatchObject({
      taxPayableId: country === 'EG' ? 'l' : null,
      advancesId: 'a',
    });
  });
});

describe('what a person earns', () => {
  it.each([
    ['SA', ['', 'sa_old', 'sa_new', 'sa_expat', 'none']],
    ['EG', ['', 'eg', 'none']],
  ])('offers the insurance of %s', async (country, schemes) => {
    access({}, country);
    mount(<EmployeePayPage />);
    await press('تعديل');
    const select = screen.getByLabelText<HTMLSelectElement>('التأمينات الاجتماعية');
    expect([...select.options].map((o) => o.value)).toEqual(schemes);
  });

  it('refuses an advance installment above the amount', async () => {
    replies['POST /v1/payroll/employees/e1/loans'] = ok({ id: 'n1' }, 201);
    mount(<EmployeePayPage />);
    await press('سلفة جديدة');
    await screen.findByRole('option', { name: 'a حساب a' });
    type('من حساب', 'a');
    type('المبلغ (SAR)', '1000');
    type('القسط الشهري (SAR)', '1000.01');
    expect(button('صرف السلفة').disabled).toBe(true);
    type('القسط الشهري (SAR)', '1000');
    expect(button('صرف السلفة').disabled).toBe(false);
  });
});

it('the tenth group of a full menu answers Alt+0, and the ones after it have no digit', async () => {
  access({
    modules: MODULES.map((m) => m.key),
    permissions: PERMISSIONS.map((p) => p.key),
  });
  mount(<SectionsNav />);
  await screen.findByRole('navigation', { name: 'التنقل الرئيسي' });
  // The groups arrive with the permissions, after the bar itself.
  await screen.findByRole('button', { name: 'نقطة البيع' });
  act(() => {
    fireEvent.keyDown(document, { key: '0', altKey: true });
  });
  expect(screen.getByRole('heading', { name: 'المحاسبة' })).toBeTruthy();
  expect(screen.getByText('Alt 0')).toBeTruthy();
  // Settings is the last group: not pinned, past the tenth, reached from all sections.
  act(() => {
    window.localStorage.setItem('trova-pins:u1', JSON.stringify(['settings']));
    window.dispatchEvent(new Event('trova:pins-changed'));
  });
  fireEvent.click(screen.getByRole('button', { name: 'الإعدادات' }));
  expect(screen.getByRole('heading', { name: 'الإعدادات' })).toBeTruthy();
  expect(screen.queryByText(/^Alt/)).toBeNull();
  window.localStorage.clear();
});

describe('the bank transfer file', () => {
  it('is a CSV that cannot carry a formula', () => {
    const row = {
      code: 'E1',
      nameAr: '=HYPERLINK("x")',
      nationalId: '+1+1',
      bankName: '@bank',
      iban: 'SA0380000000608010167519',
      basic: '6000',
      housing: '0',
      transport: '0',
      otherEarnings: '0',
      deductions: '0',
      net: '6000',
    };
    const csv = bankCsv({
      number: 'P1',
      month: '2027-01',
      currency: 'SAR',
      total: '6000',
      rows: [row],
      excluded: [],
    });
    expect(csv).toContain(`"'=HYPERLINK(""x"")",'+1+1,'@bank,SA0380000000608010167519,6000`);
  });
});
