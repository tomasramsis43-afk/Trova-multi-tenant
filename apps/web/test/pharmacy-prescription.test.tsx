import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ClinicVisitPage from '../app/(app)/clinic/visits/[id]/page';
import { Prescription } from '../components/pharmacy/prescription';
import { ApiError } from '../lib/api';

const api = vi.fn();
vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  api: (...args: unknown[]) => api(...args),
}));
let modules = ['clinic', 'pharmacy'];
vi.mock('../lib/session', () => ({
  useSession: () => ({
    access: {
      companyId: 'c',
      modules,
      permissions: ['clinic.records.view', 'clinic.records.write', 'sales.invoices.view'],
      company: { sector: 'hospital', baseCurrency: 'SAR', countryCode: 'SA' },
      subscription: { writable: true },
    },
  }),
}));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'ap1' }) }));
vi.mock('../components/clinic/visit-orders', () => ({ VisitOrders: () => null }));
vi.mock('../components/clinic/services-panel', () => ({ ServicesPanel: () => null }));

afterEach(() => {
  cleanup();
  api.mockReset();
  modules = ['clinic', 'pharmacy'];
});

const visit = (lines: object[]) => ({
  appointment: { id: 'ap1', date: '2026-12-29', status: 'in_room', reason: null, doctor: 'د' },
  patient: {
    id: 'p1',
    fileNo: 'P-1',
    name: 'مريض',
    birthDate: null,
    gender: null,
    allergies: 'بنسلين',
    chronic: null,
  },
  visit: lines.length ? { updatedAt: 'u1', lines, followUpDate: null } : null,
});

const puts = () => api.mock.calls.filter(([, o]) => o?.method === 'PUT').map(([, o]) => o.body);

describe('the doctor writing a prescription', () => {
  it('suggests medicines, asks before an allergy and keeps the ids of saved lines', async () => {
    let saves = 0;
    api.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.includes('/drugs?')) {
        return [{ itemId: 'm1', name: 'أموكسيل', ingredient: 'Amoxicillin', qty: '6.0000' }];
      }
      if (init?.method === 'PUT') {
        saves += 1;
        if (saves === 1) {
          throw new ApiError(409, 'ALLERGY_WARNING', {
            line: 0,
            drug: 'أموكسيل',
            allergies: 'بنسلين',
          });
        }
        return { updatedAt: `u${saves}`, lines: ['L1'] };
      }
      return visit([]);
    });
    render(<ClinicVisitPage />);
    const drug = await screen.findByLabelText('الدواء');
    fireEvent.change(drug, { target: { value: 'أمو' } });
    fireEvent.click(await screen.findByRole('button', { name: /أموكسيل/ }, { timeout: 2000 }));
    screen.getByText('من الصيدلية');
    fireEvent.change(screen.getByLabelText('الكمية'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ الكشف' }));
    fireEvent.click(await screen.findByRole('button', { name: 'كتابة الدواء رغم الحساسية' }));
    await screen.findByText('تم الحفظ');
    expect(puts()[1].lines).toMatchObject([
      { drug: 'أموكسيل', itemId: 'm1', qty: '2', allergyAck: true },
    ]);
    screen.getByText('لم تُصرف');

    fireEvent.click(screen.getByRole('button', { name: 'حفظ الكشف' }));
    await waitFor(() => expect(puts()).toHaveLength(3));
    expect(puts()[2]).toMatchObject({ updatedAt: 'u2', lines: [{ id: 'L1' }] });

    // Typing another name drops the link and the accepted warning.
    fireEvent.change(screen.getByLabelText('الدواء'), { target: { value: 'باراسيتامول' } });
    expect(screen.queryByText('من الصيدلية')).toBeNull();
  });

  it('leaves a dispensed line read-only', async () => {
    api.mockImplementation(async () =>
      visit([{ id: 'L1', drug: 'أموكسيل', itemId: 'm1', qty: '4.0000', state: 'partial' }]),
    );
    render(<ClinicVisitPage />);
    const drug = (await screen.findByLabelText('الدواء')) as HTMLInputElement;
    expect(drug.disabled).toBe(true);
    screen.getByText('صُرف جزء منها');
    expect(screen.queryByRole('button', { name: 'إلغاء الربط' })).toBeNull();
  });

  it('is as before without the pharmacy app', async () => {
    modules = ['clinic'];
    api.mockImplementation(async () => visit([]));
    render(<ClinicVisitPage />);
    fireEvent.change(await screen.findByLabelText('الدواء'), { target: { value: 'أموكس' } });
    expect(screen.queryByLabelText('الكمية')).toBeNull();
    await new Promise((r) => setTimeout(r, 400));
    expect(api.mock.calls.some(([path]) => String(path).includes('/drugs?'))).toBe(false);
  });
});

