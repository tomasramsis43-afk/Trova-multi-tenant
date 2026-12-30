'use client';

// A guardian's own page. Opened by its link alone; the secret is after # in the address.

import { add } from '@trova/money';
import { useEffect, useState } from 'react';
import { formatAmount, formatDate } from '../../lib/format';

interface Place {
  student: string;
  group: string;
  kind: 'class' | 'bus';
  current: boolean;
  lessons: {
    attendance: Partial<Record<'present' | 'absent' | 'late' | 'excused', number>>;
    absences: { date: string; status: 'absent' | 'late' }[];
    scores: {
      title: string;
      subject: string | null;
      date: string;
      score: string;
      maxScore: string;
    }[];
    timetable: { weekday: number; starts: string; ends: string; subject: string }[];
  } | null;
  bus: {
    driver: string | null;
    phone: string | null;
    plate: string | null;
    pickup: string | null;
  } | null;
  installments: {
    dueDate: string;
    amount: string;
    paid: string;
    open: string;
    overdue: boolean;
  }[];
}
interface Family {
  company: string;
  currency: string;
  guardian: string;
  places: Place[];
  messages: { direction: 'out' | 'in'; group: string | null; body: string; at: string }[];
}

const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const URL_ = '/v1/public/guardian-portal';
const headers = () => ({ 'x-guardian-token': window.location.hash.slice(1) });

