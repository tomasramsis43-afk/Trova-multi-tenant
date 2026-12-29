/**
 * When a medication order falls due. Pure: the company's time zone comes in, so that "08:00"
 * stays 08:00 on both sides of a daylight-saving change, while "every 8 hours" counts real hours.
 */
export interface DoseSchedule {
  kind: 'once' | 'interval' | 'times' | 'prn';
  everyHours: number | null;
  /** Minutes of the day, for `times`. */
  times: number[];
  startAt: Date;
  endAt: Date | null;
  stoppedAt: Date | null;
}

export const HOUR = 3_600_000;
export const DAY_MS = 24 * HOUR;
/** A dose with no record this long after its time is late. */
export const LATE_MS = HOUR;

const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock of a moment in a time zone. */
export function localParts(at: Date, timeZone: string): { date: string; minute: number } {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formats.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

/** What the clock of the zone reads, taken as if it were UTC. */
const wallMs = (at: number, timeZone: string): number => {
  const p = localParts(new Date(at), timeZone);
  return Date.parse(`${p.date}T00:00:00.000Z`) + p.minute * 60_000;
};

/**
 * The moment a local date and minute happen. A time the clocks skip moves forward with them;
 * a time they repeat happens the first time.
 */
export function zonedToUtc(date: string, minute: number, timeZone: string): Date {
  const wall = Date.parse(`${date}T00:00:00.000Z`) + minute * 60_000;
  const offsets = [wall - DAY_MS, wall + DAY_MS].map((t) => wallMs(t, timeZone) - t);
  const real = offsets.map((o) => wall - o).filter((t) => wallMs(t, timeZone) === wall);
  return new Date(real.length ? Math.min(...real) : wall - offsets[0]!);
}

export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T00:00:00.000Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * The due times in [from, to), in order: none before the start or after the end, and none from
 * the moment the order was stopped. A `prn` order has none.
 */
export function dueTimes(o: DoseSchedule, from: Date, to: Date, timeZone: string): Date[] {
  const start = o.startAt.getTime();
  const lo = Math.max(from.getTime(), start);
  const hi = Math.min(
    to.getTime(),
    o.endAt ? o.endAt.getTime() + 1 : Infinity,
    o.stoppedAt ? o.stoppedAt.getTime() : Infinity,
  );
  if (lo >= hi || o.kind === 'prn') return [];
  let all: number[] = [];
  if (o.kind === 'once') all = [start];
  else if (o.kind === 'interval') {
    const step = o.everyHours! * HOUR;
    for (let t = start + Math.ceil((lo - start) / step) * step; t < hi; t += step) all.push(t);
  } else {
    const last = localParts(new Date(hi), timeZone).date;
    for (
      let d = addDays(localParts(new Date(lo), timeZone).date, -1);
      d <= last;
      d = addDays(d, 1)
    ) {
      for (const m of o.times) all.push(zonedToUtc(d, m, timeZone).getTime());
    }
  }
  return [...new Set(all)]
    .filter((t) => t >= lo && t < hi)
    .sort((a, b) => a - b)
    .map((t) => new Date(t));
}
