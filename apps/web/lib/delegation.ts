/** The longest the server accepts. */
export const MAX_DELEGATION_DAYS = 90;

function dayStart(ymd: string, plus = 0): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plus) : null;
}

/**
 * Two picked days as the moments the API takes: from the start of the first to the end of the
 * last, in this device's time zone. Null when the range is not one the server would accept.
 */
export function delegationRange(
  from: string,
  to: string,
  now = new Date(),
): { startsAt: string; endsAt: string } | null {
  const start = dayStart(from);
  const next = dayStart(to, 1);
  if (!start || !next) return null;
  const end = new Date(next.getTime() - 1);
  if (end <= start || end <= now) return null;
  if (end.getTime() - start.getTime() > MAX_DELEGATION_DAYS * 86_400_000) return null;
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}
