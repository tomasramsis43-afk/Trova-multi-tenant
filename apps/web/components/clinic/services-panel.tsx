'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDateTime } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { tr } from '../../lib/i18n';
import { errorText, Pending, useLoad } from '../purchases/common';
import { Alert, SelectField } from '../ui';
import { CLN, useClinicAccess, type ClinicTest, type Service } from './data';

/** The treatment services of one visit: recorded by a doctor or a nurse, billed with the tests. */
export function ServicesPanel({
  appointmentId,
  open,
  onChanged,
}: {
  appointmentId: string;
  /** The patient is here: services can be recorded. */
  open: boolean;
  onChanged?: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const mayRecord = writable && (may('records.write') || may('nursing.write'));
  const list = useLoad(
    () => api<Service[]>(`${CLN}/appointments/${appointmentId}/services`),
    appointmentId,
    CLINIC_ERRORS,
  );
  const tests = useLoad(() => api<ClinicTest[]>(`${CLN}/tests`), '', CLINIC_ERRORS);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offered = tests.data?.filter((t) => t.isActive && t.kind === 'service') ?? [];

  async function send(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/${path}`, { method: 'POST', body });
      setPicked('');
      onChanged?.();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    list.reload();
    setBusy(false);
  }

  return (
    <section className="t-panel" aria-labelledby="h-services">
      <div className="t-panel-h">
        <h2 id="h-services">{tr('الخدمات العلاجية')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        {!list.data ? (
          <Pending error={list.error} retry={list.reload} />
        ) : list.data.length ? (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8 }}>
            {list.data.map((s) => (
              <li key={s.id} className="t-row" style={{ flexWrap: 'wrap' }}>
                <b>{s.name}</b>
                <span className="t-muted">
                  <bdi>{formatAmount(s.price, 2)}</bdi> · <bdi>{formatDateTime(s.at)}</bdi>
                </span>
                {s.billed ? (
                  <span className="t-badge is-ok">{tr('في الفاتورة')}</span>
                ) : mayRecord ? (
                  <button
                    type="button"
                    className="t-linkbtn t-push"
                    disabled={busy}
                    onClick={() => void send(`orders/${s.id}/cancel`, {})}
                  >
                    {tr('إلغاء الخدمة')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لم تُسجَّل خدمات')}</p>
        )}
        {open && mayRecord && offered.length ? (
          <div className="t-row" style={{ alignItems: 'end', flexWrap: 'wrap', marginTop: 12 }}>
            <SelectField
              label={tr('إضافة خدمة')}
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
            >
              <option value="">{tr('اختر')}</option>
              {offered.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </SelectField>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !picked}
              onClick={() =>
                void send(`appointments/${appointmentId}/services`, { testIds: [picked] })
              }
            >
              {tr('تسجيل الخدمة')}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
