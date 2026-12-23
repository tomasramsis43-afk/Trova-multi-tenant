import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/accounting/bank-reconciliation',
  useSearchParams: () => new URLSearchParams(),
}));

import BankReconciliationPage from '../app/(app)/accounting/bank-reconciliation/page';
import { autoMap, BANK_STATEMENT } from '../lib/import/fields';
import type { Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

let access: Access;
let calls: { method: string; path: string; body: unknown }[];

const ACCESS: Access = {
  companyId: 'co',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: ['accounting'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
};

const book = (id: string, number: string, amount: string) => ({
  id,
  entryId: `e-${id}`,
  number,
  date: '2027-01-11',
  text: '',
  amount,
  reversed: false,
});

const WORKSPACE = {
  asOf: '2027-01-31',
  statementDate: '2027-01-31',
  statementBalance: '1150',
  bookBalance: '1150',
  difference: '0',
  bank: {
    count: 2,
    total: '450',
    lines: [
      { id: 's1', date: '2027-01-10', description: 'Rent', amount: '300' },
      { id: 's2', date: '2027-01-12', description: 'Two cheques', amount: '150' },
    ],
  },
  book: {
    count: 3,
    total: '450',
    lines: [book('j1', 'JE-1', '300'), book('j2', 'JE-2', '100'), book('j3', 'JE-3', '50')],
  },
  suggestions: [{ statementLineId: 's1', journalLineId: 'j1' }],
  flagged: [],
  matched: [],
  ignored: [],
  statements: [],
};

beforeEach(() => {
  calls = [];
  access = ACCESS;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: url, body: init.body ? JSON.parse(init.body as string) : null });
    const body: unknown = url.startsWith('/v1/me/access')
      ? { access }
      : url === '/v1/me'
        ? { user: { id: 'u1' }, companies: [], activeCompanyId: 'co' }
        : url.endsWith('/accounts')
          ? [{ id: 'bank', code: '1102', nameAr: 'البنك', nameEn: 'Bank', supported: true }]
          : method === 'GET'
            ? WORKSPACE
            : {};
    return new Response(JSON.stringify(body), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <SessionProvider fallback={<div />} failed={() => <div />}>
      <BankReconciliationPage />
    </SessionProvider>,
  );
const posts = () => calls.filter((c) => c.method === 'POST');

describe('bank reconciliation screen', () => {
  it('recognizes the headings of a statement file', () => {
    expect(autoMap(BANK_STATEMENT, ['Transaction Date', 'Details', 'Debit', 'Credit'])).toEqual({
      date: 0,
      description: 1,
      debit: 2,
      credit: 3,
    });
  });

  it('confirms a suggestion and matches several entries to one line', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect(posts()[0]?.body).toEqual({ journalLineIds: ['j1'] }));
    expect(posts()[0]?.path).toBe('/v1/accounting/bank-reconciliation/lines/s1/match');

    const manual = await screen.findAllByRole('button', { name: 'مطابقة يدوية' });
    fireEvent.click(manual[1]!);
    const confirm = screen.getByRole('button', { name: 'مطابقة المختار' }) as HTMLButtonElement;
    fireEvent.click(screen.getByLabelText('JE-2 100.00'));
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('JE-3 50.00'));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(posts()[1]?.body).toEqual({ journalLineIds: ['j2', 'j3'] }));
  });

  it('only shows both sides to someone who views the journal', async () => {
    access = { ...ACCESS, isOwner: false, permissions: ['accounting.journal.view'] };
    mount();
    expect(await screen.findByText('Two cheques')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'تأكيد' })).toBeNull();
    expect(screen.queryByText('استيراد كشف البنك')).toBeNull();
    expect(screen.getByRole('button', { name: 'تنزيل CSV' })).toBeTruthy();
  });
});
