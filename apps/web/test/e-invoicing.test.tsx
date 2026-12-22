// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EInvoicingPage from '../app/(app)/settings/e-invoicing/page';
import CustomersPage from '../app/(app)/sales/customers/page';
import { printed, type EInvoice } from '../components/e-invoicing/data';
import { EInvoicePanel } from '../components/e-invoicing/panel';
import { AppShell } from '../components/shell/app-shell';
import { problemText } from '../lib/messages/e-invoicing';
import { SessionProvider } from '../lib/session';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/settings/e-invoicing',
}));

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let sent: { key: string; body: unknown }[];

const OVERVIEW = {
  applicable: true,
  environments: ['simulation', 'production'],
  enabled: false,
  unit: null,
  gaps: { seller: [], taxCodes: [], customers: [], customerCount: 0 },
  counts: {},
};
const ALL = [
  'e_invoicing.documents.view',
  'e_invoicing.documents.send',
  'e_invoicing.settings.manage',
  'sales.customers.manage',
  'sales.invoices.view',
];

function session(over: object = {}) {
  replies['GET /v1/me/access'] = {
    status: 200,
    body: {
      access: {
        companyId: 't',
        company: { legalName: 'شركة', baseCurrency: 'SAR', countryCode: 'SA' },
        permissions: ALL,
        modules: ['e_invoicing', 'sales'],
        subscription: { status: 'active', writable: true, trialEndsAt: null },
        eInvoicing: 'off',
        ...over,
      },
    },
  };
}

