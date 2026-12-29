'use client';

import { formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { NEWS_RISK } from '../../lib/labels';
import type { Watch } from './data';

/** The latest vital signs and late doses beside a patient in a bed. */
export function WatchBadges({ watch }: { watch: Watch | null | undefined }) {
  if (!watch) return null;
  const { vitals, overdue } = watch;
  return (
    <span className="t-row" style={{ flexWrap: 'wrap' }}>
      {vitals ? (
        <span className="t-muted">
          {tr('آخر علامات حيوية')}: <bdi>{formatDateTime(vitals.at)}</bdi>
        </span>
      ) : null}
      {vitals?.risk ? (
        <span className={`t-badge ${NEWS_RISK[vitals.risk].tone}`}>
          NEWS2 <bdi>{vitals.score}</bdi> · {tr(NEWS_RISK[vitals.risk].text)}
        </span>
      ) : null}
      {overdue ? (
        <span className="t-badge is-bad">{tr('جرعات متأخرة: {n}', { n: overdue })}</span>
      ) : null}
    </span>
  );
}
