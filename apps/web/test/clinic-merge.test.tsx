import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = vi.fn();
vi.mock('../lib/api', async (actual) => ({
  ...(await actual<typeof import('../lib/api')>()),
  api: (...args: unknown[]) => api(...args),
}));
vi.mock('../components/clinic/data', async (actual) => ({
  ...(await actual<typeof import('../components/clinic/data')>()),
  useClinicAccess: () => ({ may: () => false }),
}));
vi.mock('../lib/session', () => ({
  useSession: () => ({ access: { companyId: 'c1' } }),
}));

import { MergeDialog } from '../components/clinic/merge-dialog';
import { PatientDialog } from '../components/clinic/patient-dialog';
import type { Patient } from '../components/clinic/data';
import type { MergePreview, MergeSide } from '../components/clinic/merge-data';
import { ApiError } from '../lib/api';

const side = (fileNo: string, extra: Partial<MergeSide> = {}): MergeSide => ({
  id: fileNo,
  fileNo,
  name: 'Sara',
  phone: null,
  nationalId: null,
  birthDate: null,
  gender: null,
  address: null,
  emergencyContact: null,
  bloodGroup: null,
  insurance: null,
  verifiedGroup: null,
  counts: { bookings: 0 },
  ...extra,
});
const preview: MergePreview = {
  kept: side('P-1', { gender: 'female', phone: '0501' }),
  merged: side('P-2', { gender: 'male', counts: { bookings: 3 } }),
  choose: ['gender'],
  confirm: ['gender'],
  combined: { allergies: 'Egg', chronic: null, medicalNotes: null },
  blocks: [],
  warnings: [],
  version: 'v'.repeat(64),
};
const patient = { id: 'P-1', fileNo: 'P-1', name: 'Sara' };
const suggestion = {
  id: 'P-2',
  fileNo: 'P-2',
  name: 'Sara',
  phone: null,
  birthDate: null,
  reasons: ['phone'],
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const serve = (seen: MergePreview, merge: () => unknown = () => ({ id: 'P-1', moved: {} })) =>
  api.mockImplementation(async (path: string, init?: { method: string }) => {
    if (path.endsWith('/duplicates')) return [suggestion];
    if (path.includes('/merge-preview')) return seen;
    if (init?.method === 'POST') return merge();
    return { rows: [] };
  });

async function open(seen: MergePreview, merge?: () => unknown) {
  serve(seen, merge);
  const onMerged = vi.fn();
  render(<MergeDialog patient={patient} onClose={() => {}} onMerged={onMerged} />);
  fireEvent.click(await screen.findByRole('button', { name: /P-2/ }));
  await screen.findByRole('button', { name: 'دمج الملفين' });
  await screen.findByText('يُجمع من الملفين دون حذف');
  return onMerged;
}

const fill = () => {
  fireEvent.click(screen.getByLabelText(/أنثى/));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText('سبب الدمج'), { target: { value: 'Twice' } });
  fireEvent.change(screen.getByLabelText(/اكتب رقم الملف الباقي/), { target: { value: 'p-1' } });
};
const disabled = () => (button('دمج الملفين') as HTMLButtonElement).disabled;

afterEach(() => {
  cleanup();
  api.mockReset();
});

describe('merging a duplicate file', () => {
  it('asks for every difference, the reason and the file number before it merges', async () => {
    const onMerged = await open(preview);
    expect(screen.getByText('لا يمكن التراجع عن الدمج.')).toBeTruthy();
    expect(screen.getByText('المواعيد: 3')).toBeTruthy();
    expect(screen.getByText('Egg')).toBeTruthy();
    expect(disabled()).toBe(true);
    fill();
    fireEvent.change(screen.getByLabelText(/اكتب رقم الملف الباقي/), { target: { value: 'P-2' } });
    expect(disabled()).toBe(true);
    fireEvent.change(screen.getByLabelText(/اكتب رقم الملف الباقي/), { target: { value: 'P-1' } });
    expect(disabled()).toBe(false);
    fireEvent.click(button('دمج الملفين'));
    await waitFor(() => expect(onMerged).toHaveBeenCalled());
    expect(api.mock.calls.find((c) => c[1]?.method === 'POST')![1].body).toEqual({
      fromId: 'P-2',
      reason: 'Twice',
      fileNo: 'P-1',
      version: preview.version,
      choices: { gender: 'kept' },
      confirm: ['gender'],
    });
  });

  it('says what blocks the merge and offers no way past it', async () => {
    await open({ ...preview, blocks: [{ code: 'MERGE_BLOOD_GROUP', detail: 'A+ / B+' }] });
    expect(screen.getByText(/فصيلتا الدم المؤكدتان/)).toBeTruthy();
    expect(screen.getByText('A+ / B+')).toBeTruthy();
    expect(screen.queryByLabelText('سبب الدمج')).toBeNull();
    expect(disabled()).toBe(true);
  });

  it('asks twice when the written group contradicts the confirmed one', async () => {
    await open({
      ...preview,
      choose: [],
      confirm: [],
      kept: side('P-1', { bloodGroup: 'B+', verifiedGroup: 'A+' }),
    });
    expect(screen.getByRole('checkbox')).toBeTruthy();
  });

  it('compares again when a file changed meanwhile', async () => {
    const onMerged = await open(preview, () => {
      throw new ApiError(409, 'MERGE_PREVIEW_OUTDATED');
    });
    fill();
    fireEvent.click(button('دمج الملفين'));
    await screen.findByText(/تغيّر أحد الملفين بعد المقارنة/);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
    expect(onMerged).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(api.mock.calls.filter((c) => c[0].includes('/merge-preview'))).toHaveLength(2),
    );
  });
});

describe('the insurance warning', () => {
  it('is shown when the server raises it', async () => {
    await open({ ...preview, warnings: ['MERGE_INSURER_UNBILLED'] });
    expect(screen.getByText(/التأمين مختلف بين الملفين/)).toBeTruthy();
  });
});

describe('editing a file that changed meanwhile', () => {
  it('sends the version it was opened with, says so and asks for a new reading', async () => {
    api.mockImplementation(async (_path: string, init?: { method: string }) => {
      if (init?.method === 'PATCH') throw new ApiError(409, 'PATIENT_CHANGED');
      return [];
    });
    const file = { id: 'P-1', name: 'Sara', updatedAt: '2026-01-01T00:00:00.000Z' } as Patient;
    const onStale = vi.fn();
    const onSaved = vi.fn();
    const dialog = (p: Patient) => (
      <PatientDialog patient={p} onClose={() => {}} onSaved={onSaved} onStale={onStale} />
    );
    const view = render(dialog(file));
    // The page read the file again while the dialog stayed open with the old values.
    view.rerender(dialog({ ...file, updatedAt: '2026-02-01T00:00:00.000Z' }));
    fireEvent.change(screen.getByLabelText('العنوان'), { target: { value: 'Street' } });
    fireEvent.click(button('حفظ'));
    await screen.findByText(/تغيّر ملف المريض/);
    expect(api).toHaveBeenCalledWith('/v1/clinic/patients/P-1', {
      method: 'PATCH',
      body: { address: 'Street', expectedUpdatedAt: '2026-01-01T00:00:00.000Z' },
    });
    expect(onStale).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
