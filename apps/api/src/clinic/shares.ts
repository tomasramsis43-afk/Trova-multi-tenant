/** The arithmetic of doctors' shares: no database, so that it can be read and tested alone. */
import {
  add,
  allocate,
  compare,
  currencyDecimals,
  div,
  isZero,
  mul,
  roundToCurrency,
  sub,
} from '@trova/money';

export type Basis = 'collected' | 'billed';
export type Mode = 'percent' | 'fixed' | 'none';

export const OPERATION_ROLES = [
  'surgeon',
  'assistant',
  'anesthetist',
  'scrub_nurse',
  'circulating_nurse',
  'technician',
  'other',
] as const;
export const SHARE_KINDS = ['visit', 'lab', 'imaging', 'service', 'operation'] as const;

/** One billed line of a service, with what became of its invoice. */
export interface BilledRow {
  id: string;
  /** This line's part of the invoice, tax included, and the service's whole price. */
  amount: string;
  whole: string;
  total: string;
  net: string;
  credited: string;
  paid: string;
  /** Rejected, or taken back in full by credit notes. */
  dead: boolean;
}

export interface Rule {
  kind: string;
  role: string | null;
  testId: string | null;
  procedureId: string | null;
  mode: Mode;
  value: string;
  basis: Basis;
  /** YYYY-MM-DD */
  from: string;
  createdAt: number;
}

export interface Service {
  kind: string;
  role: string | null;
  testId: string | null;
  procedureId: string | null;
  day: string;
}

/**
 * The newest rule of this service effective on its day. A rule for the named test or procedure
 * wins over its kind's, until it is ended (`none`), which gives the service back to the kind.
 */
export function ruleFor(rules: readonly Rule[], s: Service): Rule | null {
  const newest = (named: boolean) =>
    rules
      .filter(
        (r) =>
          r.kind === s.kind &&
          r.role === s.role &&
          r.from <= s.day &&
          (named
            ? (r.testId !== null && r.testId === s.testId) ||
              (r.procedureId !== null && r.procedureId === s.procedureId)
            : r.testId === null && r.procedureId === null),
      )
      .sort((a, b) => b.from.localeCompare(a.from) || b.createdAt - a.createdAt)[0];
  const rule = [newest(true), newest(false)].find((r) => r && r.mode !== 'none');
  return rule ?? null;
}

/** The part of a line, as it was billed, that counts: what stands, or what came in of it. */
function counted(row: BilledRow, basis: Basis): string {
  if (row.dead || isZero(row.total)) return '0';
  const stands = sub(row.total, row.credited);
  if (basis === 'billed') return compare(stands, '0') > 0 ? stands : '0';
  const paid = compare(row.paid, stands) > 0 ? stands : row.paid;
  return compare(paid, '0') > 0 ? paid : '0';
}

/** The line's base: before tax, credit notes taken off, and the unpaid part too if asked. */
export function baseOf(row: BilledRow, basis: Basis, currency: string): string {
  if (isZero(row.total)) return '0';
  const net = div(mul(row.amount, row.net), row.total, 10);
  return roundToCurrency(div(mul(net, counted(row, basis)), row.total, 10), currency);
}

/**
 * The share of every line of one service. A percent is of each line's base. A fixed sum is per
 * service, earned as far as its whole price is (the patient's and the insurer's parts
 * together) and never above the base.
 */
export function shareOf(
  rows: readonly BilledRow[],
  rule: Pick<Rule, 'mode' | 'value' | 'basis'>,
  currency: string,
): { id: string; base: string; amount: string }[] {
  const bases = rows.map((r) => ({ id: r.id, base: baseOf(r, rule.basis, currency) }));
  if (rule.mode === 'none') return bases.map((b) => ({ ...b, amount: '0' }));
  if (rule.mode === 'percent') {
    return bases.map((b) => ({
      ...b,
      amount: roundToCurrency(div(mul(b.base, rule.value), '100', 10), currency),
    }));
  }
  const weights = rows.map((r) =>
    isZero(r.total)
      ? '0'
      : div(mul(r.amount, counted(r, rule.basis)), mul(r.whole, r.total), 10, 'down'),
  );
  const earned = add('0', ...weights);
  const fraction = compare(earned, '1') > 0 ? '1' : earned;
  const most = add('0', ...bases.map((b) => b.base));
  let total = roundToCurrency(mul(rule.value, fraction), currency);
  if (compare(total, most) > 0) total = most;
  if (isZero(total)) return bases.map((b) => ({ ...b, amount: '0' }));
  const parts = allocate(total, weights, currencyDecimals(currency));
  return bases.map((b, i) => ({ ...b, amount: parts[i]! }));
}
