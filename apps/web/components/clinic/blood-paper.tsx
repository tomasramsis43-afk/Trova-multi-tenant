'use client';

import { code128, QUIET_MODULES } from '../../lib/barcode';
import { formatDate, formatDateTime } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import {
  ALLOCATION,
  COMPONENT,
  groupName,
  URGENCY,
  type BloodRequest,
  type Unit,
} from './blood-data';

/** The request and issue slip on A4, in Arabic whatever the screen's language. */
export function BloodSlip({ request: r }: { request: BloodRequest }) {
  const seller = useSeller();
  const units = r.allocations.filter((a) => a.issuedAt);
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4" style={{ fontSize: '10pt' }}>
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>
          طلب وصرف دم <bdi dir="ltr">{r.number}</bdi>
        </h1>
        <p>
          المريض: <bdi>{r.patient.name}</bdi> · رقم الملف: <bdi dir="ltr">{r.patient.fileNo}</bdi> ·
          الفصيلة المؤكدة:{' '}
          <b dir="ltr">{r.patient.group ? groupName(r.patient.group) : 'لم تُؤكَّد'}</b>
        </p>
        <p>
          {COMPONENT[r.component]} × {r.units} · {URGENCY[r.urgency]} · <bdi>{r.branch}</bdi>
          {r.bed ? (
            <>
              {' '}
              · <bdi>{r.bed}</bdi>
            </>
          ) : null}
        </p>
        <p>سبب الطلب: {r.reason}</p>
        <p>
          طلبه: <bdi>{r.by}</bdi> · <bdi dir="ltr">{formatDateTime(r.at)}</bdi>
        </p>
        {r.emergency ? (
          <p>
            <b>
              صرف طارئ قبل التوافق: {r.emergency.reason} (<bdi>{r.emergency.by}</bdi>)
            </b>
          </p>
        ) : null}
        <table className="a4-lines">
          <thead>
            <tr>
              <th className="a4-item">رقم الوحدة</th>
              <th>الفصيلة</th>
              <th>الانتهاء</th>
              <th>التوافق</th>
              <th>الصرف</th>
              <th>المستلم</th>
              <th>الحالة</th>
            </tr>
          </thead>
          <tbody>
            {units.map((a) => (
              <tr key={a.id}>
                <td className="a4-item">
                  <bdi dir="ltr">{a.unit.unitNo}</bdi>
                </td>
                <td>
                  <bdi dir="ltr">{groupName(a.unit)}</bdi>
                </td>
                <td>
                  <bdi dir="ltr">{formatDate(a.unit.expiresOn)}</bdi>
                </td>
                <td>
                  {a.compatible === null
                    ? a.emergency
                      ? 'معلّق (صرف طارئ)'
                      : 'لم يُجرَ بعد'
                    : a.compatible
                      ? 'متوافق'
                      : 'غير متوافق'}
                </td>
                <td>
                  <bdi>{a.issuedBy}</bdi> <bdi dir="ltr">{formatDateTime(a.issuedAt!)}</bdi>
                </td>
                <td>{a.collectedBy}</td>
                <td>{ALLOCATION[a.state].text}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>التحقق الأول: .................... · التحقق الثاني: ....................</p>
      </div>
    </PrintPortal>
  );
}

/** A 70×50 mm label of a unit, in Arabic whatever the screen's language. */
export function UnitLabel({ unit: u }: { unit: Unit }) {
  const bars = code128(u.unitNo) ?? '';
  return (
    <PrintPortal page="size: 70mm 50mm; margin: 0;">
      <div className="lbl lbl-roll" style={{ width: '70mm', height: '50mm' }}>
        <div className="lbl-name">{COMPONENT[u.component]}</div>
        <div style={{ fontSize: '22pt', fontWeight: 700 }} dir="ltr">
          {groupName(u)}
        </div>
        <svg
          viewBox={`0 0 ${bars.length + 2 * QUIET_MODULES} 1`}
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          style={{ width: '60mm', height: '10mm' }}
          aria-hidden="true"
        >
          {[...bars.matchAll(/1+/g)].map((m) => (
            <rect key={m.index} x={m.index + QUIET_MODULES} width={m[0].length} height="1" />
          ))}
        </svg>
        <div className="lbl-code">
          <bdi dir="ltr">{u.unitNo}</bdi> · {u.volumeMl} مل
        </div>
        <div>
          السحب: <bdi dir="ltr">{formatDate(u.collectedOn)}</bdi> · الانتهاء:{' '}
          <bdi dir="ltr">{formatDate(u.expiresOn)}</bdi>
        </div>
        <div>
          {u.barred
            ? 'غير صالحة للصرف: فحص إيجابي لدى المتبرع'
            : u.screening === 'negative'
              ? 'فحص العدوى: سلبي'
              : 'غير صالحة للصرف: لم يثبت فحص سلبي'}
        </div>
      </div>
    </PrintPortal>
  );
}
