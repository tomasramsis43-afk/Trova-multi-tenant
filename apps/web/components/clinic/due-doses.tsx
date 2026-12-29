'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { MED_ROUTE } from '../../lib/labels';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Pending, useLoad } from '../purchases/common';
import { Empty } from '../ui';
import { CLN, type DueDose } from './data';
import { DoseDialog } from './dose-dialog';
import { Time } from './stay-common';

const EVERY = 60_000;

/** The nurses' list: every late or soon-due dose of the patients in beds. */
export function DueDoses({ canRecord }: { canRecord: boolean }) {
  const list = useLoad(
    () => api<DueDose[]>(`${CLN}/inpatient/due-doses?hours=2`),
    '',
    CLINIC_ERRORS,
  );
  const [open, setOpen] = useState<DueDose | null>(null);
  const reload = list.reload;
  // Refreshed while somebody can see it, and at once when they come back to it.
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') reload();
    };
    const timer = setInterval(refresh, EVERY);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload]);
  const rows = list.data;
  return (
    <section className="t-panel" aria-labelledby="h-due">
      <div className="t-panel-h">
        <h2 id="h-due">{tr('الجرعات المستحقة')}</h2>
        <button type="button" className="t-btn t-btn-ghost t-push" onClick={reload}>
          {tr('تحديث')}
        </button>
      </div>
      {!rows ? (
        <Pending error={list.error} retry={reload} />
      ) : rows.length ? (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('الموعد')}</th>
                <th>{tr('السرير')}</th>
                <th>{tr('المريض')}</th>
                <th>{tr('الدواء')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={`${d.orderId}:${d.dueAt}`}>
                  <td data-label={tr('الموعد')} className="c-title">
                    <Time minute={d.minute} /> <bdi className="t-muted">{formatDate(d.date)}</bdi>{' '}
                    <span className={`t-badge ${d.late ? 'is-bad' : 'is-warn'}`}>
                      {d.late ? tr('متأخرة') : tr('مستحقة')}
                    </span>
                  </td>
                  <td data-label={tr('السرير')}>
                    {d.ward} · {d.bed}
                  </td>
                  <td data-label={tr('المريض')}>
                    <Link href={`/clinic/inpatient/${d.admissionId}`}>{d.patient}</Link>{' '}
                    <span className="t-muted">{d.fileNo}</span>
                  </td>
                  <td data-label={tr('الدواء')}>
                    <b>{d.drug}</b> <bdi>{d.dose}</bdi> · {tr(MED_ROUTE[d.route])}
                  </td>
                  <td>
                    {canRecord ? (
                      <button
                        type="button"
                        className="t-btn t-btn-secondary"
                        onClick={() => setOpen(d)}
                      >
                        {tr('تسجيل')}
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title={tr('لا توجد جرعات مستحقة خلال ساعتين')} icon="info" />
      )}
      {open ? (
        <DoseDialog
          target={{
            orderId: open.orderId,
            drug: open.drug,
            dose: open.dose,
            route: open.route,
            allergies: open.allergies,
            dueAt: open.dueAt,
            patient: open.patient,
          }}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}
