import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/blood-bank',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'r1' }),
}));

import BloodRequestPage from '../app/(app)/clinic/blood-bank/requests/[id]/page';
import { BloodPanel } from '../components/clinic/blood-panel';
import { OperationSets } from '../components/clinic/operation-sets';
import { SetLabel } from '../components/clinic/cssd-paper';
import { type SetRow } from '../components/clinic/cssd-data';
import SterilizationPage from '../app/(app)/clinic/sterilization/page';
import { SessionProvider } from '../lib/session';

const UNIT = {
  id: 'u1',
  unitNo: 'BU-1',
  abo: 'O',
  rhPositive: false,
  component: 'packed_red_cells',
  volumeMl: 300,
  collectedOn: '2027-02-01',
  expiresOn: '2027-03-01',
  expired: false,
  place: 'ثلاجة 1',
  status: 'issued',
  screening: 'negative',
};
const ALLOCATION = {
  id: 'a1',
  unit: UNIT,
  compatible: true,
  testedBy: 'فني',
  reservedUntil: null,
  state: 'issued',
  emergency: false,
  issuedAt: '2027-02-10T09:00:00.000Z',
  issuedBy: 'فني',
  collectedBy: 'ممرض',
  returnNote: null,
  returnedBy: null,
  checkedBy: null,
  checkedByMe: false,
  secondBy: null,
  startedAt: null,
  pre: null,
  endedAt: null,
  endedBy: null,
  post: null,
  endNote: null,
  reaction: null,
  incidentId: null,
  billed: false,
};
const REQUEST = {
  id: 'r1',
  number: 'BR-00001',
  at: '2027-02-10T08:00:00.000Z',
  by: 'د. سامي',
  branch: 'الفرع الرئيسي',
  component: 'packed_red_cells',
  units: 1,
  urgency: 'urgent',
  reason: 'نزيف',
  cancelReason: null,
  cancelled: false,
  emergency: null,
  patient: {
    id: 'p',
    name: 'مريض أول',
    fileNo: 'P-00001',
    birthDate: null,
    gender: 'male',
    group: { abo: 'O', rhPositive: true },
  },
  bed: null,
  operation: null,
  emergencyNo: null,
  candidates: [],
  services: [],
  allocations: [ALLOCATION],
};
const SET = {
  id: 's1',
  code: 'LAP-1',
  name: 'طقم المنظار',
  contents: 'ملقط',
  place: null,
  sterileDays: 30,
  isActive: true,
  state: 'sterile',
  sterileUntil: '2027-03-10',
  loadId: 'l1',
  cycle: 4,
  blocked: null,
};

