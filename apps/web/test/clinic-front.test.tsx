import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/clinic',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

import ClinicDayPage from '../app/(app)/clinic/page';
import RequestsPage from '../app/(app)/clinic/requests/page';
import DisplayPage from '../app/display/page';
import { AppointmentForm } from '../components/storefront/appointment-form';
import { SessionProvider } from '../lib/session';

let replies: Record<string, { status?: number; body?: unknown }>;
let sent: { method: string; url: string; body: unknown; headers: Record<string, string> }[];

beforeEach(() => {
  replies = {
    'GET /v1/me': {
      body: {
        user: { id: 'u1', email: 'a@b.co', emailVerifiedAt: 'x', mfaEnabled: true },
        companies: [],
        activeCompanyId: 'c1',
      },
    },
    'GET /v1/me/access': {
      body: {
        access: {
          company: { legalName: 'عيادة', countryCode: 'SA', baseCurrency: 'SAR' },
          isOwner: false,
          permissions: ['clinic.appointments.view', 'clinic.appointments.manage'],
          modules: ['clinic', 'website'],
          subscription: { status: 'active', writable: true, trialEndsAt: null },
        },
      },
    },
    'GET /v1/clinic/doctors': { body: [] },
  };
  sent = [];
  document.cookie = 'trova_csrf=abc';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      sent.push({
        method,
        url,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        headers: (init.headers ?? {}) as Record<string, string>,
      });
      const reply = replies[`${method} ${url}`] ?? replies[`${method} ${url.split('?')[0]}`];
      const status = reply ? (reply.status ?? 200) : 404;
      return new Response(JSON.stringify(reply?.body ?? {}), { status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
});

const row = (more: object) => ({
  id: 'a1',
  startMinute: null,
  duration: 20,
  queueNo: 4,
  status: 'arrived',
  followUp: false,
  reason: null,
  arrivedAt: null,
  paid: false,
  testsDue: false,
  doctor: { id: 'd1', name: 'د. سلمى' },
  patient: { id: 'p1', fileNo: 'P-1', name: 'مريم', phone: null, hasAllergy: null },
  ...more,
});
const day = () =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <ClinicDayPage />
    </SessionProvider>,
  );

describe('clinic day screen', () => {
  it('calls a waiting patient, and shows the requests waiting', async () => {
    replies['GET /v1/clinic/appointments'] = { body: [row({ calledAt: null })] };
    replies['GET /v1/clinic/appointment-requests/count'] = { body: { pending: 2 } };
    replies['POST /v1/clinic/appointments/a1/call'] = { body: { ticket: 4 } };
    day();
    fireEvent.click(await screen.findByRole('button', { name: 'نداء' }));
    await waitFor(() =>
      expect(sent.some((s) => s.url === '/v1/clinic/appointments/a1/call')).toBe(true),
    );
    const link = await screen.findByRole('link', { name: /طلبات المواعيد/ });
    expect(link.textContent).toContain('2');
  });

  it('shows neither on an older server', async () => {
    replies['GET /v1/clinic/appointments'] = { body: [row({})] };
    day();
    await screen.findByText('مريم');
    await waitFor(() =>
      expect(sent.some((s) => s.url.endsWith('/appointment-requests/count'))).toBe(true),
    );
    expect(screen.queryByRole('button', { name: 'نداء' })).toBeNull();
    expect(screen.queryByRole('link', { name: /طلبات المواعيد/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('appointment requests screen', () => {
  const request = {
    id: 'r1',
    status: 'pending',
    name: 'سارة',
    phone: '0501234567',
    doctor: null,
    department: null,
    date: '2027-03-01',
    part: 'morning',
    note: null,
    createdAt: new Date().toISOString(),
    declineReason: null,
    booking: null,
    matches: [],
  };
  const page = () =>
    render(
      <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
        <RequestsPage />
      </SessionProvider>,
    );

  it('offers a call and a prepared WhatsApp text, and declines with a reason', async () => {
    replies['GET /v1/clinic/appointment-requests'] = { body: [request] };
    replies['POST /v1/clinic/appointment-requests/r1/decline'] = { body: { ok: true } };
    page();
    const wa = await screen.findByRole('link', { name: 'واتساب' });
    expect(wa.getAttribute('href')).toContain('https://wa.me/966501234567?text=');
    expect(decodeURIComponent(wa.getAttribute('href')!)).toContain('وصلنا طلب موعدك');
    expect(screen.getByRole('link', { name: 'اتصال' }).getAttribute('href')).toBe('tel:0501234567');
    fireEvent.click(screen.getByRole('button', { name: 'رفض' }));
    fireEvent.change(await screen.findByLabelText('سبب الرفض'), { target: { value: 'ممتلئ' } });
    fireEvent.click(screen.getByRole('button', { name: 'رفض الطلب' }));
    await waitFor(() =>
      expect(sent.find((s) => s.method === 'POST')?.body).toEqual({ reason: 'ممتلئ' }),
    );
  });

  it('says so when the server has no requests', async () => {
    page();
    await screen.findByText(/غير متاحة الآن/);
  });
});

describe('waiting room screen', () => {
  it('sends the secret in a header and shows numbers, doctors and rooms', async () => {
    window.location.hash = 'secret';
    replies['GET /v1/public/queue-display'] = {
      body: {
        calls: [
          { id: 'c2', ticket: 7, doctor: 'د. سلمى', room: 'غرفة 3' },
          { id: 'c1', ticket: 5, doctor: 'د. علي', room: null },
        ],
        waiting: [{ doctor: 'د. سلمى', room: 'غرفة 3', count: 2 }],
      },
    };
    render(<DisplayPage />);
    await screen.findByText('7');
    expect(screen.getByText('غرفة 3')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'تشغيل الصوت' })).toBeTruthy();
    expect(sent[0]!.url).toBe('/v1/public/queue-display');
    expect(sent[0]!.headers['x-display-token']).toBe('secret');
  });

  it('says when the link is revoked, and when there is no connection', async () => {
    render(<DisplayPage />);
    await screen.findByText('رابط هذه الشاشة لم يعد يعمل');
    cleanup();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    render(<DisplayPage />);
    await screen.findByText(/انقطع الاتصال/);
  });
});

describe('appointment request form', () => {
  const choices = {
    today: '2027-03-01',
    last: '2027-04-30',
    departments: [{ id: 'dep', name: 'الباطنة' }],
    doctors: [{ id: 'doc', name: 'د. سلمى', departmentId: 'dep' }],
  };

  it('checks the fields, then sends a request and never calls it a booking', async () => {
    replies['POST /v1/public/sites/shifa/appointment-requests'] = { status: 201, body: {} };
    render(<AppointmentForm slug="shifa" choices={choices} />);
    fireEvent.click(screen.getByRole('button', { name: 'إرسال الطلب' }));
    expect(sent).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('الاسم'), { target: { value: 'سارة' } });
    fireEvent.change(screen.getByLabelText('رقم الجوال'), { target: { value: '٠٥٠١٢٣٤٥٦٧' } });
    fireEvent.change(screen.getByLabelText('اليوم المفضل'), { target: { value: '2027-03-02' } });
    fireEvent.change(screen.getByLabelText(/الطبيب أو القسم/), { target: { value: 'd:doc' } });
    fireEvent.click(screen.getByRole('button', { name: 'إرسال الطلب' }));
    await screen.findByText(/ليس موعدًا مؤكدًا/);
    expect(sent[0]!.body).toEqual({
      name: 'سارة',
      phone: '0501234567',
      doctorId: 'doc',
      date: '2027-03-02',
      part: 'any',
      note: null,
    });
  });
});
