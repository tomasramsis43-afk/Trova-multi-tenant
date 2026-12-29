import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic/emergency',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

import EmergencyPage from '../app/(app)/clinic/emergency/page';
import {
  arrange,
  countOf,
  levelCounts,
  overdue,
  waited,
} from '../components/clinic/emergency-board';
import type { Emergency } from '../components/clinic/data';
import { SessionProvider } from '../lib/session';

const NOW = Date.parse('2027-02-03T10:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const row = (id: string, patch: Partial<Emergency>): Emergency => ({
  id,
  caseNo: 1,
  status: 'waiting',
  outcome: null,
  arrival: 'walk_in',
  level: null,
  complaint: null,
  createdAt: ago(10),
  treatedAt: null,
  closedAt: null,
  triagedAt: null,
  vitals: null,
  patient: {
    id: `p-${id}`,
    fileNo: 'P-00001',
    name: `مريض ${id}`,
    gender: null,
    birthDate: null,
    phone: null,
    hasAllergy: null,
  },
  doctor: null,
  mine: false,
  bookingId: null,
  feePaid: false,
  feeDue: false,
  testsDue: false,
  ...patch,
});

const ROWS = [
  row('done', { status: 'closed', outcome: 'discharged', feeDue: true, level: 1 }),
  row('doctor', { status: 'treating', level: 1, mine: true, bookingId: 'b1', treatedAt: ago(5) }),
  row('mild', { level: 4, createdAt: ago(90) }),
  row('new', {}),
  row('urgent', { level: 3, createdAt: ago(20) }),
  row('grave', { level: 2, createdAt: ago(16) }),
];

describe('emergency board', () => {
  it('orders the waiting by level with the unassessed after level 2', () => {
    expect(arrange(ROWS, 'all').map((r) => r.id)).toEqual([
      'grave',
      'new',
      'urgent',
      'mild',
      'doctor',
      'done',
    ]);
  });

  it('marks who waited past the target of their level, and filters', () => {
    expect(ROWS.filter((r) => overdue(r, NOW)).map((r) => r.id)).toEqual(['mild', 'grave']);
    // A treated case stopped waiting when a doctor took it.
    expect(waited(ROWS[1]!, NOW)).toBe(5);
    expect(overdue(row('now', { level: 1, createdAt: ago(0) }), NOW)).toBe(false);
    expect(overdue(row('late', { level: 1, createdAt: ago(1) }), NOW)).toBe(true);
    expect(
      (['untriaged', 'waiting', 'treating', 'mine', 'due'] as const).map((f) => countOf(ROWS, f)),
    ).toEqual([1, 4, 1, 1, 1]);
    // Closed cases are not counted in the department.
    expect(levelCounts(ROWS)).toEqual({ 1: 1, 2: 1, 3: 1, 4: 1, 5: 0 });
  });
});

let calls: { method: string; path: string; body: unknown }[];
beforeEach(() => {
  calls = [];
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
                  permissions: ['clinic.emergency.manage', 'clinic.nursing.write'],
                  modules: ['clinic'],
                  subscription: { status: 'active', writable: true, trialEndsAt: null },
                },
              }
            : path === '/v1/clinic/emergencies?scope=open'
              ? [row('a', { level: 2, createdAt: new Date(Date.now() - 3_600_000).toISOString() })]
              : path === '/v1/clinic/emergencies/a'
                ? { ...row('a', { level: 2 }), triages: [] }
                : { ok: true };
      return new Response(JSON.stringify(body), { status: 200 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('emergency page', () => {
  it('shows the level in words, the overdue mark, and saves a triage', async () => {
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <EmergencyPage />
      </SessionProvider>,
    );
    expect(await screen.findByText('مريض a')).toBeTruthy();
    expect(screen.getByText('تجاوز المستهدف')).toBeTruthy();
    expect(screen.getByText('2 · حرجة')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'فرز' }));
    fireEvent.click(await screen.findByRole('button', { name: '1 · إنعاش' }));
    fireEvent.change(screen.getByLabelText('النبض'), { target: { value: '١٤٠' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toEqual({
        method: 'POST',
        path: '/v1/clinic/emergencies/a/triage',
        body: { level: 1, pulse: 140 },
      }),
    );
  });
});
