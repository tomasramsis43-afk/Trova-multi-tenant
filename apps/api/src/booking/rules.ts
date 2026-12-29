export type Status = 'booked' | 'arrived' | 'in_room' | 'done' | 'cancelled' | 'no_show';

const NEXT: Record<Status, readonly Status[]> = {
  booked: ['arrived', 'cancelled', 'no_show'],
  // Back to booked undoes a mistaken arrival.
  arrived: ['in_room', 'cancelled', 'booked'],
  in_room: ['done', 'arrived'],
  done: [],
  cancelled: [],
  // Late, but here.
  no_show: ['arrived'],
};

export const canMove = (from: Status, to: Status): boolean => NEXT[from].includes(to);

export interface Span {
  startMinute: number;
  duration: number;
}

/** Touching ends do not clash: 10:00 for 20 minutes leaves 10:20 free. */
export const clashes = (wanted: Span, taken: readonly Span[]): boolean =>
  taken.some(
    (t) =>
      wanted.startMinute < t.startMinute + t.duration &&
      t.startMinute < wanted.startMinute + wanted.duration,
  );

/** A working period, or the part of a day someone is away. The end is not included. */
export interface Period {
  startMinute: number;
  endMinute: number;
}

/** Null minutes: the whole day. */
export interface Away {
  startMinute: number | null;
  endMinute: number | null;
}

/** 0 is Sunday, for a calendar date at UTC midnight. */
export const weekdayOf = (date: Date): number => date.getUTCDay();

export const periodsOverlap = (periods: readonly (Period & { weekday: number })[]): boolean =>
  periods.some((a, i) =>
    periods.some(
      (b, j) =>
        j > i &&
        a.weekday === b.weekday &&
        a.startMinute < b.endMinute &&
        b.startMinute < a.endMinute,
    ),
  );

/** Wholly within one period: two that touch do not make a longer one. */
export const fitsHours = (periods: readonly Period[], wanted: Span): boolean =>
  periods.some(
    (p) =>
      wanted.startMinute >= p.startMinute && wanted.startMinute + wanted.duration <= p.endMinute,
  );

/** A walk-in has no time: only a whole day away keeps them out. */
export const isAway = (absences: readonly Away[], wanted: Span | null): boolean =>
  absences.some(
    (a) =>
      a.startMinute === null ||
      (wanted !== null &&
        wanted.startMinute < a.endMinute! &&
        a.startMinute < wanted.startMinute + wanted.duration),
  );

/** Start times still open on one day, stepping through each period by `step`. */
export function freeStarts(day: {
  periods: readonly Period[];
  step: number;
  duration: number;
  taken: readonly Span[];
  absences: readonly Away[];
  /** Nothing earlier is offered; 1440 for a day that is over. */
  from: number;
}): number[] {
  const starts: number[] = [];
  for (const period of day.periods) {
    for (let at = period.startMinute; at + day.duration <= period.endMinute; at += day.step) {
      const wanted = { startMinute: at, duration: day.duration };
      if (at >= day.from && !clashes(wanted, day.taken) && !isAway(day.absences, wanted)) {
        starts.push(at);
      }
    }
  }
  return starts.sort((a, b) => a - b);
}
