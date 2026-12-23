'use client';

import { useState, type FormEvent } from 'react';
import { Denied, usePanel } from '../../../components/platform/common';
import { Alert, Empty, Field, Loading, SelectField } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDateTime } from '../../../lib/format';
import { messageFor } from '../../../lib/errors';
import { COUNTRY } from '../../../lib/platform';

interface Row {
  id: string;
  message: string;
  countryCode: 'SA' | 'EG' | null;
  endsAt: string;
  createdAt: string;
}

export default function AnnouncementsPage() {
  const { data, error, denied, reload } = usePanel<Row[]>('/v1/platform/announcements');
  const [message, setMessage] = useState('');
  const [country, setCountry] = useState('');
  const [days, setDays] = useState('7');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const valid = message.trim() && /^\d{1,2}$/.test(days) && Number(days) >= 1 && Number(days) <= 90;

  async function send(path: string, body?: object) {
    setBusy(true);
    setFailed(null);
    try {
      await api(path, { method: 'POST', body });
      await reload();
      return true;
    } catch (err) {
      setFailed(messageFor(err));
      // Ended meanwhile, for example: show the list as it is now.
      await reload();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    const ok = await send('/v1/platform/announcements', {
      message: message.trim(),
      countryCode: country || null,
      days: Number(days),
    });
    if (ok) setMessage('');
  }

  if (denied) return <Denied />;
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>الإعلانات</h1>
          <p>رسالة تظهر داخل البرنامج لكل الشركات أو لشركات دولة واحدة.</p>
        </div>
      </div>
      {(failed ?? error) ? <Alert tone="bad" title={(failed ?? error)!} /> : null}
      <form className="t-panel t-panel-b t-row" onSubmit={(e) => void create(e)}>
        <Field
          label="نص الإعلان"
          maxLength={500}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <SelectField label="لمن" value={country} onChange={(e) => setCountry(e.target.value)}>
          <option value="">كل الشركات</option>
          <option value="SA">{COUNTRY.SA}</option>
          <option value="EG">{COUNTRY.EG}</option>
        </SelectField>
        <Field
          label="عدد أيام الظهور"
          inputMode="numeric"
          dir="ltr"
          value={days}
          onChange={(e) => setDays(e.target.value)}
        />
        <button type="submit" className="t-btn t-btn-primary" disabled={busy || !valid}>
          نشر
        </button>
      </form>
      <section className="t-panel">
        {!data ? (
          error ? null : (
            <Loading />
          )
        ) : data.length === 0 ? (
          <Empty title="لا توجد إعلانات" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>النص</th>
                  <th>لمن</th>
                  <th>ينتهي</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((a) => (
                  <tr key={a.id}>
                    <td>{a.message}</td>
                    <td>{a.countryCode ? COUNTRY[a.countryCode] : 'كل الشركات'}</td>
                    <td>{formatDateTime(a.endsAt)}</td>
                    <td>
                      {new Date(a.endsAt) > new Date() ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={busy}
                          onClick={() => void send(`/v1/platform/announcements/${a.id}/end`)}
                        >
                          إنهاء
                        </button>
                      ) : (
                        'انتهى'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
