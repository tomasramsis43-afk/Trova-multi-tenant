/**
 * Forward, finite-capacity scheduling: orders take their centres' free minutes in the order of
 * their planned dates, and each step waits for the one before it.
 */

export interface Centre {
  id: string;
  /** Minutes in a working day; null takes any load. */
  capacity: number | null;
  /** 0 is Sunday. */
  workDays: number[];
  /** Minutes the machine is stopped, by day. */
  down: Map<string, number>;
}

export interface Job {
  id: string;
  plannedDate: string;
  steps: { workCentreId: string; minutes: number }[];
}

export interface Slot {
  /** First day it gets time; null when the horizon has none. */
  start: string | null;
  finish: string | null;
}

export const HORIZON_DAYS = 366;

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export const weekday = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

export function schedule(centres: Centre[], jobs: Job[], from: string) {
  const end = addDays(from, HORIZON_DAYS);
  const byId = new Map(centres.map((c) => [c.id, c]));
  /** `centre|day` → minutes taken. */
  const load = new Map<string, number>();
  const slots = new Map<string, Slot>();

  for (const job of jobs) {
    let ready = job.plannedDate > from ? job.plannedDate : from;
    let start: string | null = null;
    let fits = true;
    for (const step of job.steps) {
      const centre = byId.get(step.workCentreId)!;
      let left = step.minutes;
      let day = ready;
      while (left > 0.001 && day < end) {
        if (centre.workDays.includes(weekday(day))) {
          const key = `${centre.id}|${day}`;
          const free =
            centre.capacity === null
              ? left
              : centre.capacity - (centre.down.get(day) ?? 0) - (load.get(key) ?? 0);
          const take = Math.min(free, left);
          if (take > 0.001) {
            load.set(key, (load.get(key) ?? 0) + take);
            left -= take;
            ready = day;
            if (!start || day < start) start = day;
          }
        }
        day = addDays(day, 1);
      }
      if (left > 0.001) {
        fits = false;
        break;
      }
    }
    slots.set(job.id, { start, finish: fits && start ? ready : null });
  }
  return { load, slots };
}
