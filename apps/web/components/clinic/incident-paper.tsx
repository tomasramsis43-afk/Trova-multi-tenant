'use client';

import { formatDate, formatDateTime } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import { clock } from './data';
import { INCIDENT_SEVERITY, INCIDENT_STATUS, INCIDENT_TYPE, type Incident } from './quality-data';

/** An incident report on A4, in Arabic whatever the screen's language. */
export function IncidentPaper({ incident: r }: { incident: Incident }) {
  const seller = useSeller();
  const block = (title: string, text: string | null) =>
    text ? (
      <>
        <h2>{title}</h2>
        <div style={{ whiteSpace: 'pre-wrap' }}>{text}</div>
      </>
    ) : null;
  const actions = r.review?.actions.filter((a) => !a.cancelledAt) ?? [];
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4" style={{ fontSize: '10pt' }}>
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>
          تقرير حادث <bdi dir="ltr">{r.number}</bdi>
        </h1>
        <p>
          <bdi dir="ltr">{formatDate(r.date)}</bdi> <bdi dir="ltr">{clock(r.minute)}</bdi> ·{' '}
          <bdi>{r.branch}</bdi> · <bdi>{r.place}</bdi>
        </p>
        <p>
          النوع: {INCIDENT_TYPE[r.type]} · الخطورة: {INCIDENT_SEVERITY[r.severity]} · الحالة:{' '}
          {INCIDENT_STATUS[r.status].text}
        </p>
        {r.patient ? (
          <p>
            المريض: <bdi>{r.patient.name}</bdi> · رقم الملف: <bdi dir="ltr">{r.patient.fileNo}</bdi>
          </p>
        ) : null}
        {/* A writer who asked to stay unnamed is not named on paper either. */}
        {!r.hideReporter && r.reporter ? (
          <p>
            كاتب التقرير: <bdi>{r.reporter}</bdi>
          </p>
        ) : null}
        {block('ما حدث', r.description)}
        {block('الإجراء الفوري', r.immediateAction)}
        {block('السبب الجذري', r.review?.rootCause ?? null)}
        {actions.length ? (
          <>
            <h2>الإجراءات التصحيحية</h2>
            <table className="a4-lines">
              <thead>
                <tr>
                  <th className="a4-item">الإجراء</th>
                  <th className="a4-item">المسؤول</th>
                  <th className="a4-item">الموعد</th>
                  <th className="a4-item">التنفيذ</th>
                </tr>
              </thead>
              <tbody>
                {actions.map((a) => (
                  <tr key={a.id}>
                    <td className="a4-item">{a.text}</td>
                    <td className="a4-item">
                      <bdi>{a.owner}</bdi>
                    </td>
                    <td className="a4-item">
                      <bdi dir="ltr">{formatDate(a.dueDate)}</bdi>
                    </td>
                    <td className="a4-item">
                      {a.doneAt ? <bdi dir="ltr">{formatDateTime(a.doneAt)}</bdi> : 'لم ينفذ'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
        <div className="a4-memo">وثيقة سرية لأغراض تحسين الجودة.</div>
      </div>
    </PrintPortal>
  );
}
