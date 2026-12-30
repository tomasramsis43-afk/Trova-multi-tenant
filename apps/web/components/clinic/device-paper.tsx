'use client';

import { formatDate } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import { CHECK, CRITICALITY, DEVICE_STATUS, EVENT, type DeviceFile } from './equipment-data';

/** The history of a device on A4, in Arabic whatever the screen's language. */
export function DevicePaper({ device: d }: { device: DeviceFile }) {
  const seller = useSeller();
  const facts: [string, string | null][] = [
    ['الرمز', d.code],
    ['الفئة', d.category],
    ['الشركة المصنعة', d.manufacturer],
    ['الطراز', d.model],
    ['الرقم التسلسلي', d.serial],
    ['المكان', [d.branch, d.place].filter(Boolean).join(' · ')],
    ['المورد', d.supplier],
    ['تاريخ الشراء', d.purchaseDate && formatDate(d.purchaseDate)],
    ['نهاية الضمان', d.warrantyUntil && formatDate(d.warrantyUntil)],
    ['الأصل الثابت', d.asset],
    ['الأهمية', CRITICALITY[d.criticality]],
    ['الحالة', DEVICE_STATUS[d.status].text],
  ];
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4" style={{ fontSize: '10pt' }}>
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>سجل جهاز طبي: {d.name}</h1>
        <p>
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <span key={k} style={{ display: 'block' }}>
                {k}: <bdi>{v}</bdi>
              </span>
            ))}
        </p>
        {d.plans.length ? (
          <p>
            {d.plans.map((p) => (
              <span key={p.kind} style={{ display: 'block' }}>
                {CHECK[p.kind]} كل <bdi dir="ltr">{p.intervalDays}</bdi> يومًا، الموعد القادم{' '}
                <bdi dir="ltr">{formatDate(p.nextDue)}</bdi>
              </span>
            ))}
          </p>
        ) : null}
        <table className="a4-lines">
          <thead>
            <tr>
              <th className="a4-item">التاريخ</th>
              <th className="a4-item">الإجراء</th>
              <th className="a4-item">من قام به</th>
              <th className="a4-item">ملاحظات</th>
            </tr>
          </thead>
          <tbody>
            {d.events.map((e) => (
              <tr key={e.id}>
                <td className="a4-item">
                  <bdi dir="ltr">{formatDate(e.date)}</bdi>
                </td>
                <td className="a4-item">
                  {EVENT[e.kind]}
                  {e.checkKind ? `: ${CHECK[e.checkKind]} (${e.passed ? 'ناجح' : 'غير ناجح'})` : ''}
                </td>
                <td className="a4-item">
                  <bdi>{e.doneBy ?? e.recordedBy}</bdi>
                </td>
                <td className="a4-item">{e.notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </PrintPortal>
  );
}