function PlaceCard({ p }: { p: Place }) {
  const owed = p.installments.filter((i) => Number(i.open) > 0);
  const late = add('0', ...owed.filter((i) => i.overdue).map((i) => i.open));
  return (
    <section className="t-panel t-panel-b">
      <h2>
        {p.student} · {p.group}
      </h2>
      {p.bus ? (
        <p>
          {p.bus.driver ? `السائق: ${p.bus.driver}` : null}
          {p.bus.phone ? (
            <>
              {' · '}
              <a href={`tel:${p.bus.phone}`} dir="ltr">
                {p.bus.phone}
              </a>
            </>
          ) : null}
          {p.bus.plate ? ` · ${p.bus.plate}` : null}
          {p.bus.pickup ? ` · نقطة الركوب: ${p.bus.pickup}` : null}
        </p>
      ) : null}
      {p.lessons ? (
        <>
          <h3>الحضور</h3>
          <p>
            حاضر <span className="t-num">{p.lessons.attendance.present ?? 0}</span> · غائب{' '}
            <span className="t-num">{p.lessons.attendance.absent ?? 0}</span> · متأخر{' '}
            <span className="t-num">{p.lessons.attendance.late ?? 0}</span> · بعذر{' '}
            <span className="t-num">{p.lessons.attendance.excused ?? 0}</span>
          </p>
          {p.lessons.absences.length ? (
            <ul>
              {p.lessons.absences.map((a) => (
                <li key={a.date}>
                  <span className="t-num">{formatDate(a.date)}</span>{' '}
                  {a.status === 'absent' ? 'غياب' : 'تأخر'}
                </li>
              ))}
            </ul>
          ) : null}
          {p.lessons.scores.length ? (
            <>
              <h3>الدرجات</h3>
              <ul>
                {p.lessons.scores.map((s, n) => (
                  <li key={n}>
                    {s.subject ? `${s.subject}: ` : null}
                    {s.title}{' '}
                    <span className="t-num">
                      {Number(s.score)} / {Number(s.maxScore)}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {p.lessons.timetable.length ? (
            <>
              <h3>جدول الحصص</h3>
              <ul>
                {p.lessons.timetable.map((t, n) => (
                  <li key={n}>
                    {DAYS[t.weekday]} <span className="t-num">{t.starts}</span> -{' '}
                    <span className="t-num">{t.ends}</span> · {t.subject}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
      {p.installments.length ? (
        <>
          <h3>الأقساط</h3>
          {Number(late) > 0 ? (
            <p>
              المتأخر حتى اليوم: <span className="t-num">{formatAmount(late)}</span>
            </p>
          ) : owed.length === 0 ? (
            <p>لا توجد مبالغ مستحقة.</p>
          ) : null}
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>الاستحقاق</th>
                  <th>المبلغ</th>
                  <th>المدفوع</th>
                  <th>المتبقي</th>
                </tr>
              </thead>
              <tbody>
                {p.installments.map((i, n) => (
                  <tr key={n}>
                    <td data-label="الاستحقاق" className="c-title">
                      <span className="t-num">{formatDate(i.dueDate)}</span>{' '}
                      {i.overdue ? <span className="t-badge is-bad">متأخر</span> : null}
                    </td>
                    <td data-label="المبلغ" className="t-num">
                      {formatAmount(i.amount)}
                    </td>
                    <td data-label="المدفوع" className="t-num">
                      {formatAmount(i.paid)}
                    </td>
                    <td data-label="المتبقي" className="t-num">
                      {formatAmount(i.open)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}

export default function GuardianPage() {
  const [data, setData] = useState<Family | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'offline' | 'gone'>('loading');
  const [tick, setTick] = useState(0);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  // Another link pasted in the same tab: forget the family shown.
  useEffect(() => {
    const again = () => {
      setData(null);
      setState('loading');
      setSaid(null);
      setBody('');
      setTick((t) => t + 1);
    };
    window.addEventListener('hashchange', again);
    return () => window.removeEventListener('hashchange', again);
  }, []);

  useEffect(() => {
    let stopped = false;
    fetch(URL_, { headers: headers(), cache: 'no-store', credentials: 'omit' }).then(
      async (res) => {
        const next = res.ok ? ((await res.json()) as Family) : null;
        if (stopped) return;
        // A failed refresh keeps what is shown; a stopped link does not.
        if (next || res.status === 404) setData(next);
        setState(next ? 'ok' : res.status === 404 ? 'gone' : 'offline');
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
      const res = await fetch(`${URL_}/messages`, {
        method: 'POST',
        headers: { ...headers(), 'content-type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({ body: body.trim() }),
      });
      if (res.ok) {
        setBody('');
        setSaid('وصلت رسالتك.');
        setTick((t) => t + 1);
      } else {
        const { code } = (await res.json().catch(() => ({}))) as { code?: string };
        setSaid(
          code === 'TOO_MANY_MESSAGES'
            ? 'لديك رسائل لم تُقرأ بعد. انتظر الرد أو اتصل بالإدارة.'
            : res.status === 429
              ? 'محاولات كثيرة. حاول بعد دقيقة.'
              : 'تعذر إرسال الرسالة.',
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
              ? 'هذا الرابط لم يعد يعمل. اطلب رابطًا جديدًا من الإدارة.'
              : 'تعذر الاتصال. أعد تحميل الصفحة.'}
        </p>
      </main>
    );
  }

  return (
    <main className="t-panel t-panel-b">
      <h1>{data.company}</h1>
      <p>
        {data.guardian} · المبالغ بعملة {data.currency}
      </p>
      {data.places.length === 0 ? <p>لا يوجد تسجيل حالي.</p> : null}
      {data.places.map((p, n) => (
        <PlaceCard key={n} p={p} />
      ))}

      <h2>الرسائل</h2>
      {data.messages.length ? (
        <ul>
          {data.messages.map((m, n) => (
            <li key={n}>
              <strong>{m.direction === 'in' ? 'أنت' : (m.group ?? 'الإدارة')}</strong>{' '}
              <span className="t-num t-muted">{formatDate(m.at.slice(0, 10))}</span>
              <p style={{ whiteSpace: 'pre-wrap' }}>{m.body}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p>لا توجد رسائل.</p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="t-field">
          <label className="t-label" htmlFor="message">
            رسالتك إلى الإدارة
          </label>
          <textarea
            id="message"
            className="t-textarea"
            rows={4}
            maxLength={1000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || !body.trim()}>
          إرسال
        </button>
      </form>
      {said ? <p role="status">{said}</p> : null}
    </main>
  );
}
