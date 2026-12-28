import { Decimal } from 'decimal.js';

/**
 * Money arithmetic for JENOVA. Never use JS numbers for amounts:
 * every amount is a decimal string in and out (e.g. "1250.5000").
 * See docs/ACCOUNTING_RULES.md.
 */

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type RoundingMode = 'half-up' | 'half-even' | 'down' | 'up';

const MODES: Record<RoundingMode, Decimal.Rounding> = {
  'half-up': Decimal.ROUND_HALF_UP,
  'half-even': Decimal.ROUND_HALF_EVEN,
  down: Decimal.ROUND_DOWN,
  up: Decimal.ROUND_UP,
};

/** Minor-unit digits per ISO 4217 currency we support. */
export const CURRENCY_DECIMALS: Readonly<Record<string, number>> = Object.freeze({
  SAR: 2,
  EGP: 2,
  USD: 2,
  EUR: 2,
  AED: 2,
  KWD: 3,
  BHD: 3,
  OMR: 3,
});

const AMOUNT_RE = /^-?\d+(\.\d+)?$/;

export class MoneyError extends Error {}

function parse(value: string): Decimal {
  if (typeof value !== 'string' || !AMOUNT_RE.test(value)) {
    throw new MoneyError(`Invalid decimal amount: ${String(value)}`);
  }
  return new D(value);
}

export function currencyDecimals(currency: string): number {
  const d = CURRENCY_DECIMALS[currency];
  if (d === undefined) throw new MoneyError(`Unsupported currency: ${currency}`);
  return d;
}

export function add(...values: string[]): string {
  return values.reduce((acc, v) => acc.plus(parse(v)), new D(0)).toFixed();
}

export function sub(a: string, b: string): string {
  return parse(a).minus(parse(b)).toFixed();
}

export function mul(a: string, b: string): string {
  return parse(a).times(parse(b)).toFixed();
}

/** Division always takes an explicit scale, so no hidden rounding. */
export function div(a: string, b: string, scale: number, mode: RoundingMode = 'half-up'): string {
  const divisor = parse(b);
  if (divisor.isZero()) throw new MoneyError('Division by zero');
  return parse(a).div(divisor).toDecimalPlaces(scale, MODES[mode]).toFixed(scale);
}

export function round(value: string, scale: number, mode: RoundingMode = 'half-up'): string {
  return parse(value).toDecimalPlaces(scale, MODES[mode]).toFixed(scale);
}

export function roundToCurrency(
  value: string,
  currency: string,
  mode: RoundingMode = 'half-up',
): string {
  return round(value, currencyDecimals(currency), mode);
}

export function compare(a: string, b: string): -1 | 0 | 1 {
  return parse(a).comparedTo(parse(b)) as -1 | 0 | 1;
}

export function isZero(value: string): boolean {
  return parse(value).isZero();
}

/** Convert an amount with a rate, rounded to the target currency. */
export function convert(amount: string, rate: string, toCurrency: string): string {
  return roundToCurrency(mul(amount, rate), toCurrency);
}

/**
 * Split `total` into parts proportional to `weights` so that the rounded
 * parts always sum exactly to `total` (largest-remainder method).
 */
export function allocate(total: string, weights: string[], scale: number): string[] {
  if (weights.length === 0) throw new MoneyError('No weights');
  const t = new D(round(total, scale));
  const ws = weights.map(parse);
  if (ws.some((w) => w.isNegative())) throw new MoneyError('Negative weight');
  const wSum = ws.reduce((a, w) => a.plus(w), new D(0));
  if (wSum.isZero()) throw new MoneyError('Weights sum to zero');

  const unit = new D(1).div(new D(10).pow(scale));
  const raw = ws.map((w) => t.times(w).div(wSum));
  // ROUND_DOWN truncates toward zero for both signs, so |floored| <= |raw|.
  const floored = raw.map((r) => r.toDecimalPlaces(scale, Decimal.ROUND_DOWN));
  let remainder = t.minus(floored.reduce((a, f) => a.plus(f), new D(0)));
  const order = raw
    .map((r, i) => ({ i, frac: r.minus(floored[i]!).abs() }))
    .sort((a, b) => b.frac.comparedTo(a.frac) || a.i - b.i);
  const step = t.isNegative() ? unit.negated() : unit;
  const maxSteps = order.length;
  for (let k = 0; !remainder.isZero(); k++) {
    if (k >= maxSteps) throw new MoneyError('Allocation did not converge');
    const idx = order[k]!.i;
    floored[idx] = floored[idx]!.plus(step);
    remainder = remainder.minus(step);
  }
  return floored.map((f) => f.toFixed(scale));
}

export interface TaxBreakdown {
  net: string;
  tax: string;
  gross: string;
}

/** Tax on a net amount (rate as a decimal string, e.g. "0.15"), line-level rounding. */
export function taxFromNet(net: string, rate: string, currency: string): TaxBreakdown {
  const n = roundToCurrency(net, currency);
  const tax = roundToCurrency(mul(n, rate), currency);
  return { net: n, tax, gross: roundToCurrency(add(n, tax), currency) };
}

/** Split a tax-inclusive gross amount into net + tax so that net + tax === gross. */
export function taxFromGross(gross: string, rate: string, currency: string): TaxBreakdown {
  const g = roundToCurrency(gross, currency);
  const net = div(g, add('1', rate), currencyDecimals(currency));
  return { net, tax: roundToCurrency(sub(g, net), currency), gross: g };
}

