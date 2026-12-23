import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ access: { companyId: 'c1' } }));
vi.mock('../lib/session', () => ({ useSession: () => session }));

import ReportsPage from '../app/(app)/accounting/reports/page';

const BODIES: Record<string, unknown> = {
  '/v1/accounting/accounts': [{ id: 'a1', code: '1101', nameAr: 'الصندوق', isPostable: true }],
  '/v1/accounting/reports/parties?party=customer': [],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('accounting reports tabs', () => {
  it('never draws one report with the answer of another', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string) => {
        // The trial balance answers; the others are still on their way.
        if (path in BODIES) return new Response(JSON.stringify(BODIES[path]));
        if (path.includes('trial-balance')) {
          return new Response(
            JSON.stringify({
              rows: [],
              totals: { opening: '0.00', debit: '0.00', credit: '0.00', closing: '0.00' },
              balanced: true,
              currency: 'SAR',
            }),
          );
        }
        return new Promise<Response>(() => undefined);
      }),
    );
    await act(async () => {
      render(<ReportsPage />);
    });
    for (const name of ['دفتر الأستاذ', 'كشف حساب', 'ميزان المراجعة', 'أعمار الديون']) {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name }));
      });
      expect(screen.getByRole('button', { name }).getAttribute('aria-pressed')).toBe('true');
    }
  });
});
