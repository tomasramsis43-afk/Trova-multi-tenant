import { tr } from '../../lib/i18n';
/** A thin bar: how much of something is used or finished. */
export function Meter({ percent, label, bad }: { percent: number; label: string; bad?: boolean }) {
  return (
    <div
      className={`t-meter${bad ? ' is-bad' : ''}`}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(100, Math.max(0, percent))}
    >
      <i style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  );
}

export function TaskProgress({ done, total }: { done: number; total: number }) {
  return (
    <div style={{ display: 'grid', gap: 4, minWidth: 90 }}>
      <Meter percent={total ? Math.round((done / total) * 100) : 0} label={tr('المهام المنتهية')} />
      <span className="t-sub">
        <span className="t-num">
          {done}/{total}
        </span>{' '}
        {tr('مهمة', undefined, total === 1 ? undefined : 'count')}
      </span>
    </div>
  );
}
