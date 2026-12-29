'use client';

import { formatDate } from '../../lib/format';
import { A4Document } from '../print/a4-document';
import { CONDITION, GENDER, type MedicalReport } from './data';

const TITLE = { medical: 'تقرير طبي', discharge: 'تقرير خروج' } as const;

/** A medical or discharge report on A4, in Arabic whatever the screen's language. */
export function MedicalReportPaper({ report: r }: { report: MedicalReport }) {
  const b = r.body;
  const p = b.patient;
  const facts: [string, string | number | null][] = [
    ['رقم الملف', p.fileNo],
    ['رقم الهوية', p.nationalId],
    ['العمر', p.age],
    ['الجنس', p.gender ? GENDER[p.gender] : null],
    ['الطبيب', b.doctor.name],
    ['التخصص', b.doctor.specialty],
  ];
  const texts: [string, string | null][] = [
    [b.admittedDay ? 'سبب الإدخال' : 'سبب الزيارة', b.complaint],
    [b.admittedDay ? 'مسار العلاج' : 'التفاصيل', b.details],
    ['العمليات الجراحية', b.operations],
    ['الحالة عند الخروج', b.condition ? CONDITION[b.condition] : null],
    ['تعليمات', b.instructions],
    ['الأدوية بعد الخروج', b.medicines],
    ['موعد المتابعة', formatDate(b.followUpDate) || null],
  ];
  return (
    <A4Document
      title={TITLE[r.kind]}
      number={String(r.number)}
      warning={r.cancelled ? 'ملغى' : null}
      partyLabel="المريض"
      customer={{ nameAr: p.name, vatNumber: null, address: null }}
      dates={[
        ['تاريخ الإصدار', b.issuedDay],
        ['تاريخ الزيارة', b.visitDate],
        ['تاريخ الدخول', b.admittedDay],
        ['تاريخ الخروج', b.dischargedDay],
      ]}
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={['وثيقة طبية سرية: لا يطلع عليها إلا المريض ومن يأذن له.']}
      body={
        <>
          <p>
            <b>{r.recipient}</b>
          </p>
          {facts
            .filter(([, v]) => v !== null)
            .map(([k, v]) => (
              <div key={k}>
                {k}: <bdi>{v}</bdi>
              </div>
            ))}
          {r.purpose ? <div>الغرض من التقرير: {r.purpose}</div> : null}
          {b.diagnoses.length ? (
            <>
              <h2 style={{ marginTop: '4mm' }}>التشخيص</h2>
              <table className="a4-lines">
                <thead>
                  <tr>
                    <th>الرمز</th>
                    <th className="a4-item">التشخيص</th>
                    <th>الترتيب</th>
                  </tr>
                </thead>
                <tbody>
                  {b.diagnoses.map((d, i) => (
                    <tr key={i}>
                      <td>
                        <bdi dir="ltr">{d.code}</bdi>
                      </td>
                      <td className="a4-item">
                        {d.name}
                        {d.certainty === 'provisional' ? ' (مبدئي)' : ''}
                      </td>
                      <td>{d.kind === 'principal' ? 'رئيسي' : 'ثانوي'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}
          {texts.map(([k, v]) =>
            v ? (
              <div key={k}>
                <h2 style={{ marginTop: '4mm' }}>{k}</h2>
                <div style={{ whiteSpace: 'pre-wrap' }}>{v}</div>
              </div>
            ) : null,
          )}
          {r.restDays && r.restFrom ? (
            <p>
              <b>
                عدد أيام الراحة الموصى بها: <bdi>{r.restDays}</bdi>، اعتبارًا من{' '}
                <bdi>{formatDate(r.restFrom)}</bdi>.
              </b>
            </p>
          ) : null}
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
