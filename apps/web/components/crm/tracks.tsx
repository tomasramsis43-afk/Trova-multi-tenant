'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  memo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { currencyLabel } from '../../lib/format';
import { today } from '../../lib/ledger';
import {
  dueState,
  isWaiting,
  largestValue,
  lineWidth,
  nextText,
  orderLeads,
} from '../../lib/leads';
import { useMoney } from '../sales/common';
import type { LeadList, LeadRow, Stage } from './data';
import { tr } from '../../lib/i18n';

const PHONE = '(max-width: 720px)';
const HINT = 't-track-hint';
/** More stages than this have no room for a header: each row names its own. */
const HEADER_MAX = 7;

/** The way the page reads, which decides which end a track starts from. */
const leftToRight = () => document.documentElement.dir === 'ltr';

function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const m = window.matchMedia?.(PHONE);
      m?.addEventListener('change', changed);
      return () => m?.removeEventListener('change', changed);
    },
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/** Where a point sits along the track, counted from its start (the right in Arabic, the left in English). */
const at = (i: number, stages: number): CSSProperties => ({
  insetInlineStart: `${(i / stages) * 100}%`,
});

interface Props {
  stages: Stage[];
  list: LeadList;
  /** Left out when the user may only look. */
  onMove?: (lead: LeadRow, stageId: string) => void;
  failed: { id: string; text: string } | null;
}

