'use client';

import { useState } from 'react';
import { defaultKey } from '../../lib/cash-chart';
import type { CashTimeline } from '../../lib/cash-timeline';
import type { Access } from '../../lib/nav';
import { CashList } from './cash-list';
import { EventCard } from './event-card';
import { TimelineChart, useLayout } from './timeline-chart';
import { tr } from '../../lib/i18n';

/** The wide view: the chart with its card beside the decisions, or the same events as a list. */
export function Timeline({
  data,
  access,
  children,
}: {
  data: CashTimeline;
  access: Access;
  children: React.ReactNode;
}) {
  const [asList, setAsList] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const { ref, width, plan } = useLayout(data);
  const selected = plan.points.find((p) => p.key === chosen)?.key ?? defaultKey(data, plan.points);
  const point = plan.points.find((p) => p.key === selected)!;
  return (
    <>
      <section className="t-panel t-tl-panel" aria-label={tr('ما حدث وما هو قادم')}>
        <button
          type="button"
          className="t-linkbtn t-tl-toggle"
          aria-pressed={asList}
          onClick={() => setAsList(!asList)}
        >
          {asList ? tr('عرض كخط زمني') : tr('عرض كقائمة')}
        </button>
        {/* Kept in the page while hidden, so its width is still measured. */}
        <div hidden={asList}>
          <TimelineChart
            data={data}
            plan={plan}
            width={width}
            boxRef={ref}
            selected={selected}
            onSelect={setChosen}
          />
        </div>
        {asList ? <CashList data={data} access={access} /> : null}
      </section>
      <div className="t-today-cols">
        {asList ? null : <EventCard data={data} point={point} access={access} />}
        {children}
      </div>
    </>
  );
}
