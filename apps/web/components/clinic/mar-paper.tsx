'use client';

import { formatDate, formatDateTime } from '../../lib/format';
import { DOSE_STATUS, MED_ROUTE } from '../../lib/labels';
import { PrintPortal } from '../print/print-portal';
import { clock, type Mar, type MedOrder } from './data';

export interface MarPatient {
  name: string;
  fileNo: string;
  bed: string;
  allergies: string | null;
}

const schedule = (o: MedOrder) =>
  o.kind === 'once'
    ? 'جرعة واحدة'
    : o.kind === 'interval'
      ? `كل ${o.everyHours} ساعة`
      : o.kind === 'times'
        ? `يوميًا ${o.times.map(clock).join('، ')}`
        : `عند اللزوم: ${o.reason}`;

/** One day of the administration record on A4, in Arabic whatever the screen's language. */
export function MarPaper({ mar, patient }: { mar: Mar; patient: MarPatient }) {
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4">
        <h1>سجل إعطاء الأدوية</h1>
        <p>
          {patient.name} · <bdi>{patient.fileNo}</bdi> · {patient.bed} · اليوم{' '}
          <bdi>{formatDate(mar.date)}</bdi>
        </p>
        <p>
          <b>الحساسية: {patient.allergies ?? 'لم تُسجَّل'}</b>
        </p>
        <table className="a4-lines">
          <thead>
            <tr>
              <th className="a4-item">الدواء</th>
              <th>الموعد</th>
              <th>ما حدث</th>
              <th>وقت التسجيل</th>
              <th>بواسطة</th>
              <th>ملاحظة</th>
            </tr>
          </thead>
          <tbody>
            {mar.orders.flatMap((o) => {
              const rows = [
                ...o.slots.map((s) => ({ key: s.dueAt, minute: s.minute, dose: s.dose })),
                ...o.prn
                  .filter((d) => !d.voided)
                  .map((d) => ({ key: d.id, minute: null, dose: d })),
              ];
              // An order with nothing on the day keeps a line to be written on by hand.
              return (rows.length ? rows : [{ key: o.id, minute: null, dose: null }]).map((r) => (
                <tr key={`${o.id}:${r.key}`}>
                  <td className="a4-item">
                    <b>{o.drug}</b> <bdi>{o.dose}</bdi> · {MED_ROUTE[o.route]}
                    <div>{schedule(o)}</div>
                    {o.instructions ? <div>{o.instructions}</div> : null}
                    {o.stoppedAt ? <div>أُوقف: {formatDateTime(o.stoppedAt)}</div> : null}
                  </td>
                  <td>
                    <bdi dir="ltr">{r.minute === null ? '' : clock(r.minute)}</bdi>
                  </td>
                  <td>{r.dose ? DOSE_STATUS[r.dose.status].text : ''}</td>
                  <td>
                    <bdi>{r.dose ? formatDateTime(r.dose.at) : ''}</bdi>
                  </td>
                  <td>
                    <bdi>{r.dose?.by}</bdi>
                  </td>
                  <td>{[r.dose?.dose, r.dose?.note].filter(Boolean).join(' · ')}</td>
                </tr>
              ));
            })}
          </tbody>
        </table>
      </div>
    </PrintPortal>
  );
}
