import { compare } from '@trova/money';

/** Which normal range applies to a patient, and how a value reads against it. */

export type Gender = 'male' | 'female';
export type Flag = 'normal' | 'low' | 'high' | 'critical_low' | 'critical_high' | 'abnormal';

export interface Bounds {
  low: string | null;
  high: string | null;
  criticalLow: string | null;
  criticalHigh: string | null;
}

export interface Range extends Bounds {
  gender: Gender | null;
  /** Age in days, from min up to but not including max; null leaves that side open. */
  minDays: number | null;
  maxDays: number | null;
}

export interface Who {
  gender: Gender | null;
  ageDays: number | null;
}

/** Both dates are `YYYY-MM-DD`. Null when unknown, or when the birth date is after the day. */
export function ageInDays(birthDate: string | null, on: string): number | null {
  if (!birthDate) return null;
  const days = Math.round((Date.parse(on) - Date.parse(birthDate)) / 86_400_000);
  return days >= 0 ? days : null;
}

/**
 * The one range for this patient; one naming their gender beats one for everybody. When any
 * range of the item depends on something not known about the patient, none applies: a guess
 * would flag a value against somebody else's normal.
 */
export function pickRange<R extends Range>(ranges: readonly R[], who: Who): R | null {
  if (who.gender === null && ranges.some((r) => r.gender !== null)) return null;
  if (who.ageDays === null && ranges.some((r) => r.minDays !== null || r.maxDays !== null)) {
    return null;
  }
  const age = who.ageDays ?? 0;
  const fits = ranges.filter(
    (r) =>
      (r.gender === null || r.gender === who.gender) &&
      (r.minDays === null || age >= r.minDays) &&
      (r.maxDays === null || age < r.maxDays),
  );
  return fits.find((r) => r.gender !== null) ?? fits[0] ?? null;
}

/** Two ranges for the same gender that share a day of age. */
export function overlapping(ranges: readonly Range[]): boolean {
  return ranges.some((a, i) =>
    ranges
      .slice(i + 1)
      .some(
        (b) =>
          a.gender === b.gender &&
          (a.minDays ?? 0) < (b.maxDays ?? Infinity) &&
          (b.minDays ?? 0) < (a.maxDays ?? Infinity),
      ),
  );
}

/** A range that is the wrong way round, or says nothing. */
export function badBounds(r: Range): boolean {
  if (r.minDays !== null && r.maxDays !== null && r.minDays >= r.maxDays) return true;
  if (r.maxDays !== null && r.maxDays <= 0) return true;
  const { low, high, criticalLow, criticalHigh } = r;
  if ([low, high, criticalLow, criticalHigh].every((v) => v === null)) return true;
  const above = (a: string | null, b: string | null) =>
    a !== null && b !== null && compare(a, b) > 0;
  return (
    above(low, high) ||
    above(criticalLow, low) ||
    above(criticalLow, high) ||
    above(high, criticalHigh) ||
    above(low, criticalHigh) ||
    (criticalLow !== null && criticalHigh !== null && compare(criticalLow, criticalHigh) >= 0)
  );
}

export interface Reading {
  /** `<` or `>` when the analyser gave only a limit. */
  prefix: '' | '<' | '>';
  number: string;
}

export function readValue(value: string): Reading | null {
  const m = value.match(/^([<>]?)\s*(-?\d{1,12}(?:\.\d{1,6})?)$/);
  return m ? { prefix: m[1] as Reading['prefix'], number: m[2]! } : null;
}

/** Null when the range cannot say. A value on a normal limit is normal, on a critical one not. */
export function flagOf({ prefix, number }: Reading, r: Bounds): Flag | null {
  const { low, high, criticalLow, criticalHigh } = r;
  const against = (bound: string) => compare(number, bound);
  if (prefix === '<') {
    // Only that the value is below the number is known.
    if (criticalLow !== null && against(criticalLow) <= 0) return 'critical_low';
    if (low !== null && against(low) <= 0) return 'low';
    const nothingBelow = low === null && criticalLow === null;
    return nothingBelow && high !== null && against(high) <= 0 ? 'normal' : null;
  }
  if (prefix === '>') {
    if (criticalHigh !== null && against(criticalHigh) >= 0) return 'critical_high';
    if (high !== null && against(high) >= 0) return 'high';
    const nothingAbove = high === null && criticalHigh === null;
    return nothingAbove && low !== null && against(low) >= 0 ? 'normal' : null;
  }
  if (criticalLow !== null && against(criticalLow) <= 0) return 'critical_low';
  if (criticalHigh !== null && against(criticalHigh) >= 0) return 'critical_high';
  if (low !== null && against(low) < 0) return 'low';
  if (high !== null && against(high) > 0) return 'high';
  return low === null && high === null ? null : 'normal';
}

export const isCritical = (flag: string | null): boolean =>
  flag === 'critical_low' || flag === 'critical_high';
