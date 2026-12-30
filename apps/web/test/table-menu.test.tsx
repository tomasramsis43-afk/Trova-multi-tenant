// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TableMenuPage from '../app/menu/page';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const MENU = {
  company: 'مطعم التجربة',
  currency: 'SAR',
  table: '7',
  sections: [
    {
      id: 's1',
      name: 'الأكل',
      items: [
        { itemId: 'i1', name: 'برجر', price: '23', withTax: true, taxRate: '15', groupIds: ['g1'] },
      ],
    },
  ],
  groups: [
    {
      id: 'g1',
      name: 'الإضافات',
      minChoices: 1,
      maxChoices: 1,
      options: [{ id: 'o1', name: 'جبنة', price: '3' }],
    },
  ],
};

it('sends what a guest picked, with the required choice', async () => {
  window.location.hash = 'T'.repeat(32);
  const calls: { path: string; body: unknown; token: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      calls.push({
        path,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        token: (init.headers as Record<string, string>)['x-table-token']!,
      });
      return new Response(
        JSON.stringify(init.method === 'POST' ? { id: 'x', status: 'pending' } : MENU),
        { status: init.method === 'POST' ? 201 : 200 },
      );
    }),
  );
  render(<TableMenuPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'إضافة برجر' }));
  const add = screen.getByRole<HTMLButtonElement>('button', { name: 'أضف إلى الطلب' });
  expect(add.disabled).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /جبنة/ }));
  fireEvent.click(add);
  const mine = screen.getByRole('region', { name: 'طلبك' });
  expect(within(mine).getByText('26.00')).toBeTruthy();
  fireEvent.click(within(mine).getByRole('button', { name: 'إرسال الطلب' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('ينتظر'));
  expect(calls[1]).toMatchObject({
    path: '/v1/public/table-menu/requests',
    token: 'T'.repeat(32),
    body: { lines: [{ itemId: 'i1', qty: 1, optionIds: ['o1'] }] },
  });
});