beforeEach(() => {
  sent = [];
  replies = {
    'GET /v1/me': {
      status: 200,
      body: { user: { id: 'u1', email: 'a@example.com' }, companies: [], activeCompanyId: 't' },
    },
    'GET /v1/e-invoicing': { status: 200, body: OVERVIEW },
    'GET /v1/e-invoicing/documents': { status: 200, body: [] },
    'GET /v1/notifications': { status: 200, body: { unreadCount: 0 } },
  };
  session();
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    const key = `${init?.method ?? 'GET'} ${url.split('?')[0]!}`;
    if (init?.method && init.method !== 'GET') {
      sent.push({ key, body: init.body ? JSON.parse(init.body) : undefined });
    }
    const reply = replies[key] ?? { status: 404 };
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body ?? {}), {
      status: reply.status,
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const wrap = (node: React.ReactNode) =>
  render(
    <SessionProvider fallback={null} failed={() => null}>
      {node}
    </SessionProvider>,
  );

describe('the e-invoicing screen', () => {
  it('connects with the one-time code and shows why ZATCA refused', async () => {
    replies['POST /v1/e-invoicing/connect'] = {
      status: 409,
      body: { code: 'ZATCA_REFUSED', problems: [{ code: 'Invalid-OTP', message: 'رمز خاطئ' }] },
    };
    wrap(<EInvoicingPage />);
    const button = await screen.findByRole('button', { name: 'ربط' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('البيئة'), { target: { value: 'production' } });
    fireEvent.change(screen.getByLabelText(/الرمز من بوابة/), { target: { value: '١٢٣٤٥٦' } });
    fireEvent.click(button);
    await screen.findByText('رفضت الهيئة الطلب. رمز خاطئ (Invalid-OTP)');
    expect(sent[0]!.body).toEqual({ environment: 'production', otp: '123456' });
  });

  it('says plainly when the server has no environment open', async () => {
    replies['GET /v1/e-invoicing'] = { status: 200, body: { ...OVERVIEW, environments: [] } };
    wrap(<EInvoicingPage />);
    await screen.findByText('الربط غير متاح بعد');
    expect(screen.queryByRole('button', { name: 'تشغيل الإرسال' })).toBeNull();
  });

  it('asks before switching off and sends the acknowledgement', async () => {
    replies['GET /v1/e-invoicing'] = {
      status: 200,
      body: {
        ...OVERVIEW,
        enabled: true,
        unit: { environment: 'production', vatNumber: '3', expiresAt: '2030-01-01T00:00:00Z' },
      },
    };
    replies['PUT /v1/e-invoicing/switch'] = { status: 200, body: {} };
    wrap(<EInvoicingPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إيقاف الإرسال' }));
    expect(sent).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'أعلم ذلك، أوقف الإرسال' }));
    await screen.findByText('توقف الإرسال.');
    expect(sent[0]!.body).toEqual({ enabled: false, acknowledged: true });
  });

  it('shows a viewer the state without the controls', async () => {
    session({ permissions: ['e_invoicing.documents.view'] });
    wrap(<EInvoicingPage />);
    await screen.findByText('الفواتير لا تُرسل إلى الهيئة');
    expect(screen.queryByText('الربط مع الهيئة')).toBeNull();
  });
});

describe('the warning on every screen', () => {
  const shell = () => render(<AppShell>محتوى</AppShell>);
  it('stays while a Saudi company does not send', async () => {
    shell();
    await screen.findByText(/الفوترة الإلكترونية متوقفة/);
  });
  it('says so when only a test environment is connected', async () => {
    session({ eInvoicing: 'test' });
    shell();
    await screen.findByText(/في وضع التجربة/);
  });
  it.each([['on'], [null], [undefined]])('is absent for %s', async (eInvoicing) => {
    session({ eInvoicing });
    shell();
    await screen.findByText('محتوى');
    expect(screen.queryByText(/الفوترة الإلكترونية (متوقفة|في وضع)/)).toBeNull();
  });
});

describe('a posted document', () => {
  const E: EInvoice = {
    id: 'e1',
    status: 'rejected',
    simplified: false,
    qr: 'QR',
    problems: [{ code: 'BUYER_ADDRESS_INCOMPLETE' }],
    environment: 'production',
    answeredAt: null,
  };
  it('shows the reason and sends again', async () => {
    replies['POST /v1/e-invoicing/documents/e1/retry'] = { status: 204 };
    const changed = vi.fn();
    wrap(<EInvoicePanel eInvoice={E} onChanged={changed} />);
    await screen.findByText('عنوان العميل ناقص.');
    fireEvent.click(screen.getByRole('button', { name: 'إعادة الإرسال' }));
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it('prints a tax invoice only when it is one', () => {
    const print = (over: Partial<EInvoice> | null) =>
      printed(over && { ...E, ...over }, 'invoice', 'فاتورة مبيعات');
    expect(print(null)).toEqual({ title: 'فاتورة مبيعات', qr: null, warning: null });
    expect(print({ status: 'cleared' })).toEqual({
      title: 'فاتورة ضريبية',
      qr: 'QR',
      warning: null,
    });
    // A standard invoice is not one before ZATCA accepts it; a simplified one is once signed.
    expect(print({ status: 'signed' })).toMatchObject({ qr: null, warning: expect.any(String) });
    expect(print({ status: 'signed', simplified: true })).toMatchObject({
      title: 'فاتورة ضريبية مبسطة',
      qr: 'QR',
    });
    expect(print({ status: 'cleared', environment: 'sandbox' }).qr).toBeNull();
  });

  it('explains our codes and passes on those of ZATCA', () => {
    expect(problemText({ code: 'EXEMPTION_MISSING', message: 'Z0' })).toBe(
      'رمز ضريبة بدون سبب إعفاء: Z0',
    );
    expect(problemText({ code: 'BR-1', message: 'نص' })).toBe('نص (BR-1)');
  });
});

describe('customers', () => {
  const save = async () => {
    replies['GET /v1/sales/customers'] = { status: 200, body: [] };
    replies['POST /v1/sales/customers'] = { status: 201, body: { id: 'c' } };
    wrap(<CustomersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عميل جديد' }));
    for (const [label, value] of [
      ['الرمز', 'C1'],
      ['الاسم بالعربية', 'عميل'],
      ['الاسم بالإنجليزية', 'Customer'],
    ]) {
      fireEvent.change(screen.getByLabelText(label!), { target: { value } });
    }
  };
  it('saves the national address and the other identification', async () => {
    await save();
    fireEvent.change(screen.getByLabelText('رقم المبنى'), { target: { value: '1234' } });
    fireEvent.change(screen.getByLabelText(/هوية أخرى/), { target: { value: 'CRN' } });
    fireEvent.change(screen.getByLabelText('رقم الهوية'), { target: { value: '1010' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).toMatchObject({
      buildingNo: '1234',
      street: null,
      countryCode: null,
      idScheme: 'CRN',
      idNumber: '1010',
    });
  });
  it('sends nothing new to a server that does not know it yet', async () => {
    session({ eInvoicing: undefined });
    await save();
    expect(screen.queryByLabelText('رقم المبنى')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]!.body).not.toHaveProperty('street');
  });
});