/**
 * The part of `amount` that belongs to `qty` units out of `whole`, after `before` units were
 * already taken. The running total is what gets rounded, so the parts add up to `amount` exactly.
 */
export function shareOf(
  amount: string,
  whole: string,
  before: string,
  qty: string,
  scale: number,
): string {
  const upTo = (q: string) => round(div(mul(amount, q), whole, 10), scale);
  return sub(upTo(add(before, qty)), upTo(before));
}

export interface GrossLine extends TaxBreakdown {
  /** The unit price before tax, for documents that state one. It is rounded; `net` is not worked out from it. */
  unitPrice: string;
  /** What closes the gap between quantity times `unitPrice` and `net` on a discounted line. */
  discount: string;
}

/**
 * A line priced with the tax inside: the customer pays exactly quantity times price less the
 * discount, and the tax is taken out of that. `ratePercent` is a percentage, for example "15".
 * A negative gross means the discount is larger than the line.
 */
export function splitGrossLine(
  qty: string,
  price: string,
  discount: string,
  ratePercent: string,
  currency: string,
): GrossLine {
  const rate = div(ratePercent, '100', 5);
  const line = taxFromGross(sub(mul(qty, price), discount), rate, currency);
  const unitPrice = div(price, add('1', rate), 6);
  const gap = sub(roundToCurrency(mul(qty, unitPrice), currency), line.net);
  return {
    ...line,
    unitPrice,
    discount: isZero(discount) || compare(gap, '0') < 0 ? '0' : gap,
  };
}

/**
 * The part of such a line that belongs to `qty` units, as `shareOf` splits one amount. The
 * share of what was paid is rounded first and the tax is the rest of it: rounding net and tax
 * each on its own can hand back a cent more than was paid.
 */
export function shareOfGross(
  line: { net: string; tax: string },
  whole: string,
  before: string,
  qty: string,
  scale: number,
): { net: string; tax: string } {
  const gross = shareOf(add(line.net, line.tax), whole, before, qty, scale);
  const net = shareOf(line.net, whole, before, qty, scale);
  return { net, tax: sub(gross, net) };
}
/** A company offer on one item, as the tills and phones carry it. */
export interface Offer {
  /** "percent": off the line from `minQty` up. "bonus": buy `minQty`, get `freeQty` more free. */
  kind: 'percent' | 'bonus';
  minQty: string;
  percent?: string | null;
  freeQty?: string | null;
  /** First and last day it runs, so a saved catalogue does not sell an ended offer. */
  startsOn?: string;
  endsOn?: string | null;
}

/**
 * What the best of an item's offers takes off a line, in the same terms as `unitPrice` (with or
 * without the tax). Offers never add up. A bonus is booked as a discount, so the free units are
 * on the line's quantity and leave the stock like any others.
 */
export function offerDiscount(
  offers: readonly Offer[],
  qty: string,
  unitPrice: string,
  currency: string,
): string {
  let best = '0';
  for (const o of offers) {
    let off = '0';
    if (o.kind === 'percent') {
      if (o.percent && compare(qty, o.minQty) >= 0) {
        off = mul(mul(qty, unitPrice), div(o.percent, '100', 6));
      }
    } else if (o.freeQty && compare(o.minQty, '0') > 0) {
      const sets = round(div(qty, add(o.minQty, o.freeQty), 6, 'down'), 0, 'down');
      off = mul(mul(sets, o.freeQty), unitPrice);
    }
    off = roundToCurrency(off, currency);
    if (compare(off, best) > 0) best = off;
  }
  // Never more than the line itself.
  // Rounded down: the line must not go below nothing.
  const gross = roundToCurrency(mul(qty, unitPrice), currency, 'down');
  return compare(best, gross) > 0 ? gross : best;
}

/** The offers of the list that run on a day, `YYYY-MM-DD`. */
export function offersRunning(offers: readonly Offer[], day: string): Offer[] {
  return offers.filter((o) => (!o.startsOn || o.startsOn <= day) && (!o.endsOn || o.endsOn >= day));
}

/**
 * Each line's discount. An offer counts the whole quantity of an item at one price, however many
 * lines it is split into (serials, batches), and what it takes off is shared by quantity.
 */
export function offerDiscounts(
  lines: readonly { itemId: string; qty: string; unitPrice: string }[],
  offers: (itemId: string) => readonly Offer[],
  currency: string,
): string[] {
  const groups = new Map<string, number[]>();
  lines.forEach((l, i) => {
    const key = `${l.itemId}|${add('0', l.unitPrice)}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const result = lines.map(() => '0');
  for (const at of groups.values()) {
    const first = lines[at[0]!]!;
    const qtys = at.map((i) => lines[i]!.qty);
    const total = offerDiscount(offers(first.itemId), add('0', ...qtys), first.unitPrice, currency);
    if (isZero(total)) continue;
    const shares = at.length === 1 ? [total] : allocate(total, qtys, currencyDecimals(currency));
    at.forEach((i, n) => {
      const gross = roundToCurrency(mul(qtys[n]!, first.unitPrice), currency, 'down');
      result[i] = compare(shares[n]!, gross) > 0 ? gross : shares[n]!;
    });
  }
  return result;
}
