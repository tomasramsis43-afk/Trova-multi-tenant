'use client';

import { formatDate } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import type { ImmunizationFile } from './immunization-data';

/** The vaccination card on A4, in Arabic whatever the screen's language. */
export function VaccinationCard({ file }: { file: ImmunizationFile }) {
  const seller = useSeller();
  const given = file.records.filter((r) => !r.voided);
  const coming = file.schedule.filter((s) => !s.givenOn && s.dueDate);
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4" style={{ fontSize: '10pt' }}>
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>بطاقة التطعيمات</h1>
        <p>
          <bdi>{file.patient.name}</bdi> · رقم الملف: <bdi dir="ltr">{file.patient.fileNo}</bdi>
          {file.patient.birthDate ? (
            <>
              {' · '}تاريخ الميلاد: <bdi dir="ltr">{formatDate(file.patient.birthDate)}</bdi>
            </>
          ) : null}
        </p>
        <table className="a4-lines">
          <thead>
            <tr>
              <th className="a4-item">اللقاح</th>
              <th className="a4-item">الجرعة</th>
              <th className="a4-item">التاريخ</th>
              <th className="a4-item">التشغيلة</th>
              <th className="a4-item">الموضع</th>
              <th className="a4-item">من أعطاها</th>
            </tr>
          </thead>
          <tbody>
            {given.map((r) => (
              <tr key={r.id}>
                <td className="a4-item">{r.vaccine}</td>
                <td className="a4-item">{r.doseNo}</td>
                <td className="a4-item">
                  <bdi dir="ltr">{formatDate(r.givenOn)}</bdi>
                </td>
                <td className="a4-item">
                  <bdi dir="ltr">{r.lotNo}</bdi>
                </td>
                <td className="a4-item">{r.site}</td>
                <td className="a4-item">
                  <bdi>{r.givenBy}</bdi>
                  {r.here ? '' : ` (${r.outsidePlace ?? 'خارج المنشأة'})`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {coming.length ? (
          <>
            <h2>الجرعات القادمة والمتأخرة</h2>
            <table className="a4-lines">
              <tbody>
                {coming.map((s) => (
                  <tr key={`${s.vaccineId}-${s.doseNo}`}>
                    <td className="a4-item">{s.vaccine}</td>
                    <td className="a4-item">الجرعة {s.doseNo}</td>
                    <td className="a4-item">
                      <bdi dir="ltr">{formatDate(s.dueDate!)}</bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
      </div>
    </PrintPortal>
  );
}
