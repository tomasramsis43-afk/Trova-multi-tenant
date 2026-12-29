'use client';

import { formatDateTime } from '../../lib/format';
import { code128, QUIET_MODULES } from '../../lib/barcode';
import { A4Document } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import type { OrderDetail } from './data';
import { ageParts, FLAG, rangeText } from './lab-values';

const AGE = { day: 'يوم', month: 'شهر', year: 'سنة' } as const;

/** The report of a verified result on A4, in Arabic whatever the screen's language. */
export function LabReportPaper({ order }: { order: OrderDetail }) {
  const { patient } = order;
  const age = patient.ageDays === null ? null : ageParts(patient.ageDays);
  const facts: [string, string | null][] = [
    ['الفحص', order.name],
    ['الجنس', patient.gender ? (patient.gender === 'male' ? 'ذكر' : 'أنثى') : null],
    ['العمر', age ? `${age.n} ${AGE[age.unit]}` : null],
    ['الطبيب', order.doctor],
    ...(order.bed ? [['السرير', order.bed] as [string, string]] : []),
    ['تاريخ الطلب', formatDateTime(order.requestedAt)],
    ['تاريخ سحب العينة', formatDateTime(order.sampledAt) || null],
    ['تاريخ النتيجة', formatDateTime(order.resultAt)],
  ];
  return (
    <A4Document
      title={order.kind === 'lab' ? 'تقرير نتائج المختبر' : 'تقرير الأشعة'}
      number={order.sampleNo === null ? null : String(order.sampleNo)}
      warning={order.correctedAt ? 'نتيجة معدلة' : null}
      partyLabel="المريض"
      customer={{ nameAr: `${patient.name} (${patient.fileNo})`, vatNumber: null, address: null }}
      dates={[]}
      lines={[]}
      totals={{ netTotal: '0', taxTotal: '0', total: '0' }}
      notes={[order.result]}
      body={
        <>
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k}>
                {k}: <bdi>{v}</bdi>
              </div>
            ))}
          {order.lines.length ? (
            <table className="a4-lines">
              <thead>
                <tr>
                  <th className="a4-item">البند</th>
                  <th>النتيجة</th>
                  <th>الوحدة</th>
                  <th>المعدل الطبيعي</th>
                  <th>التقييم</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((l) => (
                  <tr key={l.name}>
                    <td className="a4-item">{l.name}</td>
                    <td>
                      <bdi>{l.value}</bdi>
                    </td>
                    <td>
                      <bdi>{l.unit}</bdi>
                    </td>
                    <td>
                      <bdi>{rangeText(l, 'حتى', 'بدءًا من')}</bdi>
                    </td>
                    {/* In words and bold: a black-and-white printer loses no warning. */}
                    <td>{l.flag && l.flag !== 'normal' ? <b>{FLAG[l.flag].text}</b> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <p>
            اعتمدها: <bdi>{order.verifiedBy}</bdi> · {formatDateTime(order.verifiedAt)}
          </p>
        </>
      }
    />
  );
}

/** A 50×25 mm sticker for the tube. */
export function SampleLabelPaper({
  sampleNo,
  patient,
  fileNo,
  test,
}: {
  sampleNo: number;
  patient: string;
  fileNo: string;
  test: string;
}) {
  // Padded, so that the bars of a small number are still wide enough to scan.
  const code = String(sampleNo).padStart(6, '0');
  const bars = code128(code) ?? '';
  return (
    <PrintPortal page="size: 50mm 25mm; margin: 0;">
      <div className="lbl lbl-roll" style={{ width: '50mm', height: '25mm' }}>
        <div className="lbl-name">{patient}</div>
        <svg
          viewBox={`0 0 ${bars.length + 2 * QUIET_MODULES} 1`}
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          style={{ width: '40mm', height: '8mm' }}
          aria-hidden="true"
        >
          {[...bars.matchAll(/1+/g)].map((r) => (
            <rect key={r.index} x={r.index + QUIET_MODULES} width={r[0].length} height="1" />
          ))}
        </svg>
        <div className="lbl-code">
          {code} · {fileNo}
        </div>
        <div>{test}</div>
      </div>
    </PrintPortal>
  );
}
