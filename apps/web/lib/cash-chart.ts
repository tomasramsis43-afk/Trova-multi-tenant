// Where things go on the timeline. Pixels only: every amount shown comes from the decimal
// strings in lib/cash-timeline.
// Time follows the reading direction: in Arabic the past is on the right and the future on
// the left; in English the whole picture is mirrored.

import {
  breakDay,
  daysBetween,
  signedMoney,
  steps,
  type CashEvent,
  type CashTimeline,
  type Step,
} from './cash-timeline';
import { sum, toScaled } from './ledger';
import { isEn } from './i18n';

export const CHART_HEIGHT = 320;
const TOP = 72;
const BOTTOM = 84;
const EDGE = 40;
/** Room between the today mark and the first coming point. */
const AFTER_TODAY = 56;

export interface Point {
  key: string;
  side: 'past' | 'today' | 'future';
  x: number;
  y: number;
  events: CashEvent[];
  /** Net of the events. */
  amount: string;
  /** The balance after them. */
  after: string;
  /** Diameter of the pressable square. */
  hit: number;
}

export interface AmountLabel {
  key: string;
  text: string;
  x: number;
  y: number;
}

export interface Layout {
  points: Point[];
  pastPath: string;
  futurePath: string;
  todayX: number;
  limitY: number | null;
  /** Where "under the limit" starts: the limit, or zero when the balance goes under it. */
  floorY: number | null;
  /** Left to right (English): the past on the left, the future on the right. */
  mirrored: boolean;
}

const num = (v: string) => Number(v);
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

interface Raw {
  x: number;
  list: Step[];
}

/** Neighbours whose buttons would cover each other become one point. */
function merge(raw: Raw[], min: number): Raw[] {
  const out: Raw[] = [];
  for (const item of raw) {
    const last = out[out.length - 1];
    if (last && Math.abs(item.x - last.x) < min) last.list.push(...item.list);
    else out.push({ x: item.x, list: [...item.list] });
  }
  return out;
}

export function layout(t: CashTimeline, width: number): Layout {
  const todayX = Math.round(width / 2);
  const past = steps(t.opening, t.past);
  const future = steps(t.balance, t.upcoming);

  const values = [t.opening, t.balance, ...past.map((s) => s.after), ...future.map((s) => s.after)];
  const numbers = values.map(num);
  if (t.safeLimit !== null) numbers.push(num(t.safeLimit));
  let low = Math.min(...numbers);
  let high = Math.max(...numbers);
  if (high === low) {
    high += 1;
    low -= 1;
  }
  const y = (v: string) =>
    Math.round(TOP + ((high - num(v)) / (high - low)) * (CHART_HEIGHT - TOP - BOTTOM));

  // Each half covers only as far as there is something to show.
  const ahead = t.upcoming.reduce((n, e) => Math.max(n, daysBetween(t.date, e.date)), 0);
  const back = t.past.reduce((n, e) => Math.max(n, daysBetween(e.date, t.date)), 0);
  const pastDays = clamp(back + 1, 8, 15);
  const futureDays = clamp(ahead + 1, 8, 31);
  const pastRoom = width - EDGE - todayX;
  const futureRoom = todayX - EDGE - AFTER_TODAY;
  const pastX = (date: string) =>
    Math.round(todayX + (daysBetween(date, t.date) / pastDays) * pastRoom);
  const futureX = (date: string) =>
    Math.round(todayX - AFTER_TODAY - (daysBetween(t.date, date) / futureDays) * futureRoom);

  // Past dates before today, oldest (rightmost) first; today's own stand in the middle.
  const earlier = past.filter((s) => s.event.date < t.date);
  const now = past.filter((s) => s.event.date >= t.date);
  const group = (list: Step[], x: (d: string) => number, room: number) => {
    const raw = list.map((s) => ({ x: x(s.event.date), list: [s] }));
    const days = new Set(list.map((s) => s.event.date)).size;
    const min = days * 46 <= room ? 46 : 26;
    return { min, raw: merge(raw, min) };
  };
  const before = group(earlier, pastX, pastRoom);
  const after = group(future, futureX, futureRoom);
  // A past point too close to today's mark steps away from it.
  for (const r of before.raw) r.x = Math.max(r.x, todayX + 46);
  before.raw = merge(before.raw, before.min);

  const point = (side: Point['side'], r: Raw, hit: number): Point => {
    const last = r.list[r.list.length - 1]!;
    return {
      key: side === 'today' ? 'today' : r.list[0]!.event.key,
      side,
      x: r.x,
      y: y(last.after),
      events: r.list.map((s) => s.event),
      amount: sum(r.list.map((s) => s.event.amount)),
      after: last.after,
      hit,
    };
  };
  const today: Point = now.length
    ? point('today', { x: todayX, list: now }, 46)
    : {
        key: 'today',
        side: 'today',
        x: todayX,
        y: y(t.balance),
        events: [],
        amount: '0',
        after: t.balance,
        hit: 46,
      };
  const points = [
    ...before.raw.map((r) => point('past', r, Math.min(before.min, 44))),
    today,
    ...after.raw.map((r) => point('future', r, Math.min(after.min, 44))),
  ];

  // Everything above is placed right to left; English reads it the other way round.
  const mirrored = isEn();
  const X = (x: number) => (mirrored ? width - x : x);

  // Step lines: flat until a point, then down or up to the balance after it.
  const path = (x0: number, y0: number, list: Point[], end?: number) => {
    let d = `M ${X(x0)} ${y0}`;
    let level = y0;
    for (const p of list) {
      d += ` L ${X(p.x)} ${level} L ${X(p.x)} ${p.y}`;
      level = p.y;
    }
    return end === undefined ? d : `${d} L ${X(end)} ${level}`;
  };
  const oldest = Math.min(width - 12, (before.raw[0]?.x ?? todayX + pastRoom / 2) + 48);
  const pastPath = path(
    oldest,
    y(t.opening),
    points.filter((p) => p.side !== 'future'),
  );
  const coming = points.filter((p) => p.side === 'future');
  const furthest = Math.max(12, (coming[coming.length - 1]?.x ?? todayX / 2) - 64);
  const futurePath = path(todayX, y(t.balance), coming, furthest);

  const limitY = t.safeLimit === null ? null : y(t.safeLimit);
  return {
    points: mirrored ? points.map((p) => ({ ...p, x: X(p.x) })) : points,
    pastPath,
    futurePath,
    todayX: X(todayX),
    mirrored,
    limitY,
    floorY: limitY ?? (low < 0 ? y('0') : null),
  };
}

