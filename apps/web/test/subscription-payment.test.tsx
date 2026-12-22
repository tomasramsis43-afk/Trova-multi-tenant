import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubscriptionPayment } from '../components/subscription-payment';

let calls: { method: string; path: string; body: unknown }[] = [];

function serve(replies: Record<string, unknown>) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const body = replies[`${method} ${path}`];
      return new Response(JSON.stringify(body ?? { code: 'NOT_FOUND' }), {
        status: body ? 200 : 404,
      });
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const PLAN = {
  id: 'p1',
  nameAr: 'المبتدئة',
  currency: 'SAR',
  billingInterval: 'month',
  basePrice: '250.00',
  perUserPrice: '30.00',
  includedUsers: 2,
  minSeats: 2,
  maxSeats: 5,
};

describe('card payment panel', () => {
  it('shows nothing until payment is set up', async () => {
    serve({
      'GET /v1/subscription/checkout': {
        available: false,
        test: false,
        blocked: null,
        plans: [],
        payments: [],
      },
    });
    const { container } = render(<SubscriptionPayment onPaid={() => {}} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(container.innerHTML).toBe('');
  });

  it('shows the price for the users chosen and sends only the plan and the number', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, search: '', assign });
    serve({
      'GET /v1/subscription/checkout': {
        available: true,
        test: true,
        blocked: null,
        plans: [PLAN],
        payments: [],
      },
      'POST /v1/subscription/checkout': { url: 'https://pay.example/x' },
    });
    render(<SubscriptionPayment onPaid={() => {}} />);
    const users = await screen.findByLabelText('عدد المستخدمين');
    fireEvent.change(users, { target: { value: '4' } });
    expect(screen.getByText(/المبلغ/).textContent).toContain('310');
    fireEvent.click(screen.getByRole('button', { name: 'ادفع الآن' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://pay.example/x'));
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ planId: 'p1', seats: 4 });
  });
});
