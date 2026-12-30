'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { AskDialog } from '../../../../components/clinic/ask-dialog';
import { clock, CLN, useClinicAccess } from '../../../../components/clinic/data';
import {
  INCIDENT_SEVERITY,
  INCIDENT_STATUS,
  INCIDENT_TYPE,
  type IncidentRow,
  type MyAction,
} from '../../../../components/clinic/quality-data';
import { Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const IncidentDialog = dynamic(
  () => import('../../../../components/clinic/incident-dialog').then((m) => m.IncidentDialog),
  { ssr: false },
);

/** Incident reports: one's own for the staff, all of them for quality. */
export default function QualityPage() {
  const { may, writable } = useClinicAccess();
  const [status, setStatus] = useState('');
  const [adding, setAdding] = useState(false);
  const [doing, setDoing] = useState<MyAction | null>(null);
  const list = useLoad(
    () => api<IncidentRow[]>(`${CLN}/incidents${status ? `?status=${status}` : ''}`),
    status,
    CLINIC_ERRORS,
  );
  const mine = useLoad(() => api<MyAction[]>(`${CLN}/quality-actions/mine`), '', CLINIC_ERRORS);
  const rows = list.data;
  const quality = may('quality.manage');

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الجودة والحوادث')}</h1>
        {writable ? (
          <button
            type="button"
            className="t-btn t-btn-primary t-push"
            onClick={() => setAdding(true)}
          >
            {tr('تقرير حادث')}
          </button>
        ) : null}
      </div>
      {mine.data?.length ? (
        <section className="t-panel" aria-labelledby="h-actions">
          <div className="t-panel-h">
            <h2 id="h-actions">{tr('إجراءات تصحيحية مطلوبة منك')}</h2>
          </div>
          <ul className="t-rows">
            {mine.data.map((a) => (
              <li key={a.id}>
                <span className="t-grow">
                  <b>{a.text}</b>
                  <small>
                    <bdi dir="ltr">{a.incident}</bdi> · <bdi dir="ltr">{formatDate(a.dueDate)}</bdi>
                  </small>
                </span>
                <button type="button" className="t-btn t-btn-secondary" onClick={() => setDoing(a)}>
                  {tr('تم التنفيذ')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {!quality ? (
        <p className="t-muted">{tr('تظهر هنا التقارير التي كتبتها أو كُلفت بمراجعتها.')}</p>
      ) : null}
      <SelectField label={tr('الحالة')} value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="">{tr('الكل')}</option>
        {Object.entries(INCIDENT_STATUS).map(([key, s]) => (
          <option key={key} value={key}>
            {tr(s.text)}
          </option>
        ))}
      </SelectField>
      {!rows ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('التقرير')}</th>
                    <th>{tr('وقت الحادث')}</th>
                    <th>{tr('المكان')}</th>
                    <th>{tr('درجة الخطورة')}</th>
                    {quality ? <th>{tr('كاتب التقرير')}</th> : null}
                    {quality ? <th>{tr('المكلف بالمراجعة')}</th> : null}
                    <th>{tr('الحالة')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td data-label={tr('التقرير')} className="c-title">
                        <Link href={`/clinic/quality/${r.id}`}>
                          <bdi dir="ltr">{r.number}</bdi> · {tr(INCIDENT_TYPE[r.type])}
                        </Link>
                      </td>
                      <td data-label={tr('وقت الحادث')}>
                        <bdi dir="ltr">{formatDate(r.date)}</bdi>{' '}
                        <bdi dir="ltr">{clock(r.minute)}</bdi>
                      </td>
                      <td data-label={tr('المكان')}>{r.place}</td>
                      <td data-label={tr('درجة الخطورة')}>{tr(INCIDENT_SEVERITY[r.severity])}</td>
                      {quality ? <td data-label={tr('كاتب التقرير')}>{r.reporter}</td> : null}
                      {quality ? <td data-label={tr('المكلف بالمراجعة')}>{r.assignee}</td> : null}
                      <td data-label={tr('الحالة')}>
                        <StatusBadge status={r.status} of={INCIDENT_STATUS} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد تقارير')} icon="info" />
          )}
        </section>
      )}
      {adding ? (
        <IncidentDialog
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            list.reload();
          }}
        />
      ) : null}
      {doing ? (
        <AskDialog
          title={tr('تم التنفيذ')}
          path={`${CLN}/quality-actions/${doing.id}/done`}
          asks={[{ key: 'note', label: tr('ماذا تم؟ (اختياري)'), type: 'long', optional: true }]}
          onClose={() => setDoing(null)}
          onDone={() => {
            setDoing(null);
            mine.reload();
          }}
        />
      ) : null}
    </>
  );
}
