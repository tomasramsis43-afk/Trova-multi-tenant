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
