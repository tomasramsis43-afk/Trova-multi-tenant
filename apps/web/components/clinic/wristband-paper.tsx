'use client';

import { code128, QUIET_MODULES } from '../../lib/barcode';
import { formatDate } from '../../lib/format';
import { PrintPortal } from '../print/print-portal';
import type { Emergency } from './data';

/** A 70×25 mm wristband label, in Arabic whatever the screen's language. */
export function WristbandPaper({
  patient,
  caseNo,
}: {
  patient: Emergency['patient'];
  caseNo: number;
}) {
  const bars = code128(patient.fileNo) ?? '';
  return (
    <PrintPortal page="size: 70mm 25mm; margin: 0;">
      <div className="lbl lbl-roll" style={{ width: '70mm', height: '25mm' }}>
        <div className="lbl-name">{patient.name}</div>
        <svg
          viewBox={`0 0 ${bars.length + 2 * QUIET_MODULES} 1`}
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          style={{ width: '50mm', height: '8mm' }}
          aria-hidden="true"
        >
          {[...bars.matchAll(/1+/g)].map((r) => (
            <rect key={r.index} x={r.index + QUIET_MODULES} width={r[0].length} height="1" />
          ))}
        </svg>
        <div className="lbl-code">
          <bdi>{patient.fileNo}</bdi> · طوارئ <bdi>{caseNo}</bdi>
        </div>
        {patient.birthDate ? (
          <div>
            تاريخ الميلاد: <bdi>{formatDate(patient.birthDate)}</bdi>
          </div>
        ) : null}
      </div>
    </PrintPortal>
  );
}
