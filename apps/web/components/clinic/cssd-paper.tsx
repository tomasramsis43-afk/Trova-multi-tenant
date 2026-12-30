'use client';

import { code128, QUIET_MODULES } from '../../lib/barcode';
import { formatDate, formatDateTime } from '../../lib/format';
import { useSeller } from '../print/a4-document';
import { PrintPortal } from '../print/print-portal';
import {
  BLOCKED,
  LOAD_STATUS,
  SET_STATE,
  sterileNow,
  type LoadFile,
  type SetRow,
} from './cssd-data';

/** A 70×35 mm label of a set, in Arabic whatever the screen's language. */
export function SetLabel({ set: s }: { set: SetRow }) {
  const bars = code128(s.code) ?? '';
  return (
    <PrintPortal page="size: 70mm 35mm; margin: 0;">
      <div className="lbl lbl-roll" style={{ width: '70mm', height: '35mm' }}>
        <div className="lbl-name">{s.name}</div>
        <svg
          viewBox={`0 0 ${bars.length + 2 * QUIET_MODULES} 1`}
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          style={{ width: '55mm', height: '8mm' }}
          aria-hidden="true"
        >
          {[...bars.matchAll(/1+/g)].map((m) => (
            <rect key={m.index} x={m.index + QUIET_MODULES} width={m[0].length} height="1" />
          ))}
        </svg>
        <div className="lbl-code">
          <bdi dir="ltr">{s.code}</bdi>
          {s.cycle === null ? null : (
            <>
              {' '}
              · دورة <bdi dir="ltr">{s.cycle}</bdi>
            </>
          )}
        </div>
        <div>
          {s.blocked ? (
            BLOCKED[s.blocked]
          ) : sterileNow(s) && s.sterileUntil ? (
            <>
              معقّم، صالح حتى <bdi dir="ltr">{formatDate(s.sterileUntil)}</bdi>
            </>
          ) : (
            SET_STATE[s.state].text
          )}
        </div>
      </div>
    </PrintPortal>
  );
}

const passed = (v: boolean | null) => (v === null ? 'لم يُقرأ' : v ? 'ناجح' : 'فاشل');

/** The load report on A4, in Arabic whatever the screen's language. */
export function LoadPaper({ load: l }: { load: LoadFile }) {
  const seller = useSeller();
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4" style={{ fontSize: '10pt' }}>
        <p>{seller.tradeName ?? seller.legalName}</p>
        <h1>
          تقرير دورة تعقيم رقم <bdi dir="ltr">{l.cycleNo}</bdi>
        </h1>
        <p>
          <bdi>{l.sterilizer}</bdi> · <bdi>{l.programme}</bdi> ·{' '}
          <bdi dir="ltr">{formatDate(l.date)}</bdi> · المشغّل: <bdi>{l.operator}</bdi> · الحالة:{' '}
          {LOAD_STATUS[l.status].text}
        </p>
        <p>
          الحرارة: <bdi dir="ltr">{l.temperature ?? '—'}</bdi> · الزمن (دقيقة):{' '}
          <bdi dir="ltr">{l.minutes ?? '—'}</bdi> · الضغط (كيلوباسكال):{' '}
          <bdi dir="ltr">{l.pressureKpa ?? '—'}</bdi>
        </p>
        <p>
          المؤشر الفيزيائي: {passed(l.physicalPass)} · المؤشر الكيميائي: {passed(l.chemicalPass)} ·
          المؤشر الحيوي: {passed(l.biologicalPass)}
          {l.biologicalAt ? (
            <>
              {' '}
              (<bdi>{l.biologicalBy}</bdi> <bdi dir="ltr">{formatDateTime(l.biologicalAt)}</bdi>)
            </>
          ) : null}
        </p>
        <table className="a4-lines">
          <thead>
            <tr>
              <th>الرمز</th>
              <th className="a4-item">الطقم</th>
            </tr>
          </thead>
          <tbody>
            {/* A recalled set has left the load: what was in it is still its own record. */}
            {l.sets.map((s) => (
              <tr key={s.id}>
                <td>
                  <bdi dir="ltr">{s.code}</bdi>
                </td>
                <td className="a4-item">{s.name}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {l.status === 'failed' && l.uses.length ? (
          <>
            <h2>من وصلتهم أطقم هذه الدورة</h2>
            {l.uses.map((u) => (
              <div key={u.id}>
                <bdi dir="ltr">{u.set}</bdi> ·{' '}
                {u.operation ? (
                  <>
                    <bdi>{u.operation.patient}</bdi> · <bdi dir="ltr">{u.operation.fileNo}</bdi> ·{' '}
                    <bdi dir="ltr">{formatDate(u.operation.date)}</bdi>
                  </>
                ) : (
                  <bdi>{u.ward}</bdi>
                )}{' '}
                · {u.usedAt ? 'استُخدم' : u.returnedUnused ? 'أُعيد دون فتح' : 'لم يُسجَّل استخدامه'}
              </div>
            ))}
          </>
        ) : null}
        <p>توقيع المسؤول: ....................</p>
      </div>
    </PrintPortal>
  );
}
