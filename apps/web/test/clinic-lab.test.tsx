import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/lab',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

import LabPage from '../app/(app)/clinic/lab/page';
import { fromDays, liveFlag, toDays } from '../components/clinic/lab-values';
import { SessionProvider } from '../lib/session';

let calls: { method: string; path: string; body: unknown }[];
let permissions: string[];

const ORDER = {
  id: 'o1',
  name: 'CBC',
  kind: 'lab',
  status: 'requested',
  requestedAt: '2027-01-02T08:00:00.000Z',
  doctor: 'Dr',
  patient: 'سارة',
  fileNo: 'P-00001',
  sampleNo: null,
  sampledAt: null,
  sampleRejected: null,
  result: null,
  resultAt: null,
  verifiedAt: null,
  correctedAt: null,
  critical: false,
};
const DETAIL = {
  ...ORDER,
  patient: { name: 'سارة', fileNo: 'P-00001', gender: 'female', ageDays: 9000 },
  verifiedBy: null,
  criticalSeenAt: null,
  lines: [],
  items: [
    {
      id: 'i1',
      name: 'Hemoglobin',
      unit: 'g/dL',
      kind: 'number',
      normalText: null,
      range: { low: '12', high: '16', criticalLow: '7', criticalHigh: null },
      previous: { value: '13', at: '2026-12-01T00:00:00.000Z' },
    },
  ],
};

beforeEach(() => {
  calls = [];
  permissions = ['clinic.lab.manage'];
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const body =
        path === '/v1/me'
          ? {
              user: { id: 'u1', email: 'a@b.co', emailVerifiedAt: 'x', mfaEnabled: true },
              companies: [],
              activeCompanyId: 'c1',
            }
          : path === '/v1/me/access'
            ? {
                access: {
                  company: { legalName: 'Co', countryCode: 'SA', baseCurrency: 'SAR' },
                  isOwner: false,
                  permissions,
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : path === '/v1/clinic/orders/o1'
              ? DETAIL
              : path.startsWith('/v1/clinic/orders?')
                ? [ORDER]
                : path.startsWith('/v1/attachments/')
                  ? []
                  : { ok: true };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openResult() {
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <LabPage />
    </SessionProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'إدخال النتيجة' }));
  return screen.findByLabelText(/Hemoglobin/);
}

describe('lab screens', () => {
  it('flags while typing and saves a preliminary result without the right to verify', async () => {
    fireEvent.change(await openResult(), { target: { value: '٦' } });
    expect(screen.getByText('منخفض حرج')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'حفظ واعتماد' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'حفظ كنتيجة أولية' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        resultAt: null,
        verify: false,
        lines: [{ itemId: 'i1', value: '6', abnormal: false }],
      }),
    );
  });

  it('offers verification to who may', async () => {
    permissions = ['clinic.lab.manage', 'clinic.lab.verify'];
    await openResult();
    expect(screen.getByRole('button', { name: 'حفظ واعتماد' })).toHaveProperty('disabled', true);
  });

  it('turns ages into days and back, and reads limit values', () => {
    expect([toDays(1, 'year'), toDays(6, 'month'), toDays(3, 'day')]).toEqual([365, 183, 3]);
    expect(fromDays(toDays(18, 'year'))).toEqual({ n: 18, unit: 'year' });
    expect(fromDays(28)).toEqual({ n: 28, unit: 'day' });
    const range = { low: '1', high: '5', criticalLow: null, criticalHigh: '9' };
    expect([liveFlag('>10', range), liveFlag('<0.5', range), liveFlag('x', range)]).toEqual([
      'critical_high',
      'low',
      null,
    ]);
  });
});
