'use client';

import Link from 'next/link';
import { useState } from 'react';
import { currencyLabel } from '../../lib/format';
import {
  dayMonth,
  eventAction,
  eventFlags,
  eventNote,
  eventTitle,
  isOut,
  money,
  signedMoney,
  type CashEvent,
  type CashTimeline,
} from '../../lib/cash-timeline';
import type { Access } from '../../lib/nav';

const SHOWN = 3;

function Row({ event, ahead, access }: { event: CashEvent; ahead: boolean; access: Access }) {
  const [open, setOpen] = useState(false);
  const action = eventAction(event, access);
  const flags = eventFlags(event);
  return (
    <li
      className={`t-cl-row ${isOut(event.amount) ? 'is-out' : 'is-in'}${ahead ? ' is-ahead' : ''}`}
    >
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="t-cl-dot" aria-hidden="true" />
        <span className="t-grow">
          <span className="t-cl-title">{eventTitle(event)}</span>
          <span className="t-cl-date">
            {[dayMonth(event.date), ...flags, ahead ? 'متوقع' : null].filter(Boolean).join('، ')}
          </span>
        </span>
        <span className="t-cl-amount" dir="ltr">
          {signedMoney(event.amount)}
        </span>
      </button>
      {open ? (
        <div className="t-cl-more">
          <span>{eventNote(event)}</span>
          {action ? (
            <Link className="t-btn t-btn-secondary t-btn-sm" href={action.href}>
              {action.label}
            </Link>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** The timeline as a list: the future on top, today in the middle, the past below. */
export function CashList({ data, access }: { data: CashTimeline; access: Access }) {
  const [allAhead, setAllAhead] = useState(false);
  const [allPast, setAllPast] = useState(false);
  // Nearest to today on the side of the today card, on both sides.
  const ahead = (allAhead ? data.upcoming : data.upcoming.slice(0, SHOWN)).slice().reverse();
  const newest = data.past.slice().reverse();
  const past = allPast ? newest : newest.slice(0, SHOWN);
  return (
    <div className="t-cl">
      {data.upcoming.length > SHOWN && !allAhead ? (
        <button type="button" className="t-cl-all" onClick={() => setAllAhead(true)}>
          المزيد مما هو قادم ({data.upcoming.length - SHOWN})
        </button>
      ) : null}
      <ul aria-label="ما هو قادم">
        {ahead.map((e) => (
          <Row key={e.key} event={e} ahead access={access} />
        ))}
      </ul>
      {data.upcoming.length === 0 ? <p className="t-muted">لا توجد مستحقات قادمة.</p> : null}
      <div className="t-cl-today">
        <span>اليوم {dayMonth(data.date)}</span>
        <b>
          {money(data.balance)} {currencyLabel(data.currency)}
        </b>
      </div>
      <ul aria-label="ما حدث">
        {past.map((e) => (
          <Row key={e.key} event={e} ahead={false} access={access} />
        ))}
      </ul>
      {data.past.length === 0 ? <p className="t-muted">لا توجد حركة في آخر أسبوعين.</p> : null}
      {data.past.length > SHOWN && !allPast ? (
        <button type="button" className="t-cl-all" onClick={() => setAllPast(true)}>
          المزيد مما حدث ({data.past.length - SHOWN})
        </button>
      ) : null}
    </div>
  );
}
