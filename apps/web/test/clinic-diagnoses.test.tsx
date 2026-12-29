import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/visits/v1',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'v1' }),
}));

import VisitPage from '../app/(app)/clinic/visits/[id]/page';
import { diagnosesBody } from '../components/clinic/diagnoses';
import { MedicalReportPaper } from '../components/clinic/medical-report-paper';
import { SessionProvider } from '../lib/session';

const NOTE = {
  updatedAt: '2027-02-10T08:00:00.000Z',
  complaint: 'صداع',
  diagnosis: null,
  notes: null,
  followUpDate: null,
  lines: [],
};

let saved: Record<string, unknown>[];
let visit: object;
beforeEach(() => {
  saved = [];
  visit = NOTE;
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      const url = path.split('?')[0];
      if (method === 'PUT') saved.push(JSON.parse(String(init.body)));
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
                  permissions: ['clinic.records.view', 'clinic.records.write'],
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : method === 'PUT'
              ? { updatedAt: '2027-02-10T09:00:00.000Z', lines: [] }
              : url === '/v1/clinic/appointments/v1/visit'
                ? {
                    appointment: {
                      id: 'v1',
                      date: '2027-02-10',
                      status: 'in_room',
                      reason: null,
                      doctor: 'د. سامي',
                    },
                    patient: {
                      id: 'p',
                      fileNo: 'P-00001',
                      name: 'مريض أول',
                      birthDate: null,
                      gender: null,
                      allergies: null,
                      chronic: null,
                    },
                    visit,
                  }
                : url === '/v1/clinic/diagnosis-codes'
                  ? [{ code: 'I10', nameAr: 'ارتفاع ضغط الدم الأساسي', nameEn: 'HTN', own: false }]
                  : [];
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <VisitPage />
    </SessionProvider>,
  );
const save = () => fireEvent.click(screen.getByRole('button', { name: 'حفظ الكشف' }));

describe('diagnoses on the visit screen', () => {
  it('saves a visit without codes with no diagnoses key at all', async () => {
    show();
    await screen.findByRole('heading', { name: 'مريض أول' });
    save();
    await waitFor(() => expect(saved).toHaveLength(1));
    expect('diagnoses' in saved[0]!).toBe(false);
  });

  it('adds a code and a free word, and sends an emptied list as cleared', async () => {
    show();
    const box = await screen.findByLabelText('إضافة تشخيص (بالرمز أو الاسم)');
    fireEvent.change(box, { target: { value: 'ضغط' } });
    fireEvent.click(await screen.findByRole('button', { name: /ارتفاع ضغط الدم/ }));
    fireEvent.change(box, { target: { value: 'إرهاق' } });
    fireEvent.click(screen.getByRole('button', { name: 'إضافة «إرهاق» دون رمز' }));
    save();
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.diagnoses).toEqual([
      { code: 'I10', name: 'ارتفاع ضغط الدم الأساسي', kind: 'principal', certainty: 'confirmed' },
      { code: null, name: 'إرهاق', kind: 'secondary', certainty: 'confirmed' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'حذف: إرهاق' }));
    fireEvent.click(screen.getByRole('button', { name: 'حذف: ارتفاع ضغط الدم الأساسي' }));
    save();
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]!.diagnoses).toEqual([]);
  });

  it('sends the key only when there is something to keep or remove', () => {
    const one = [{ code: null, name: 'x', kind: 'principal', certainty: 'confirmed' } as const];
    expect(diagnosesBody([], undefined)).toEqual({});
    expect(diagnosesBody([], [])).toEqual({});
    expect(diagnosesBody([], [...one])).toEqual({ diagnoses: [] });
    expect(diagnosesBody([...one], undefined)).toEqual({ diagnoses: one });
  });
});

describe('medical report paper', () => {
  it('leaves out what the file lacks and marks a cancelled one', async () => {
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <MedicalReportPaper
          report={{
            id: 'r',
            number: 7,
            kind: 'medical',
            recipient: 'إلى من يهمه الأمر',
            purpose: null,
            restDays: null,
            restFrom: null,
            cancelled: true,
            cancelReason: 'خطأ',
            body: {
              patient: {
                name: 'مريض أول',
                fileNo: 'P-00001',
                nationalId: null,
                age: null,
                gender: null,
              },
              doctor: { name: 'د. سامي', specialty: null },
              visitDate: '2027-02-10',
              admittedDay: null,
              dischargedDay: null,
              issuedDay: '2027-02-11',
              complaint: null,
              diagnoses: [],
              details: null,
              operations: null,
              condition: null,
              instructions: null,
              medicines: null,
              followUpDate: null,
            },
          }}
        />
      </SessionProvider>,
    );
    await waitFor(() => expect(document.querySelector('.print-portal .a4')).toBeTruthy());
    const paper = document.querySelector('.print-portal')!.textContent!;
    expect(paper).toContain('ملغى');
    expect(paper).toContain('وثيقة طبية سرية');
    for (const absent of ['رقم الهوية', 'العمر', 'التخصص', 'التشخيص', 'الراحة']) {
      expect(paper).not.toContain(absent);
    }
  });
});