describe('dispensing a prescription', () => {
  const detail = {
    date: '2026-12-29',
    doctor: 'د',
    patient: {
      name: 'مريض',
      fileNo: 'P-1',
      phone: null,
      birthDate: '2000-01-01',
      gender: null,
      allergies: 'بنسلين',
      chronic: null,
      weight: 70,
    },
    policy: { insurer: 'تأمين', copayPercent: 20, valid: false, expired: true },
    lines: [
      {
        lineId: 'L1',
        drug: 'أموكسيل',
        dose: null,
        frequency: null,
        duration: null,
        note: null,
        qty: '4.0000',
        state: 'partial',
        dispensed: '1',
        remaining: '3',
        itemId: 'm1',
        allergyHit: true,
        options: [
          {
            itemId: 'm1',
            name: 'أموكسيل',
            strength: null,
            form: null,
            qty: '9',
            sellable: true,
            allergyHit: true,
          },
        ],
      },
    ],
    dispenses: [],
    warehouseId: 'w1',
    warehouses: [
      { id: 'w1', nameAr: 'الرئيسي', accounts: [{ id: 'a1', code: '1101', nameAr: 'الصندوق' }] },
    ],
  };

  it('asks for the allergy to be checked, then sells what was quoted', async () => {
    api.mockImplementation(async (path: string) => {
      if (path.endsWith('/quote')) {
        return {
          lines: [{ itemId: 'm1', name: 'أموكسيل', qty: '3', lotCode: 'G1', amount: '345' }],
          total: '345',
          patientShare: '345',
          insurerShare: '0',
        };
      }
      if (path.endsWith('/dispense')) return { invoiceId: 'i9', number: 'INV-9' };
      return detail;
    });
    render(<Prescription visitId="v1" onBack={() => undefined} />);
    const price = (await screen.findByRole('button', {
      name: 'احسب الإجمالي',
    })) as HTMLButtonElement;
    expect(price.disabled).toBe(true);
    // An expired policy is named and cannot be chosen.
    screen.getByText(/وثيقة التأمين منتهية/);
    expect((screen.getByLabelText('تأمين') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('الكمية المصروفة') as HTMLInputElement).value).toBe('3');
    fireEvent.click(screen.getByLabelText('راجعت الحساسية مع الطبيب أو المريض'));
    fireEvent.click(price);
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد الصرف' }));
    await screen.findByText('تم الصرف بفاتورة INV-9');
    const call = api.mock.calls.find(([path]) => String(path).endsWith('/dispense'))!;
    expect(call[1].body).toMatchObject({
      warehouseId: 'w1',
      insured: false,
      accountId: 'a1',
      total: '345',
      patientShare: '345',
      lines: [{ lineId: 'L1', itemId: 'm1', qty: '3', allergyAck: true }],
      picked: [{ itemId: 'm1', qty: '3', lotCode: 'G1' }],
    });
    expect(screen.getByRole('link', { name: 'عرض الفاتورة' }).getAttribute('href')).toBe(
      '/sales/invoices/i9',
    );
  });
});
