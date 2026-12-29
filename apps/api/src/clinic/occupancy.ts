/**
 * When an operation holds its room and its people, in minutes of the company's own wall clock
 * counted from 1970, so that one crossing midnight is one span. Pure.
 */
export interface Span {
  from: number;
  to: number;
}

/** `date` is a calendar day at UTC midnight. */
export const absolute = (date: Date, minute: number): number =>
  (date.getTime() / 86_400_000) * 1440 + minute;

export const minuteOfDay = (at: number): number => ((at % 1440) + 1440) % 1440;

export const dayOfMinute = (at: number): string =>
  new Date(Math.floor(at / 1440) * 86_400_000).toISOString().slice(0, 10);

export interface Timed {
  status: 'scheduled' | 'in_progress' | 'done' | 'cancelled';
  date: Date;
  startMinute: number | null;
  durationMinutes: number | null;
  /** Actual times, already on the wall clock. */
  started: number | null;
  ended: number | null;
}

/** Null: nothing to hold, an operation with no time of day. `now` keeps a running one held. */
export function spanOf(o: Timed, now: number): Span | null {
  const from = o.startMinute === null ? null : absolute(o.date, o.startMinute);
  const planned =
    from === null || o.durationMinutes === null ? null : { from, to: from + o.durationMinutes };
  if (o.status === 'done' && o.started !== null && o.ended !== null) {
    return { from: o.started, to: o.ended };
  }
  if (o.status !== 'in_progress' || o.started === null) return planned;
  return {
    from: Math.min(planned?.from ?? o.started, o.started),
    // Past its planned end it is held until now, the current minute included.
    to: Math.max(planned?.to ?? 0, o.started + (o.durationMinutes ?? 0), now + 1),
  };
}

/** Ends that touch do not overlap. `gap` is the cleaning time a room needs between two. */
export const overlaps = (a: Span, b: Span, gap = 0): boolean =>
  a.from < b.to + gap && b.from < a.to + gap;
