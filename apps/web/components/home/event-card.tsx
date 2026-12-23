import Link from 'next/link';
import type { Point } from '../../lib/cash-chart';
import {
  eventAction,
  eventNote,
  eventTitle,
  money,
  signedMoney,
  type CashTimeline,
} from '../../lib/cash-timeline';
import type { Access } from '../../lib/nav';
import { pointTitle, pointWhen } from './point-text';
import { tr } from '../../lib/i18n';

/** The ink card under the timeline: what the chosen point is. */
export function EventCard({
  data,
  point,
  access,
}: {
  data: CashTimeline;
  point: Point;
  access: Access;
}) {
  const single = point.events.length === 1 ? point.events[0]! : null;
  const action = single ? eventAction(single, access) : null;
  const note = single
    ? eventNote(single)
    : point.events.length === 0
      ? tr('{when}، لا توجد حركة بعد', { when: pointWhen(point, data.date) })
      : pointWhen(point, data.date);
  return (
    <section className="t-today-card" aria-label={tr('تفاصيل النقطة المختارة')} aria-live="polite">
      <div className="t-today-card-main">
        <h2>{pointTitle(point)}</h2>
        <p>{note}</p>
        <p>
          {point.side === 'future' ? tr('الرصيد المتوقع بعدها') : tr('الرصيد بعدها')}{' '}
          {money(point.after)}
        </p>
      </div>
      <div className="t-today-card-side">
        {point.events.length ? (
          <span className="t-today-card-amount" dir="ltr">
            {signedMoney(point.amount)}
          </span>
        ) : null}
        {action ? (
          <Link className="t-today-card-act" href={action.href}>
            {action.label}
          </Link>
        ) : null}
      </div>
      {point.events.length > 1 ? (
        <ul className="t-today-card-list">
          {point.events.map((e) => {
            const link = eventAction(e, access);
            return (
              <li key={e.key}>
                <span className="t-grow">
                  <b>{eventTitle(e)}</b>
                  <small>{eventNote(e)}</small>
                </span>
                <span dir="ltr">{signedMoney(e.amount)}</span>
                {link ? (
                  <Link href={link.href} aria-label={`${link.label}: ${eventTitle(e)}`}>
                    {tr('افتح')}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
