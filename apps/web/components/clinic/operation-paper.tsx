'use client';

import { formatDate, formatDateTime } from '../../lib/format';
import { PrintPortal } from '../print/print-portal';
import type { OperationFile, Stage } from './data';
import { ANESTHESIA, CHECK_ITEM, SIDE, STAGE, TEAM_ROLE, timeRange } from './operation-labels';
import { REPORT_FIELDS } from './operation-report';

/** The operation report on A4, in Arabic whatever the screen's language. */
export function OperationPaper({ operation: o }: { operation: OperationFile }) {
  const facts: [string, string | null][] = [
    ['العملية', o.name],
    ['الجانب', o.side ? SIDE[o.side] : null],
    ['نوع التخدير', o.anesthesia ? ANESTHESIA[o.anesthesia] : null],
    ['غرفة العمليات', o.room?.name ?? null],
    ['الموعد', `${formatDate(o.date)} ${timeRange(o.startMinute, o.durationMinutes)}`],
    ['وقت البدء', formatDateTime(o.startedAt) || null],
    ['وقت الانتهاء', formatDateTime(o.endedAt) || null],
    ['الدم المفقود (مل)', o.bloodLossMl === null ? null : String(o.bloodLossMl)],
  ];
  const signed = (Object.keys(STAGE) as Stage[]).map((stage) => ({
    stage,
    check: o.checks.find((c) => c.stage === stage && c.current),
  }));
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4">
        <h1>تقرير العملية الجراحية</h1>
        <p>
          {o.patient.name} · <bdi>{o.patient.fileNo}</bdi> · {o.bed}
        </p>
        <p>
          <b>الحساسية: {o.patient.allergies ?? 'لم تُسجَّل'}</b>
        </p>
        {facts
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              {k}: <bdi>{v}</bdi>
            </div>
          ))}
        <h2>الفريق الجراحي</h2>
        <div>الجراح: {o.surgeon.name}</div>
        {o.team.map((m, i) => (
          <div key={i}>
            {TEAM_ROLE[m.role]}: {m.name}
          </div>
        ))}
        {REPORT_FIELDS.map(([k, label]) =>
          o[k] ? (
            <div key={k}>
              <h2>{label}</h2>
              <div style={{ whiteSpace: 'pre-wrap' }}>{o[k]}</div>
            </div>
          ) : null,
        )}
        {o.consent?.override ? (
          <div>
            <h2>بدء العملية العاجلة دون إقرار موقّع</h2>
            <div>
              أكّد الضرورة: <bdi>{o.consent.override.doctors.join(' و ')}</bdi>
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>السبب: {o.consent.override.reason}</div>
            <div>
              <bdi>{o.consent.override.by}</bdi> ·{' '}
              <bdi dir="ltr">{formatDateTime(o.consent.override.at)}</bdi>
            </div>
          </div>
        ) : null}
        <h2>قائمة السلامة الجراحية</h2>
        <table className="a4-lines">
          <thead>
            <tr>
              <th className="a4-item">المرحلة</th>
              <th>لا ينطبق</th>
              <th>وقّعها</th>
              <th>وقت التوقيع</th>
            </tr>
          </thead>
          <tbody>
            {signed.map(({ stage, check }) => (
              <tr key={stage}>
                <td className="a4-item">{STAGE[stage]}</td>
                <td>
                  {check
                    ? Object.entries(check.answers)
                        .filter(([, v]) => v === 'na')
                        .map(([k]) => CHECK_ITEM[k] ?? k)
                        .join('، ')
                    : ''}
                </td>
                <td>
                  <bdi>{check ? check.by : 'لم تُوقَّع'}</bdi>
                </td>
                <td>
                  <bdi>{check ? formatDateTime(check.at) : ''}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          كاتب التقرير: <bdi>{o.reportBy ?? ''}</bdi> · توقيع الجراح: ....................
        </p>
      </div>
    </PrintPortal>
  );
}
