'use client';

import { formatDate, formatDateTime } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import { clock } from './data';
import { SEVERITY, TEAM, type Handover } from './handover-data';

/** A handover on a landscape sheet, in Arabic whatever the screen's language. */
export function HandoverPaper({ handover: h }: { handover: Handover }) {
  const seller = useSeller();
  return (
    <PrintPortal page="size: A4 landscape; margin: 8mm;">
      <div className="a4" style={{ fontSize: '9pt' }}>
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>
          تسليم الوردية: {h.ward ?? 'ملاحظة الطوارئ'} · {TEAM[h.team]}
        </h1>
        {h.status === 'draft' ? <div className="a4-warn">مسودة لم تُسلَّم</div> : null}
        <p>
          <bdi>{h.shift}</bdi> · <bdi dir="ltr">{formatDate(h.date)}</bdi>{' '}
          <bdi dir="ltr">{clock(h.minute)}</bdi> · الكاتب: <bdi>{h.writer}</bdi>
          {h.receiver ? (
            <>
              {' '}
              · المستلم: <bdi>{h.receiver}</bdi> <bdi dir="ltr">{formatDateTime(h.receivedAt)}</bdi>
            </>
          ) : null}
        </p>
        <table className="a4-lines">
          <thead>
            <tr>
              <th className="a4-item" style={{ width: '18%' }}>
                المريض
              </th>
              <th className="a4-item" style={{ width: '20%' }}>
                التشخيص والحساسية
              </th>
              <th className="a4-item" style={{ width: '22%' }}>
                العلامات والأدوية
              </th>
              <th className="a4-item" style={{ width: '20%' }}>
                الوضع الحالي
              </th>
              <th className="a4-item" style={{ width: '20%' }}>
                المطلوب
              </th>
            </tr>
          </thead>
          <tbody>
            {h.patients.map((p) => {
              const a = p.auto;
              const v = a.vitals;
              const tasks = [...p.tasks.filter((t) => !t.doneAt), ...p.newTasks];
              return (
                <tr key={p.rowId}>
                  <td className="a4-item">
                    <b>
                      <bdi>{a.patient.name}</bdi>
                    </b>
                    <div>
                      <bdi dir="ltr">{a.patient.fileNo}</bdi> {a.bed}
                    </div>
                    {p.departed ? <div>غادر الجناح</div> : null}
                  </td>
                  <td className="a4-item">
                    <div>{a.diagnoses.join('، ')}</div>
                    {a.allergies ? <b>الحساسية: {a.allergies}</b> : null}
                  </td>
                  <td className="a4-item">
                    {v ? (
                      <div>
                        <bdi dir="ltr">
                          {[v.bp, v.pulse, v.temperature, v.oxygen, v.respiration]
                            .map((x) => x ?? '-')
                            .join(' / ')}
                          {v.score === null ? '' : ` NEWS2 ${v.score}`}
                        </bdi>{' '}
                        <bdi dir="ltr">{formatDateTime(v.at)}</bdi>
                      </div>
                    ) : null}
                    {a.meds.map((m, i) => (
                      <div key={i}>
                        <bdi>
                          {m.drug} {m.dose}
                        </bdi>
                        {m.late ? ` (متأخرة: ${m.late})` : ''}
                      </div>
                    ))}
                    {a.pendingTests.length ? <div>بانتظار: {a.pendingTests.join('، ')}</div> : null}
                    {a.critical.length ? <b>حرجة: {a.critical.join('، ')}</b> : null}
                  </td>
                  <td className="a4-item">
                    {p.severity ? <b>{SEVERITY[p.severity].text}</b> : null}
                    <div style={{ whiteSpace: 'pre-wrap' }}>{p.situation}</div>
                  </td>
                  <td className="a4-item">
                    {tasks.map((t, i) => (
                      <div key={i}>☐ {t.text}</div>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {h.addenda.map((a, i) => (
          <p key={i}>
            ملحق (<bdi>{a.by}</bdi>): {a.text}
          </p>
        ))}
        <div className="a4-memo">وثيقة طبية سرية: لا يطلع عليها إلا فريق الرعاية.</div>
      </div>
    </PrintPortal>
  );
}
