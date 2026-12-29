'use client';

import { shortQty } from '../pharmacy/data';
import { A4Document } from '../print/a4-document';
import type { VisitFile, VisitNote } from './data';

/** The prescription on A4, in Arabic whatever the screen's language. */
export function PrescriptionPaper({
  file,
  visit,
  unsaved,
}: {
  file: VisitFile;
  visit: VisitNote;
  /** The browser's own print prints this too: it says so. */
  unsaved: boolean;
}) {
  const { patient, appointment } = file;
  const counted = visit.lines.some((l) => l.qty);
  return (
    <A4Document
      title="وصفة طبية"
      number={null}
      warning={unsaved ? 'نسخة قديمة: توجد تعديلات لم تُحفظ' : null}
      partyLabel="المريض"
      customer={{ nameAr: `${patient.name} (${patient.fileNo})`, vatNumber: null, address: null }}
      dates={[['التاريخ', appointment.date]]}
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={[visit.followUpDate ? `المتابعة: ${visit.followUpDate}` : null]}
      body={
        <>
          <p>الطبيب: {appointment.doctor}</p>
          {visit.diagnoses?.length ? (
            <p>
              التشخيص:{' '}
              {visit.diagnoses.map((d, i) => (
                <span key={i}>
                  {i ? '، ' : ''}
                  {d.name}
                  {d.code ? (
                    <>
                      {' '}
                      (<bdi dir="ltr">{d.code}</bdi>)
                    </>
                  ) : null}
                </span>
              ))}
            </p>
          ) : visit.diagnosis ? (
            <p>التشخيص: {visit.diagnosis}</p>
          ) : null}
          <table>
            <thead>
              <tr>
                <th>الدواء</th>
                {counted ? <th>الكمية</th> : null}
                <th>الجرعة</th>
                <th>التكرار</th>
                <th>المدة</th>
                <th>تعليمات</th>
              </tr>
            </thead>
            <tbody>
              {visit.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.drug}</td>
                  {counted ? (
                    <td>
                      <bdi>{l.qty ? shortQty(l.qty) : ''}</bdi>
                    </td>
                  ) : null}
                  <td>{l.dose}</td>
                  <td>{l.frequency}</td>
                  <td>{l.duration}</td>
                  <td>{l.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="a4-totals a4-sign">
            <tbody>
              <tr>
                <td>توقيع الطبيب</td>
              </tr>
              <tr>
                <td style={{ height: '18mm' }} />
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}