/** Each open opportunity as a line that has travelled as far as its stage. */
export function Tracks({ stages, list, onMove, failed }: Props) {
  const phone = usePhone();
  const { currency, money } = useMoney();
  const now = today();
  const largest = largestValue(list.rows);
  // One function for the life of the list, so that a row only redraws when it changed.
  const move = useRef(onMove);
  move.current = onMove;
  const [stable] = useState(
    () => (lead: LeadRow, stageId: string) => move.current?.(lead, stageId),
  );
  const named = stages.length <= HEADER_MAX;

  return (
    <div
      className="t-tracks"
      style={{ '--label': `min(100px, ${100 / stages.length}%)` } as CSSProperties}
    >
      {onMove && !phone ? (
        <p id={HINT} className="t-sr">
          {tr('الأسهم لاختيار المرحلة، وEnter للتأكيد، وEsc للإلغاء.')}
        </p>
      ) : null}
      {!phone && named ? (
        <div className="t-track-head" aria-hidden="true">
          <div className="t-track-cell">
            <div className="t-way">
              {[...stages.map((s) => s.name), tr('كسبناها')].map((name, i) => (
                <span key={i} className="t-way-label" style={at(i, stages.length)} title={name}>
                  {name}
                </span>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      <ul>
        {orderLeads(list.rows).map((lead) => (
          <Row
            key={lead.id}
            lead={lead}
            stages={stages}
            amount={lead.expectedValue ? money(lead.expectedValue) : null}
            currency={currencyLabel(currency)}
            width={lineWidth(lead.expectedValue, largest)}
            now={now}
            phone={phone}
            named={named}
            error={failed?.id === lead.id ? failed.text : null}
            onMove={onMove ? stable : undefined}
          />
        ))}
      </ul>
    </div>
  );
}

function RowView({
  lead,
  stages,
  amount,
  currency,
  width,
  now,
  phone,
  named,
  error,
  onMove,
}: {
  lead: LeadRow;
  stages: Stage[];
  amount: string | null;
  currency: string;
  width: number;
  now: string;
  phone: boolean;
  named: boolean;
  error: string | null;
  onMove?: (lead: LeadRow, stageId: string) => void;
}) {
  const index = Math.max(
    0,
    stages.findIndex((s) => s.id === lead.stageId),
  );
  const stage = stages[index]?.name ?? '';
  const due = dueState(lead.next?.dueDate, now);
  const move = (id: string) => {
    if (id !== lead.stageId) onMove?.(lead, id);
  };

  const who = (
    <div className="t-track-who">
      <Link href={`/crm/${lead.id}`}>{lead.title}</Link>
      <span>
        {lead.contactName ? tr('{contactName}، ', { contactName: lead.contactName }) : null}
        {amount ? (
          <>
            <span className="t-num">{amount}</span> {currency}
          </>
        ) : (
          tr('المبلغ لم يُحدد')
        )}
      </span>
    </div>
  );
  const next = (
    <span className="t-track-next" data-due={due}>
      {nextText(lead.next, now)}
    </span>
  );
  const rail = (
    <Rail
      lead={lead}
      stages={stages}
      index={index}
      width={width}
      compact={phone}
      name={!phone && !named}
      onMove={onMove && !phone ? move : undefined}
    />
  );

  return (
    <li className="t-track" data-waiting={isWaiting(lead, now) || undefined}>
      {who}
      <div className="t-track-cell">{rail}</div>
      {phone && !onMove ? (
        <p className="t-track-stage">{tr('المرحلة الحالية: {stage}', { stage })}</p>
      ) : null}
      {next}
      {phone && onMove ? (
        <label className="t-track-pick">
          <span>{tr('المرحلة')}</span>
          <select className="t-select" value={lead.stageId} onChange={(e) => move(e.target.value)}>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {error ? (
        <p className="t-track-error" role="alert">
          {tr('لم تُنقل الفرصة.')} {error}
        </p>
      ) : null}
    </li>
  );
}
const Row = memo(RowView);

/** The line itself, with its dots and the ring that marks where the opportunity stands. */
function Rail({
  lead,
  stages,
  index,
  width,
  compact,
  name,
  onMove,
}: {
  lead: LeadRow;
  stages: Stage[];
  index: number;
  width: number;
  compact: boolean;
  /** Write the stage under the ring. */
  name: boolean;
  onMove?: (stageId: string) => void;
}) {
  const router = useRouter();
  const rail = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const count = stages.length;
  const shown = preview ?? index;
  const shownName = stages[shown]?.name ?? tr('كسبناها');
  const href = `/crm/${lead.id}`;

  /** The nearest point to the pointer; `count` is the winning end. */
  const nearest = (x: number) => {
    const box = rail.current!.getBoundingClientRect();
    const from = leftToRight() ? x - box.left : box.right - x;
    const i = Math.round((from / (box.width || 1)) * count);
    return Math.min(count, Math.max(0, i));
  };
  const stop = () => {
    setDragging(false);
    setPreview(null);
  };
  const commit = (i: number) => {
    stop();
    // Winning has its own button on the opportunity's page: nothing is closed from here.
    if (i === count) router.push(href);
    else if (i !== index) onMove?.(stages[i]!.id);
  };

  const keys = (e: KeyboardEvent) => {
    // The arrow that points along the track goes on to the next stage.
    const along = leftToRight() ? -1 : 1;
    const step = { ArrowLeft: along, ArrowUp: 1, ArrowRight: -along, ArrowDown: -1 }[e.key];
    let to: number | null = null;
    if (step) to = Math.min(count - 1, Math.max(0, shown + step));
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = count - 1;
    else if (e.key === 'Enter' && preview !== null) commit(preview);
    else if (e.key === 'Escape') stop();
    else return;
    e.preventDefault();
    if (to !== null) setPreview(to);
  };

  const drag = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button > 0) return;
      e.preventDefault();
      e.currentTarget.focus();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDragging(true);
    },
    onPointerMove: (e: PointerEvent) => {
      if (dragging) setPreview(nearest(e.clientX));
    },
    onPointerUp: (e: PointerEvent) => {
      if (dragging) commit(nearest(e.clientX));
    },
    onPointerCancel: stop,
  };

  return (
    <div
      ref={rail}
      className={compact ? 't-way is-compact' : 't-way'}
      data-dragging={dragging || undefined}
      data-named={name || undefined}
    >
      <span className="t-way-base" />
      <span
        className="t-way-done"
        data-width={width}
        style={{ width: `${(shown / count) * 100}%`, height: width, marginTop: -width / 2 }}
      />
      {[...stages, null].map((s, i) => {
        const label = s?.name ?? tr('كسبناها');
        if (!onMove) {
          return <span key={i} className="t-way-dot" style={at(i, count)} title={label} />;
        }
        return s ? (
          <button
            key={i}
            type="button"
            tabIndex={-1}
            className="t-way-dot"
            style={at(i, count)}
            title={label}
            aria-label={tr('انقل إلى {label}', { label })}
            aria-current={i === index ? 'step' : undefined}
            onClick={() => onMove(s.id)}
          />
        ) : (
          <Link
            key={i}
            href={href}
            tabIndex={-1}
            className="t-way-dot"
            style={at(i, count)}
            title={tr('كسبناها: تُغلق من صفحة الفرصة')}
            aria-label={tr('كسبناها: افتح صفحة الفرصة لإغلاقها')}
          />
        );
      })}
      {onMove ? (
        <div
          className="t-way-ring"
          style={at(shown, count)}
          role="slider"
          tabIndex={0}
          aria-label={tr('مرحلة {title}', { title: lead.title })}
          aria-describedby={HINT}
          aria-orientation="horizontal"
          aria-valuemin={1}
          aria-valuemax={count}
          aria-valuenow={Math.min(shown + 1, count)}
          aria-valuetext={shownName}
          data-preview={preview !== null && preview !== index ? true : undefined}
          onKeyDown={keys}
          onBlur={stop}
          {...drag}
        />
      ) : (
        <span className="t-way-ring" style={at(shown, count)} aria-hidden="true" />
      )}
      {name ? (
        <span className="t-way-now" style={at(shown, count)} title={shownName} aria-hidden="true">
          {shownName}
        </span>
      ) : null}
      {!onMove && !compact ? (
        <span className="t-sr">{tr('المرحلة: {stage}', { stage: shownName })}</span>
      ) : null}
    </div>
  );
}
