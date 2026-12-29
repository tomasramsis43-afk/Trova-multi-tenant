import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/inpatient/a',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'a' }),
}));

import StayPage from '../app/(app)/clinic/inpatient/[id]/page';
import { DueDoses } from '../components/clinic/due-doses';
import { SessionProvider } from '../lib/session';

const DUE = new Date(Date.now() - 2 * 3_600_000).toISOString();

const STAY = {
  id: 'a',
  status: 'admitted',
  patient: { id: 'p', name: 'مريض أول', fileNo: 'P-00001', allergies: 'بنسلين' },
  doctor: 'د. سامي',
  bed: { id: 'b', name: 'سرير 1' },
  reason: null,
  summary: null,
  admittedDay: '2027-02-10',
  dischargedDay: null,
  watch: { vitals: { at: DUE, score: 7, risk: 'high' }, overdue: 1 },
  supplies: [],
  notes: [],
  operations: [],
};

const ORDER = {
  id: 'o1',
  itemId: null,
  itemName: null,
  drug: 'باراسيتامول',
  dose: '500 مجم',
  route: 'oral',
  kind: 'interval',
  everyHours: 8,
  times: [],
  startAt: DUE,
  endAt: null,
  maxPerDay: null,
  instructions: null,
  reason: null,
  createdAt: DUE,
  by: 'د. سامي',
  stoppedAt: null,
  stoppedBy: null,
  stopReason: null,
};

const VITAL = {
  id: 'v1',
  takenAt: DUE,
  by: 'ممرض',
  bpSystolic: 120,
  bpDiastolic: 80,
  pulse: 88,
  temperature: 37.2,
  oxygen: 98,
  respiration: null,
  pain: null,
  consciousness: null,
  onOxygen: false,
  glucose: null,
  note: null,
  voided: null,
  news2: { score: null, risk: null, reason: 'incomplete' },
};

let calls: { method: string; path: string; body: unknown }[];
beforeEach(() => {
  calls = [];
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      const sent = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body: sent });
      if (method === 'POST' && path.endsWith('/med-orders') && !sent.allergyAck) {
        return new Response(JSON.stringify({ code: 'ALLERGY_WARNING' }), { status: 409 });
      }
      const url = path.split('?')[0];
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
                  company: { legalName: 'Co', countryCode: 'SA', baseCurrency: 'SAR' },
                  isOwner: false,
                  permissions: [
                    'clinic.records.view',
                    'clinic.records.write',
                    'clinic.nursing.write',
                  ],
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : method !== 'GET'
              ? { id: 'new' }
              : url === '/v1/clinic/admissions/a'
                ? STAY
                : url === '/v1/clinic/admissions/a/vitals'
                  ? [VITAL]
                  : url === '/v1/clinic/admissions/a/med-orders'
                    ? [{ ...ORDER, next: null, ended: false }]
                    : url === '/v1/clinic/admissions/a/mar'
                      ? {
                          date: new URLSearchParams(path.split('?')[1]).get('date'),
                          today: '2027-02-10',
                          orders: [
                            {
                              ...ORDER,
                              slots: [
                                { dueAt: DUE, minute: 480, dose: null, voided: [], late: true },
                              ],
                              prn: [],
                              running: false,
                            },
                          ],
                        }
                      : url === '/v1/clinic/inpatient/due-doses'
                        ? [
                            {
                              admissionId: 'a',
                              ward: 'الباطنة',
                              bed: 'سرير 1',
                              patient: 'مريض أول',
                              fileNo: 'P-00001',
                              allergies: null,
                              orderId: 'o1',
                              drug: 'باراسيتامول',
                              dose: '500 مجم',
                              route: 'oral',
                              dueAt: DUE,
                              date: '2027-02-10',
                              minute: 480,
                              late: true,
                            },
                          ]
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
const posted = () => calls.filter((c) => c.method === 'POST');
const dialog = () => within(screen.getByRole('dialog'));

describe('stay page', () => {
  it('keeps the allergy and the watch in view, and records vital signs', async () => {
    show(<StayPage />);
    expect(await screen.findByText('الحساسية: بنسلين')).toBeTruthy();
    expect(screen.getByText('جرعات متأخرة: 1')).toBeTruthy();
    expect(await screen.findByText('القياسات غير مكتملة')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل قراءة' }));
    fireEvent.change(dialog().getByLabelText('النبض'), { target: { value: '٩٠' } });
    fireEvent.click(dialog().getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(posted()).toEqual([
        {
          method: 'POST',
          path: '/v1/clinic/admissions/a/vitals',
          body: { pulse: 90, onOxygen: false },
        },
      ]),
    );
  });

  it('asks again before ordering a drug the patient is allergic to', async () => {
    show(<StayPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'الأدوية' }));
    fireEvent.click(await screen.findByRole('button', { name: 'أمر دواء جديد' }));
    fireEvent.change(dialog().getByLabelText('الدواء'), { target: { value: 'بنسلين' } });
    fireEvent.change(dialog().getByLabelText('الجرعة'), { target: { value: '1 جم' } });
    fireEvent.click(dialog().getByRole('button', { name: 'حفظ' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد الأمر رغم الحساسية' }));
    await waitFor(() => expect(posted()).toHaveLength(2));
    expect(posted()[1]!.body).toMatchObject({
      drug: 'بنسلين',
      kind: 'times',
      times: [540],
      allergyAck: true,
    });
  });

  it('records a due dose from the administration record, with a reason when not given', async () => {
    show(<StayPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'الأدوية' }));
    expect(await screen.findByText('متأخرة')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل' }));
    fireEvent.change(dialog().getByLabelText('ما حدث'), { target: { value: 'refused' } });
    const save = () => dialog().getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(dialog().getByLabelText('السبب'), { target: { value: 'رفض المريض' } });
    fireEvent.click(save());
    await waitFor(() =>
      expect(posted()).toEqual([
        {
          method: 'POST',
          path: '/v1/clinic/med-orders/o1/doses',
          body: { status: 'refused', dueAt: DUE, note: 'رفض المريض' },
        },
      ]),
    );
  });

  it('lists the doses due across the ward', async () => {
    show(<DueDoses canRecord />);
    expect(await screen.findByText('متأخرة')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل' }));
    fireEvent.click(dialog().getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(posted()[0]!.body).toEqual({ status: 'given', dueAt: DUE }));
  });
});