let calls: { method: string; path: string; body: unknown }[];
let permissions: string[];
let sector: string;
let request: object;
let missing: boolean;
let broken: boolean;
let sets: object[];
beforeEach(() => {
  calls = [];
  permissions = ['clinic.records.view', 'clinic.nursing.write'];
  sector = 'hospital';
  request = REQUEST;
  missing = false;
  broken = false;
  sets = [SET, { ...SET, id: 's3', code: 'OLD-3', blocked: 'STERILITY_EXPIRED' }];
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      const sent = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body: sent });
      const url = path.split('?')[0]!;
      if (missing && url.startsWith('/v1/clinic/')) return new Response('{}', { status: 404 });
      if (broken && url.startsWith('/v1/clinic/')) return new Response('{}', { status: 500 });
      const body =
        url === '/v1/me'
          ? {
              user: { id: 'u1', email: 'a@b.co', emailVerifiedAt: 'x', mfaEnabled: true },
              companies: [],
              activeCompanyId: 'c1',
            }
          : url === '/v1/me/access'
            ? {
                access: {
                  company: { legalName: 'Co', countryCode: 'SA', baseCurrency: 'SAR', sector },
                  isOwner: false,
                  permissions,
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : method !== 'GET'
              ? { ok: true }
              : url === '/v1/clinic/blood/requests/r1'
                ? request
                : url === '/v1/clinic/patients/p/blood'
                  ? {
                      name: 'مريض أول',
                      fileNo: 'P-00001',
                      groups: [
                        {
                          abo: 'AB',
                          rhPositive: false,
                          note: null,
                          by: 'فني',
                          at: '2027-02-09T08:00:00.000Z',
                        },
                      ],
                      requests: [],
                      branches: [],
                      links: { admissions: [], operations: [], emergencies: [] },
                    }
                  : url === '/v1/clinic/operations/op/sets'
                    ? [
                        {
                          id: 'x1',
                          setId: 's2',
                          set: 'GEN-2',
                          name: 'طقم عام',
                          cycle: 3,
                          failed: true,
                          open: true,
                          usedAt: null,
                          returnedUnused: false,
                          problem: 'LOAD_FAILED',
                        },
                      ]
                    : url === '/v1/clinic/cssd/sets'
                      ? sets
                      : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (page: React.ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {page}
    </SessionProvider>,
  );
const posts = () => calls.filter((c) => c.method === 'POST');

describe('transfusion at the bedside', () => {
  it('sends the first check only once every item and the vital signs are in', async () => {
    show(<BloodRequestPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'التحقق الأول' }));
    // The nurse does not work the blood bank.
    expect(screen.queryByRole('button', { name: 'إرجاع' })).toBeNull();
    const dialog = within(screen.getByRole('dialog'));
    const save = dialog.getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
    for (const box of dialog.getAllByRole('checkbox')) fireEvent.click(box);
    expect(save.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('الحرارة'), { target: { value: '37' } });
    fireEvent.change(dialog.getByLabelText('النبض'), { target: { value: '80' } });
    fireEvent.change(dialog.getByLabelText('ضغط الدم (مثل 120/80)'), {
      target: { value: '120/80' },
    });
    fireEvent.click(save);
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.path).toBe('/v1/clinic/blood/allocations/a1/check');
  });

  it('does not offer the second check to the person who made the first', async () => {
    request = {
      ...REQUEST,
      allocations: [{ ...ALLOCATION, checkedBy: 'أنا', checkedByMe: true }],
    };
    show(<BloodRequestPage />);
    expect(await screen.findByText(/بانتظار الشخص الثاني/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'التحقق الثاني وبدء النقل' })).toBeNull();
  });
});

describe('patient file', () => {
  it('shows the verified group, and a doctor may ask for blood', async () => {
    permissions = ['clinic.records.view', 'clinic.records.write'];
    show(<BloodPanel patientId="p" />);
    expect(await screen.findByText('AB-')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'طلب نقل دم' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'تأكيد الفصيلة' })).toBeNull();
  });

  it('stays out of the way in a clinic, and on a server without the blood bank', async () => {
    sector = 'clinic';
    const first = show(<BloodPanel patientId="p" />);
    await waitFor(() => expect(screen.queryByText('loading')).toBeNull());
    expect(first.container.textContent).toBe('');
    expect(calls.some((c) => c.path.includes('/blood'))).toBe(false);
    cleanup();
    sector = 'hospital';
    missing = true;
    const second = show(<BloodPanel patientId="p" />);
    await waitFor(() => expect(calls.some((c) => c.path.includes('/blood'))).toBe(true));
    expect(second.container.textContent).toBe('');
  });
});

describe('sets of an operation', () => {
  it('flags a failed cycle and offers only sets that may be given out', async () => {
    permissions = ['clinic.sterilization.manage'];
    show(<OperationSets operationId="op" live />);
    expect(await screen.findByText('دورة تعقيمه فاشلة: لا يُفتح')).toBeTruthy();
    const pick = screen.getByLabelText('إضافة طقم معقّم');
    await waitFor(() => expect(within(pick).getAllByRole('option')).toHaveLength(2));
    fireEvent.change(pick, { target: { value: 's1' } });
    await waitFor(() =>
      expect(posts()).toEqual([
        { method: 'POST', path: '/v1/clinic/cssd/sets/s1/issue', body: { operationId: 'op' } },
      ]),
    );
  });
});

