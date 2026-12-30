'use client';

// A tenant's own page. Opened by its link alone; the secret is after # in the address.

import { useEffect, useState } from 'react';
import { formatAmount, formatDate } from '../../lib/format';

interface Statement {
  company: string;
  currency: string;
  number: string;
  tenant: string;
  property: string;
  unit: string;
  startDate: string;
  endDate: string;
  status: string;
  depositHeld: string;
  installments: {
    note: string | null;
    dueDate: string;
    amount: string;
    paid: string;
    open: string;
    overdue: boolean;
  }[];
  canRequest: boolean;
  requests: { title: string; status: 'open' | 'done' | 'cancelled'; reportedOn: string }[];
}

const STATUS = { open: 'قيد المتابعة', done: 'أُنجز', cancelled: 'أُلغي' } as const;
const URL_ = '/v1/public/tenant-portal';
const headers = () => ({ 'x-tenant-token': window.location.hash.slice(1) });

export default function TenantPage() {
  const [data, setData] = useState<Statement | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'offline' | 'gone'>('loading');
  const [tick, setTick] = useState(0);
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  // Another link pasted in the same tab: forget the contract shown.
  useEffect(() => {
    const again = () => {
      setData(null);
      setState('loading');
      setSaid(null);
      setTick((t) => t + 1);
    };
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, []);

  useEffect(() => {
    let stopped = false;
    fetch(URL_, { headers: headers(), cache: 'no-store', credentials: 'omit' }).then(
      async (res) => {
        const body = res.ok ? ((await res.json()) as Statement) : null;
        if (stopped) return;
        // A failed refresh keeps what is shown; a stopped link does not.
        if (body || res.status === 404) setData(body);
        setState(body ? 'ok' : res.status === 404 ? 'gone' : 'offline');
      },
      () => {
        if (!stopped) setState('offline');
      },
    );
    return () => {
      stopped = true;
    };
  }, [tick]);

  async function send() {
    setBusy(true);
    setSaid(null);
    try {
      const res = await fetch(`${URL_}/requests`, {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({ title: title.trim(), details: details.trim() || null }),
      });
      if (res.ok) {
        setTitle('');
        setDetails('');
        setSaid('وصل بلاغك.');
        setTick((t) => t + 1);
      } else {
        const { code } = (await res.json().catch(() => ({}))) as { code?: string };
        setSaid(
          code === 'TOO_MANY_REQUESTS'
            ? 'لديك بلاغات قيد المتابعة. انتظر إنجازها أو اتصل بالإدارة.'
            : code === 'LEASE_ENDED'
              ? 'انتهى العقد. اتصل بالإدارة.'
              : res.status === 429
                ? 'محاولات كثيرة. حاول بعد دقيقة.'
                : 'تعذر إرسال البلاغ.',
        );
      }
    } catch {
      setSaid('تعذر الاتصال. حاول مرة أخرى.');
    }
    setBusy(false);
  }

  if (!data) {
    return (
      <main className="t-panel t-panel-b">
        <p>
          {state === 'loading'
            ? 'جارٍ التحميل…'
            : state === 'gone'
              ? 'هذا الرابط لم يعد يعمل. اطلب رابطًا جديدًا من إدارة العقار.'
              : 'تعذر الاتصال. أعد تحميل الصفحة.'}
        </p>
      </main>
    );
  }
  const owed = data.installments.filter((i) => Number(i.open) > 0);

  return (
    <main className="t-panel t-panel-b">
      <h1>{data.company}</h1>
      <p>
        {data.tenant} · {data.property} - {data.unit}
      </p>
      <p className="t-num">
        {formatDate(data.startDate)} إلى {formatDate(data.endDate)}
      </p>
      {data.canRequest ? null : <p>انتهى هذا العقد. لو جُدِّد، اطلب من الإدارة رابط العقد الجديد.</p>}
      {Number(data.depositHeld) > 0 ? (
        <p>مبلغ الضمان المحفوظ: {formatAmount(data.depositHeld)}</p>
      ) : null}

      <h2>الأقساط</h2>
      {owed.length === 0 ? <p>لا توجد مبالغ مستحقة.</p> : null}
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>الاستحقاق</th>
              <th>المبلغ</th>
              <th>المدفوع</th>
              <th>المتبقي ({data.currency})</th>
            </tr>
          </thead>
          <tbody>
            {data.installments.map((i, n) => (
              <tr key={n}>
                <td>
                  <span className="t-num">{formatDate(i.dueDate)}</span>
                  {i.note ? <div className="t-muted">{i.note}</div> : null}
                  {i.overdue ? <span className="t-badge is-bad">متأخر</span> : null}
                </td>
                <td className="t-num">{formatAmount(i.amount)}</td>
                <td className="t-num">{formatAmount(i.paid)}</td>
                <td className="t-num">{formatAmount(i.open)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>بلاغات الصيانة</h2>
      {data.requests.length ? (
        <ul>
          {data.requests.map((r, n) => (
            <li key={n}>
              {r.title} · {STATUS[r.status]} · {formatDate(r.reportedOn)}
            </li>
          ))}
        </ul>
      ) : null}
      {data.canRequest ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label className="t-field">
            <span>المشكلة</span>
            <input value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="t-field">
            <span>تفاصيل (اختياري)</span>
            <input value={details} maxLength={1000} onChange={(e) => setDetails(e.target.value)} />
          </label>
          <button type="submit" className="t-btn t-btn-primary" disabled={busy || !title.trim()}>
            إرسال البلاغ
          </button>
        </form>
      ) : null}
      {said ? <p role="status">{said}</p> : null}
    </main>
  );
}
