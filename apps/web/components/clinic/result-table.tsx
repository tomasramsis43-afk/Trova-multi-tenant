'use client';

import { tr } from '../../lib/i18n';
import type { Order, ResultFlag, ResultLine } from './data';
import { FLAG, rangeText } from './lab-values';

export function FlagBadge({ flag }: { flag: ResultFlag | null }) {
  if (!flag) return null;
  return <span className={`t-badge ${FLAG[flag].tone}`}>{tr(FLAG[flag].text)}</span>;
}

/** Whether a result is preliminary, verified or corrected, and whether it is critical. */
export function ResultBadges({ order }: { order: Order }) {
  return (
    <>
      {order.status === 'done' ? (
        order.verifiedAt ? (
          <span className="t-badge is-ok">{tr('معتمدة')}</span>
        ) : (
          <span className="t-badge is-warn">{tr('نتيجة أولية')}</span>
        )
      ) : null}{' '}
      {order.correctedAt ? <span className="t-badge is-info">{tr('نتيجة معدلة')}</span> : null}{' '}
      {order.critical ? <span className="t-badge is-bad">{tr('قيمة حرجة')}</span> : null}
    </>
  );
}

export function ResultTable({ lines }: { lines: ResultLine[] }) {
  if (!lines.length) return null;
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('البند')}</th>
            <th>{tr('النتيجة')}</th>
            <th>{tr('الوحدة')}</th>
            <th>{tr('المعدل الطبيعي')}</th>
            <th>{tr('التقييم')}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.name}>
              <td data-label={tr('البند')} className="c-title">
                {l.name}
              </td>
              <td data-label={tr('النتيجة')}>
                <bdi>{l.value}</bdi>
              </td>
              <td data-label={tr('الوحدة')}>
                <bdi>{l.unit}</bdi>
              </td>
              <td data-label={tr('المعدل الطبيعي')}>
                <bdi>{rangeText(l, tr('حتى'), tr('بدءًا من'))}</bdi>
              </td>
              <td data-label={tr('التقييم')}>
                <FlagBadge flag={l.flag} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
