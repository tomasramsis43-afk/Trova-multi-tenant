'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { orderTitleText } from '../../lib/pos/orders';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ThemeToggle } from '../../app/theme-toggle';
import { Alert, Loading } from '../ui';
import { BranchPicker } from './branch-picker';
import {
  LINE_STATUS,
  minutesSince,
  R,
  useBranch,
  useLive,
  useRun,
  type KitchenLine,
  type LineStatus,
  type Named,
  type Ticket,
} from './data';
import { beep, unlockSound } from './sound';
import { tr, trx } from '../../lib/i18n';

const STATION_KEY = 'trova-kitchen-station';
const SOUND_KEY = 'trova-kitchen-sound';
/** Minutes after which a ticket turns amber, then red. */
const LATE = 10;
const VERY_LATE = 20;

type Target = 'preparing' | 'ready' | 'sent';
type Move = { ids: string[]; status: Target };

const ticketKey = (t: Ticket) => `${t.orderId}:${t.round}`;
/** One tap moves a line on; a tap on a ready one takes it back. */
const next = (s: LineStatus): Target => (s === 'preparing' ? 'ready' : 'preparing');

function stored(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* lasts for this page only */
  }
}

export function KitchenScreen() {
  const { access } = useSession();
  const allowed = access.modules.includes('restaurant') && can(access, 'restaurant.kitchen.manage');
  const { branches, branchId, choose, error: branchError } = useBranch();
  const [stationId, setStationId] = useState('');
  const [sound, setSound] = useState(false);
  useEffect(() => {
    setStationId(stored(STATION_KEY));
    setSound(stored(SOUND_KEY) === '1');
  }, []);
  const stations = useLive(() => api<Named[]>(`${R}/stations`), allowed ? 'stations' : null);
  // A station deleted since it was chosen must not leave an empty screen.
  const station = stations.data?.some((s) => s.id === stationId) ? stationId : '';
  const query = new URLSearchParams({
    branchId: branchId ?? '',
    ...(station ? { stationId: station } : {}),
  }).toString();
  const tickets = useLive(
    () => api<Ticket[]>(`${R}/kitchen?${query}`),
    allowed && branchId && stations.data ? query : null,
    5_000,
  );
  const { busy, error, run } = useRun();
  const [undo, setUndo] = useState<Move[]>([]);

  const known = useRef<{ query: string; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (!tickets.data) return;
    // Per dish, so that calling for a held course is heard too.
    const keys = new Set(
      tickets.data.flatMap((t) =>
        t.lines.filter((l) => !l.held && l.status !== 'cancelled').map((l) => l.id),
      ),
    );
    const before = known.current;
    known.current = { query, keys };
    if (sound && before?.query === query && [...keys].some((k) => !before.keys.has(k))) beep();
  }, [tickets.data, query, sound]);

  async function move(lines: KitchenLine[], status: Target) {
    const moving = lines.filter((l) => l.status !== status);
    if (!moving.length) return;
    // What each line was, so that the step can be taken back.
    const back = (['sent', 'preparing', 'ready'] as const)
      .map((s) => ({ status: s, ids: moving.filter((l) => l.status === s).map((l) => l.id) }))
      .filter((m) => m.ids.length);
    const ok = await run(() =>
      api(`${R}/kitchen/lines`, {
        method: 'POST',
        body: { lineIds: moving.map((l) => l.id), status },
      }),
    );
    if (ok) setUndo(back);
    tickets.reload();
  }

  async function takeBack() {
    const ok = await run(async () => {
      for (const m of undo) {
        await api(`${R}/kitchen/lines`, {
          method: 'POST',
          body: { lineIds: m.ids, status: m.status },
        });
      }
    });
    if (ok) setUndo([]);
    tickets.reload();
  }

  function toggleSound() {
    const on = !sound;
    // Browsers only allow sound that a tap started.
    if (on) unlockSound();
    setSound(on);
    store(SOUND_KEY, on ? '1' : '0');
  }

  return (
    <div className="rs-kitchen">
      <header className="rs-kitchen-top">
        <h1>{tr('شاشة المطبخ')}</h1>
        <BranchPicker branches={branches} value={branchId} onChange={choose} />
        {stations.data?.length ? (
          <select
            className="t-select rs-branch"
            aria-label={tr('المحطة')}
            value={station}
            onChange={(e) => {
              setStationId(e.target.value);
              store(STATION_KEY, e.target.value);
            }}
          >
            <option value="">{tr('كل المحطات')}</option>
            {stations.data.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : null}
        <span className="t-push" />
        {undo.length ? (
          <button
            type="button"
            className="t-btn t-btn-secondary rs-touch"
            disabled={busy}
            onClick={() => void takeBack()}
          >
            {tr('تراجع')}
          </button>
        ) : null}
        <button
          type="button"
          className="t-btn t-btn-secondary rs-touch"
          aria-pressed={sound}
          onClick={toggleSound}
        >
          {sound ? tr('الصوت يعمل') : tr('تشغيل الصوت')}
        </button>
        <ThemeToggle />
        <Link href="/" className="t-btn t-btn-ghost rs-touch">
          {tr('خروج')}
        </Link>
      </header>
      {!allowed ? (
        <Alert tone="warn" title={tr('ليست لديك صلاحية شاشة المطبخ، أو قسم المطاعم غير مفعّل.')} />
      ) : (
        <>
          {(branchError ?? stations.error ?? tickets.error) ? (
            <Alert tone="bad" title={tr('انقطع الاتصال. قد لا تظهر أحدث الطلبات.')}>
              {branchError ?? stations.error ?? tickets.error}
            </Alert>
          ) : null}
          {error ? <Alert tone="bad" title={error} /> : null}
          {!tickets.data ? (
            tickets.error || branchError || stations.error ? null : (
              <Loading />
            )
          ) : tickets.data.length ? (
            <div className="rs-board">
              {tickets.data.map((t) => (
                <TicketCard key={ticketKey(t)} ticket={t} busy={busy} onMove={move} />
              ))}
            </div>
          ) : (
            <p className="rs-empty">{tr('لا توجد طلبات في المطبخ الآن')}</p>
          )}
        </>
      )}
    </div>
  );
}

function TicketCard({
  ticket: t,
  busy,
  onMove,
}: {
  ticket: Ticket;
  busy: boolean;
  onMove: (lines: KitchenLine[], status: Target) => void;
}) {
  const age = minutesSince(t.sentAt);
  const live = t.lines.filter((l) => l.status !== 'cancelled');
  const startable = live.filter((l) => !l.held);
  const waiting = startable.filter((l) => l.status !== 'ready');
  // A ticket that only holds a later course is not late.
  const tone = !waiting.length
    ? startable.length < live.length
      ? 'ok'
      : 'done'
    : age >= VERY_LATE
      ? 'bad'
      : age >= LATE
        ? 'warn'
        : 'ok';
  const title = orderTitleText(t);
  return (
    <article className="rs-card" data-age={tone} aria-label={title}>
      <header>
        <b>{title}</b>
        <span className="t-push">
          {trx('{age} د', { age: <span className="t-num">{age}</span> })}
        </span>
      </header>
      {t.notes ? <p className="rs-notes">{t.notes}</p> : null}
      {t.lines.map((l) => (
        <button
          type="button"
          key={l.id}
          className="rs-kline"
          data-status={l.status}
          disabled={busy || l.status === 'cancelled' || l.held}
          onClick={() => onMove([l], next(l.status))}
        >
          <b className="t-num">{l.qty}×</b>
          <span className="rs-grow">
            <b>{l.name}</b>
            {l.options.length ? <span>{l.options.join(tr('، '))}</span> : null}
            {l.note ? <span className="rs-notes">{l.note}</span> : null}
          </span>
          <span className={`t-badge ${l.held ? '' : LINE_STATUS[l.status].tone}`}>
            {l.held && l.status !== 'cancelled'
              ? tr('مؤجل')
              : l.status === 'sent'
                ? tr('جديد', undefined, 'kitchen')
                : tr(LINE_STATUS[l.status].text)}
          </span>
        </button>
      ))}
      {waiting.length ? (
        <button
          type="button"
          className="t-btn t-btn-primary rs-touch"
          disabled={busy}
          onClick={() => onMove(startable, 'ready')}
        >
          {tr('الكل جاهز')}
        </button>
      ) : null}
    </article>
  );
}
