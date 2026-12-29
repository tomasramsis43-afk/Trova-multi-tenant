'use client';

import { formatAmount } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { GENDER, type Approval } from './data';

/** The request as it goes to the insurer, on A4, in Arabic whatever the screen's language. */
export function ApprovalPaper({ approval: a }: { approval: Approval }) {
  const medical = a.medical!;
  const facts: [string, string | null][] = [
    ['شركة التأمين', a.insurer],
    ['رقم العقد', a.contractNo],
    ['رقم العضوية', a.memberNo],
    ['رقم الملف', a.fileNo],
    ['الجنس', a.gender ? GENDER[a.gender] : null],
    ['الطبيب المعالج', medical.doctor],
  ];
  return (
    <A4Document
      title="طلب موافقة مسبقة"
      number={String(a.number)}
      warning={a.status === 'cancelled' ? 'ملغى' : null}
      partyLabel="المريض"
      customer={{ nameAr: a.patient, vatNumber: null, address: null }}
      dates={[
        ['تاريخ الطلب', a.requestedAt.slice(0, 10)],
        [a.stay ? 'تاريخ الدخول' : 'تاريخ الزيارة', a.serviceDay],
        ['تاريخ الميلاد', a.birthDate],
      ]}
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={['وثيقة طبية سرية: لا يطلع عليها إلا المريض ومن يأذن له.']}
      body={
        <>
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                {k}: <bdi>{v}</bdi>
              </div>
            ))}
          {medical.diagnoses.length ? (
            <>
              <h2 style={{ marginTop: '4mm' }}>التشخيص</h2>
              {medical.diagnoses.map((d, i) => (
                <div key={i}>
                  {d.name} {d.code ? <bdi dir="ltr">{d.code}</bdi> : null}
                </div>
              ))}
            </>
          ) : null}
          {medical.note ? (
            <>
              <h2 style={{ marginTop: '4mm' }}>المبررات الطبية</h2>
              <div style={{ whiteSpace: 'pre-wrap' }}>{medical.note}</div>
            </>
          ) : null}
          <h2 style={{ marginTop: '4mm' }}>البنود المطلوبة</h2>
          <table className="a4-lines">
            <thead>
              <tr>
                <th>#</th>
                <th className="a4-item">البند</th>
                <th className="n">سعر المنشأة</th>
                <th className="n">سعر العقد</th>
              </tr>
            </thead>
            <tbody>
              {a.lines.map((l, i) => (
                <tr key={l.id}>
                  <td>{i + 1}</td>
                  <td className="a4-item">{l.name}</td>
                  <td className="n">{formatAmount(l.listPrice, 2)}</td>
                  <td className="n">{formatAmount(l.price, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="a4-totals a4-sign">
            <tbody>
              <tr>
                <td>توقيع الطبيب</td>
                <td>ختم المنشأة</td>
              </tr>
              <tr>
                <td style={{ height: '22mm' }} />
                <td />
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}