describe('a failure that is not «no such route»', () => {
  it('is said on the patient file and the operation page, with a way to try again', async () => {
    broken = true;
    permissions = ['clinic.records.view', 'clinic.sterilization.manage'];
    show(<BloodPanel patientId="p" />);
    const retry = await screen.findByRole('button', { name: 'إعادة المحاولة' });
    broken = false;
    fireEvent.click(retry);
    expect(await screen.findByText('AB-')).toBeTruthy();
    cleanup();
    broken = true;
    show(<OperationSets operationId="op" live />);
    expect(await screen.findByRole('button', { name: 'إعادة المحاولة' })).toBeTruthy();
    expect(screen.queryByText('لم تُضف أطقم لهذه العملية.')).toBeNull();
  });
});

describe('a set that is out on a ward', () => {
  it('is closed from the sterilization page', async () => {
    permissions = ['clinic.sterilization.manage'];
    sets = [
      { ...SET, state: 'issued', use: { id: 'x9', ward: 'قسم 3', patient: null, fileNo: null } },
    ];
    show(<SterilizationPage />);
    expect(await screen.findByText('قسم 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'أُعيد دون فتح' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'فُتح واستُخدم' }));
    await waitFor(() =>
      expect(posts()).toEqual([{ method: 'POST', path: '/v1/clinic/cssd/uses/x9/used', body: {} }]),
    );
  });

  it('records a recalled one as opened only after a second step', async () => {
    permissions = ['clinic.sterilization.manage'];
    sets = [
      {
        ...SET,
        state: 'issued',
        blocked: 'LOAD_FAILED',
        use: { id: 'x9', ward: 'قسم 3', patient: null, fileNo: null },
      },
    ];
    show(<SterilizationPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'فُتح فعلًا رغم السحب' }));
    expect(posts()).toEqual([]);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(posts()[0]!.body).toEqual({ exposure: true }));
  });
});

describe('the set label', () => {
  it('says sterile only for a set on the shelf that nothing blocks', async () => {
    const label = async (patch: Partial<SetRow>) => {
      render(<SetLabel set={{ ...(SET as SetRow), ...patch }} />);
      await waitFor(() => expect(document.body.querySelector('.lbl')).toBeTruthy());
      const text = document.body.querySelector('.lbl')!.textContent!;
      cleanup();
      return text;
    };
    expect(await label({})).toContain('معقّم، صالح حتى');
    for (const state of ['issued', 'used', 'dirty'] as const) {
      expect(await label({ state })).not.toContain('معقّم،');
    }
    const failed = await label({ state: 'issued', blocked: 'LOAD_FAILED' });
    expect(failed).toContain('دورة تعقيمه فاشلة');
    expect(failed).not.toContain('معقّم،');
  });
});

describe('before a result is confirmed', () => {
  it('asks again before «متوافقة», naming the patient and both groups', async () => {
    permissions = ['clinic.records.view', 'clinic.blood.manage'];
    request = {
      ...REQUEST,
      allocations: [{ ...ALLOCATION, compatible: null, emergency: true }],
    };
    show(<BloodRequestPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'متوافقة' }));
    expect(screen.getByText('التوافق معلّق')).toBeTruthy();
    expect(posts()).toEqual([]);
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('مريض أول')).toBeTruthy();
    expect(dialog.getByText('O+')).toBeTruthy();
    expect(dialog.getByText('O-')).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(posts()[0]!.body).toEqual({ unitId: 'u1', compatible: true }));
  });

  it('shows the patient and both groups at the bedside', async () => {
    show(<BloodRequestPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'التحقق الأول' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('مريض أول')).toBeTruthy();
    expect(dialog.getByText('O+')).toBeTruthy();
    expect(dialog.getByText('O-')).toBeTruthy();
  });
});
