/** The arithmetic of an insurance contract: no database, so that it can be read and tested alone. */
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';

export const SERVICE_KINDS = [
  'visit',
  'lab',
  'imaging',
  'service',
  'operation',
  'room',
  'supply',
] as const;
export type ServiceKind = (typeof SERVICE_KINDS)[number];

/** What the contract says of a whole kind of service. */
export interface KindRate {
  discountPercent: string;
  covered: boolean;
  copayPercent: number | null;
  needsApproval: boolean;
}

/** What it says of one named service; `price` null: by the kind's discount. */
export interface NamedRate {
  price: string | null;
  covered: boolean;
  needsApproval: boolean;
}

export interface PricedLine {
  /** The facility's own price, and the contract's; the same where nothing is covered. */
  list: string;
  price: string;
  covered: boolean;
  /** Set by the kind of service; null: the patient's or the insurer's own percent. */
  copayPercent: number | null;
  needsApproval: boolean;
}

/** A named row wins over its kind's row, except that either of them may ask for an approval. */
export function priceLine(
  list: string,
  rate: KindRate | undefined,
  named: NamedRate | undefined,
  currency: string,
): PricedLine {
  const full = roundToCurrency(list, currency);
  const covered = named ? named.covered : (rate?.covered ?? true);
  const price = !covered
    ? full
    : named && named.price !== null
      ? roundToCurrency(named.price, currency)
      : rate
        ? roundToCurrency(div(mul(list, sub('100', rate.discountPercent)), '100', 6), currency)
        : full;
  return {
    list: full,
    price,
    covered,
    copayPercent: rate?.copayPercent ?? null,
    needsApproval: covered && Boolean(rate?.needsApproval || named?.needsApproval),
  };
}

/** What the patient pays of an insured fee: the share, never above the cap. */
export function copayOf(fee: string, percent: number, max: string | null, currency: string) {
  const share = roundToCurrency(div(mul(fee, String(percent)), '100', 6), currency);
  return max !== null && compare(share, max) > 0 ? roundToCurrency(max, currency) : share;
}

/**
 * An insured bill. Covered lines go at contract prices and the patient pays a percent of them,
 * capped over the whole bill; the rest is paid in cash at list price. `billed + patient` is
 * always `covered + uncovered`.
 */
export function billOf(lines: PricedLine[], percent: number, max: string | null, currency: string) {
  const round = (v: string) => roundToCurrency(v, currency);
  const inside = lines.filter((l) => l.covered);
  const covered = round(add('0', ...inside.map((l) => l.price)));
  const uncovered = round(add('0', ...lines.filter((l) => !l.covered).map((l) => l.list)));
  // Lines of one percent are summed first: one rounding, as a bill without a contract has.
  const groups = new Map<number, string>();
  for (const l of inside) {
    const p = l.copayPercent ?? percent;
    groups.set(p, add(groups.get(p) ?? '0', l.price));
  }
  let share = round(add('0', ...[...groups].map(([p, sum]) => copayOf(sum, p, null, currency))));
  if (max !== null && compare(share, max) > 0) share = round(max);
  return {
    covered,
    uncovered,
    share,
    billed: round(sub(covered, share)),
    patient: round(add(share, uncovered)),
    uncoveredCount: lines.length - inside.length,
  };
}
