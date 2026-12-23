import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ access: { companyId: 'c1' } }));
vi.mock('../lib/session', () => ({ useSession: () => session }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('tab=statement'),
}));

import ReportsPage from '../app/(app)/accounting/reports/page';

const answer = (body: unknown) => new Response(JSON.stringify(body));

function server(currencies: string[]) {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      asked.push(path);
      if (path.includes('/accounts')) return answer([]);
      if (path.includes('statement-currencies')) return answer(currencies);
      if (path.includes('/parties')) return answer([{ id: 'p1', code: 'C1', nameAr: 'عميل' }]);
      const usd = path.includes('currency=USD');
      return answer({
        ...(usd ? { currency: 'USD' } : {}),
        opening: '0.00',
        closing: usd ? '6.50' : '24.38',
        lines: [],
      });
    }),
  );
  return asked;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('statement currency', () => {
  it('asks for one currency and names it in the headings', async () => {
    const asked = server(['USD']);
    await act(async () => {
      render(<ReportsPage />);
    });
    expect(screen.queryByText('الرصيد (USD)')).toBeNull();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('العملة'), { target: { value: 'USD' } });
    });
    expect(asked.at(-1)).toContain('partyId=p1');
    expect(asked.at(-1)).toContain('&currency=USD');
    expect(screen.getByText('الرصيد (USD)')).toBeTruthy();
    expect(screen.getByText('6.50')).toBeTruthy();
  });

  it('offers no choice to a party with nothing in another currency', async () => {
    server([]);
    await act(async () => {
      render(<ReportsPage />);
    });
    expect(screen.getByText('الرصيد')).toBeTruthy();
    expect(screen.queryByLabelText('العملة')).toBeNull();
  });
});