export function labelText(p: Point): string {
  return toScaled(p.amount) === 0n ? '' : signedMoney(p.amount);
}

/** Amounts above money in and below money out. One that would collide is left out. */
export function amountLabels(plan: Layout, width: number, first: string): AmountLabel[] {
  type Box = { l: number; r: number; t: number; b: number };
  const hits = (a: Box, b: Box) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  const taken: Box[] = plan.points.map((p) => ({
    l: p.x - 13,
    r: p.x + 13,
    t: p.y - 13,
    b: p.y + 13,
  }));
  // The limit's own label (on the future's side) and the word under the today mark.
  const limitLeft = plan.mirrored ? width - 170 : 0;
  taken.push({ l: limitLeft, r: limitLeft + 170, t: CHART_HEIGHT - 34, b: CHART_HEIGHT });
  taken.push({ l: plan.todayX, r: plan.todayX + 50, t: CHART_HEIGHT - 30, b: CHART_HEIGHT });
  const order = [...plan.points].sort((a, b) => Number(b.key === first) - Number(a.key === first));
  const out: AmountLabel[] = [];
  for (const p of order) {
    const text = labelText(p);
    if (!text) continue;
    const flagged = p.events.some((e) => e.overdue || e.estimated);
    const w = Math.max(text.length * 8, flagged ? 48 : 0) + 6;
    const h = flagged ? 36 : 18;
    // Today's amount stands beside the today line, not across it.
    const beside = (w / 2 + 8) * (plan.mirrored ? 1 : -1);
    const centre = p.side === 'today' ? p.x + beside : p.x;
    const x = clamp(centre, w / 2 + 2, width - w / 2 - 2);
    const top = toScaled(p.amount) < 0n ? p.y + 14 : p.y - 14 - h;
    const box = { l: x - w / 2, r: x + w / 2, t: top, b: top + h };
    if (taken.some((other) => hits(box, other))) continue;
    taken.push(box);
    out.push({ key: p.key, text, x, y: top });
  }
  return out;
}

/** The point that breaks the limit, else the next coming one, else today. */
export function defaultKey(t: CashTimeline, points: Point[]): string {
  const broken = breakDay(t);
  const coming = points.filter((p) => p.side === 'future');
  const at = broken
    ? coming.find((p) => p.events.some((e) => e.date === broken.date && e.amount.startsWith('-')))
    : coming[0];
  return at?.key ?? 'today';
}
