import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.fn();
vi.mock('../lib/api', async (actual) => ({
  ...(await actual<typeof import('../lib/api')>()),
  api: (...args: unknown[]) => api(...args),
}));
vi.mock('../lib/session', () => ({
  useSession: () => ({
    access: { companyId: 'c1', company: { tradeName: null, legalName: 'Co' } },
  }),
}));
vi.mock('../components/clinic/data', async (actual) => ({
  ...(await actual<typeof import('../components/clinic/data')>()),
  useClinicAccess: () => ({ may: () => true, writable: true }),
}));

import { DoseRecordDialog } from '../components/clinic/dose-record-dialog';
import type { ImmunizationFile, Vaccine } from '../components/clinic/immunization-data';
import { ImmunizationPanel } from '../components/clinic/immunization-panel';
import { ApiError } from '../lib/api';

const record = {
  id: 'r1',
  vaccineId: 'v1',
  vaccine: 'Vac',
  doseNo: 1,
  givenOn: '2026-05-01',
  lotNo: null,
  expiry: null,
  site: null,
  givenBy: 'Nurse',
  here: true,
  outsidePlace: null,
  note: null,
  earlyAck: false,
  expiredAck: false,
  fromStock: false,
  billed: false,
  voided: null,
  history: [],
};
const file: ImmunizationFile = {
  today: '2026-06-01',
  patient: { name: 'P', fileNo: 'P-1', birthDate: '2026-01-01', allergies: null },
  schedule: [],
  records: [record],
};
const vaccines: Vaccine[] = [
  { id: 'v1', name: 'Vac', itemId: 'i1', item: 'Item', isActive: true, doses: [] },
];
const button = (name: string) => screen.getByRole('button', { name });
const sent = (method: string) =>
  api.mock.calls.filter((c) => c[1]?.method === method).map((c) => c[1].body);

afterEach(() => {
  cleanup();
  api.mockReset();
});

describe('immunization panel', () => {
  it('is absent on 404 only; another failure says so and can be retried', async () => {
    api.mockRejectedValue(new ApiError(404, 'NOT_FOUND'));
    const { container, unmount } = render(<ImmunizationPanel patientId="p" />);
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(container.innerHTML).toBe('');
    unmount();
    api.mockReset();
    api.mockRejectedValue(new ApiError(500, 'INTERNAL'));
    render(<ImmunizationPanel patientId="p" />);
    fireEvent.click(await screen.findByRole('button', { name: 'إعادة المحاولة' }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(4));
  });

  it('asks to confirm a correction the server questions', async () => {
    api.mockImplementation(async (path: string, init?: { method: string; body: object }) => {
      if (init?.method === 'PATCH') {
        if (!('earlyAck' in init.body)) throw new ApiError(409, 'VACCINE_TOO_EARLY');
        return {};
      }
      return path.endsWith('/vaccines') ? vaccines : file;
    });
    render(<ImmunizationPanel patientId="p" />);
    fireEvent.click(await screen.findByRole('button', { name: 'تصحيح' }));
    fireEvent.change(screen.getByLabelText('سبب التصحيح'), { target: { value: 'typo' } });
    fireEvent.click(button('حفظ'));
    fireEvent.click(await screen.findByRole('button', { name: 'أؤكد وأحفظ التصحيح' }));
    await waitFor(() => expect(sent('PATCH')).toHaveLength(2));
    expect(sent('PATCH')[1]).toMatchObject({ earlyAck: true });
  });
});

describe('dose dialog', () => {
  it('sends the expiry of an untracked item and forgets a confirmation when the dose changes', async () => {
    api.mockImplementation(async (_path: string, init?: { method: string; body: object }) => {
      if (init?.method === 'POST') throw new ApiError(409, 'VACCINE_TOO_EARLY');
      return {
        fromStock: true,
        tracked: false,
        warehouses: [{ id: 'w', nameAr: 'W' }],
        lots: [],
        visits: [],
        services: [],
      };
    });
    render(
      <DoseRecordDialog
        patientId="p"
        file={file}
        vaccines={vaccines}
        start={{ vaccineId: 'v1', doseNo: 2 }}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    const expiry = await screen.findByLabelText('تاريخ انتهاء الصلاحية');
    await screen.findByLabelText('المستودع');
    fireEvent.change(expiry, { target: { value: '2027-01-01' } });
    fireEvent.change(screen.getByLabelText('من أعطى الجرعة'), { target: { value: 'N' } });
    fireEvent.click(button('حفظ'));
    await screen.findByRole('button', { name: 'أؤكد وأسجل الجرعة' });
    expect(sent('POST')[0]).toMatchObject({ warehouseId: 'w', expiry: '2027-01-01' });
    fireEvent.change(screen.getByLabelText('رقم الجرعة'), { target: { value: '3' } });
    expect(screen.queryByRole('button', { name: 'أؤكد وأسجل الجرعة' })).toBeNull();
  });
});
