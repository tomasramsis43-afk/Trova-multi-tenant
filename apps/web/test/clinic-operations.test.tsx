import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/operations',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'op' }),
}));

import OperationPage from '../app/(app)/clinic/operations/[id]/page';
import OperationsPage from '../app/(app)/clinic/operations/page';
import { operationError } from '../components/clinic/operation-labels';
import { ApiError } from '../lib/api';
import { SessionProvider } from '../lib/session';

const CHECKLIST = {
  sign_in: [
    { key: 'identity', na: false },
    { key: 'site_marked', na: true },
  ],
  time_out: [{ key: 'sterility', na: false }],
  sign_out: [{ key: 'counts', na: true }],
};

const FILE = {
  id: 'op',
  today: '2027-02-10',
  status: 'scheduled',
  name: 'استئصال الزائدة',
  procedureId: 'p1',
  surgeon: { id: 's', name: 'د. سامي' },
  date: '2027-02-10',
  startMinute: 540,
  durationMinutes: 120,
  room: { id: 'r', name: 'غرفة 1' },
  anesthesia: 'general',
  side: 'right',
  urgent: false,
  startedAt: null,
  endedAt: null,
  cancelReason: null,
  report: null,
  findings: null,
  complications: null,
  bloodLossMl: null,
  specimens: null,
  postop: null,
  reportBy: null,
  reportAt: null,
  patient: {
    id: 'p',
    name: 'مريض أول',
    fileNo: 'P-00001',
    allergies: 'بنسلين',
    gender: 'male',
    birthDate: '1980-01-01',
  },
  stay: { id: 'a', status: 'admitted', admittedDay: '2027-02-09', branchId: 'b' },
  bed: 'الباطنة · 1',
  team: [{ role: 'anesthetist', providerId: null, name: 'د. منى' }],
  checklist: CHECKLIST,
  checks: [],
  missing: ['sign_in', 'time_out', 'sign_out'],
};

const card = (medical: object | null) => ({
  id: 'op',
  admissionId: 'a',
  date: '2027-02-10',
  startMinute: 540,
  durationMinutes: 120,
  status: 'scheduled',
  surgeon: 'د. سامي',
  patient: 'مريض أول',
  fileNo: 'P-00001',
  medical,
});

let calls: { method: string; path: string; body: unknown }[];
let permissions: string[];
let medical: object | null;
let file: object;
beforeEach(() => {
  calls = [];
  file = FILE;
  permissions = ['clinic.records.view', 'clinic.nursing.write'];
  medical = { name: 'استئصال الزائدة', anesthesia: 'general', side: 'right', urgent: true };
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      const sent = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, body: sent });
      if (method === 'PUT') {
        file = { ...file, ...sent, reportAt: '2027-02-10T10:00:00.000Z', reportBy: 'x' };
      }
      const url = path.split('?')[0];
      const room = {
        id: 'r',
        name: 'غرفة 1',
        branch: { id: 'b', name: 'الفرع الرئيسي' },
        turnoverMinutes: 30,
        isActive: true,
        outOfServiceNote: null,
      };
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
                  permissions,
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : method !== 'GET'
              ? { ok: true }
              : url === '/v1/clinic/operations/op'
                ? file
                : url === '/v1/clinic/operations'
                  ? {
                      date: '2027-02-10',
                      today: '2027-02-10',
                      rooms: [{ ...room, operations: [card(medical)] }],
                      unassigned: [],
                    }
                  : url === '/v1/clinic/operating-rooms'
                    ? [room]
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

describe('operations board', () => {
  it('lists the rooms of the day and opens a file for who reads medical records', async () => {
    show(<OperationsPage />);
    expect(await screen.findByRole('heading', { name: 'غرفة 1 · الفرع الرئيسي' })).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/clinic/operations/op');
    expect(screen.getByText('عاجلة')).toBeTruthy();
  });

  it('shows the desk the time, surgeon and file only', async () => {
    permissions = ['clinic.inpatient.manage'];
    medical = null;
    show(<OperationsPage />);
    expect(await screen.findByText(/مريض أول/)).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/استئصال/)).toBeNull();
  });
});

describe('operation page', () => {
  it('says why it cannot start yet, and signs a stage item by item', async () => {
    show(<OperationPage />);
    expect(await screen.findByText('الحساسية: بنسلين')).toBeTruthy();
    const start = screen.getByRole('button', { name: 'بدء العملية' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(screen.getByText('وقّع مرحلتي «قبل التخدير» و«الوقفة التأكيدية» أولًا.')).toBeTruthy();
    const stage = within(screen.getByRole('region', { name: /^قبل التخدير/ }));
    const sign = stage.getByRole('button', { name: 'توقيع المرحلة' }) as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    // "Not applicable" is offered for one of the two items only.
    expect(stage.getAllByRole('button', { name: 'لا ينطبق' })).toHaveLength(1);
    fireEvent.click(stage.getAllByRole('button', { name: 'تم' })[0]!);
    fireEvent.click(stage.getByRole('button', { name: 'لا ينطبق' }));
    fireEvent.click(sign);
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        {
          method: 'POST',
          path: '/v1/clinic/operations/op/checks',
          body: { stage: 'sign_in', answers: { identity: 'done', site_marked: 'na' } },
        },
      ]),
    );
    // A nurse signs and starts; the plan is the doctor's.
    expect(screen.queryByRole('button', { name: 'تعديل الموعد' })).toBeNull();
  });
});

describe('the report', () => {
  it('keeps what was saved in the form, so that a second save does not wipe it', async () => {
    permissions = ['clinic.records.view', 'clinic.records.write'];
    file = { ...FILE, status: 'in_progress', startedAt: '2027-02-10T09:00:00.000Z' };
    show(<OperationPage />);
    const box = () => screen.getByRole('textbox', { name: 'تقرير العملية' }) as HTMLTextAreaElement;
    await screen.findByRole('button', { name: 'حفظ التقرير' });
    fireEvent.change(box(), { target: { value: 'تم الاستئصال' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ التقرير' }));
    await screen.findByText(/آخر تعديل/);
    expect(box().value).toBe('تم الاستئصال');
  });
});

describe('a clash', () => {
  it('says when the room is taken, with the times kept in order', () => {
    const text = operationError(
      new ApiError(409, 'ROOM_BUSY', { from: 540, to: 660, date: '2027-02-10' }),
    );
    expect(text).toContain('من \u206809:00\u2069 إلى \u206811:00\u2069');
  });
});
