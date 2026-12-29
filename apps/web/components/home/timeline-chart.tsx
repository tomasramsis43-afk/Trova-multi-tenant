'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { amountLabels, CHART_HEIGHT, type Layout, layout } from '../../lib/cash-chart';
import { eventFlags, money, type CashTimeline } from '../../lib/cash-timeline';
import { pointLabel } from './point-text';
import { tr } from '../../lib/i18n';

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => el.clientWidth && setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { ref, width };
}

export function useLayout(t: CashTimeline) {
  const { ref, width } = useWidth();
  return { ref, width, plan: layout(t, width) };
}

export function TimelineChart({
  data,
  plan,
  width,
  boxRef,
  selected,
  onSelect,
}: {
  data: CashTimeline;
  plan: Layout;
  width: number;
  boxRef: React.RefObject<HTMLDivElement | null>;
  selected: string;
  onSelect: (key: string) => void;
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const labels = amountLabels(plan, width, selected);

  // The arrow that points the way time runs moves forward.
  const forward = plan.mirrored ? 'ArrowRight' : 'ArrowLeft';
  const backward = plan.mirrored ? 'ArrowLeft' : 'ArrowRight';
  const dir = plan.mirrored ? 'ltr' : 'rtl';
  function onKey(e: KeyboardEvent, i: number) {
    const last = plan.points.length - 1;
    const next =
      e.key === forward
        ? Math.min(last, i + 1)
        : e.key === backward
          ? Math.max(0, i - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    const key = plan.points[next]!.key;
    onSelect(key);
    buttons.current.get(key)?.focus();
  }

  const bottom = CHART_HEIGHT - 26;
  return (
    <div className="t-tl" ref={boxRef}>
      <div className="t-tl-heads">
        <span>{tr('ما حدث')}</span>
        <span>{tr('ما هو قادم')}</span>
      </div>
      <div
        className="t-tl-plot"
        dir="ltr"
        role="group"
        aria-label={tr('مسار التدفق النقدي')}
        style={{ height: CHART_HEIGHT }}
      >
        <svg width="100%" height={CHART_HEIGHT} aria-hidden="true">
          {plan.floorY !== null ? (
            <rect
              className="t-tl-tint"
              x={plan.mirrored ? plan.todayX : 0}
              y={plan.floorY}
              width={plan.mirrored ? width - plan.todayX : plan.todayX}
              height={Math.max(0, bottom - plan.floorY)}
            />
          ) : null}
          {plan.limitY !== null ? (
            <line className="t-tl-limit" x1="0" x2={width} y1={plan.limitY} y2={plan.limitY} />
          ) : null}
          <line className="t-tl-today" x1={plan.todayX} x2={plan.todayX} y1="4" y2={bottom} />
          <path className="t-tl-past" d={plan.pastPath} />
          <path className="t-tl-future" d={plan.futurePath} />
        </svg>
        {data.safeLimit !== null ? (
          <span className="t-tl-limitname" dir={dir}>
            {tr('الحد الأدنى للسيولة {money}', { money: money(data.safeLimit) })}
          </span>
        ) : null}
        <span className="t-tl-todayname" dir={dir} style={{ left: plan.todayX + 8 }}>
          {tr('اليوم')}
        </span>
        {labels.map((l) => {
          const p = plan.points.find((x) => x.key === l.key)!;
          const flags = [...new Set(p.events.flatMap(eventFlags))];
          return (
            <span
              key={l.key}
              className={`t-tl-amount ${p.amount.startsWith('-') ? 'is-out' : 'is-in'}`}
              aria-hidden="true"
              style={{ left: l.x, top: l.y }}
            >
              <span dir="ltr">{l.text}</span>
              {flags.length ? <span dir={dir}>{flags.join(tr('، '))}</span> : null}
            </span>
          );
        })}
        {plan.points.map((p, i) => (
          <button
            key={p.key}
            ref={(el) => {
              if (el) buttons.current.set(p.key, el);
              else buttons.current.delete(p.key);
            }}
            type="button"
            className={[
              't-tl-point',
              p.amount.startsWith('-') ? 'is-out' : 'is-in',
              p.side === 'future' ? 'is-ahead' : '',
            ].join(' ')}
            style={{ left: p.x - p.hit / 2, top: p.y - p.hit / 2, width: p.hit, height: p.hit }}
            aria-pressed={p.key === selected}
            aria-label={pointLabel(p, data.date)}
            title={pointLabel(p, data.date)}
            onClick={() => onSelect(p.key)}
            onKeyDown={(e) => onKey(e, i)}
          >
            <span className="t-tl-dot" />
          </button>
        ))}
      </div>
    </div>
  );
}
