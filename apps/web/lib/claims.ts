// Contract lines and progress claims: percent of work done to quantities, and back. Amounts and
// quantities stay decimal strings (@trova/money).
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';

/** «100.5000» -> «100.5» */
export const trim = (v: string) => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/** A line given as one amount is stored as 100 units of a hundredth of it: a percent is a unit. */
const VALUE_QTY = '100';

export const isValueLine = (qty: string) => compare(qty, VALUE_QTY) === 0;

export const valueLine = (value: string) => ({
  qty: VALUE_QTY,
  unitPrice: trim(div(value, VALUE_QTY, 6)),
});

export const lineValue = (qty: string, unitPrice: string) => trim(mul(qty, unitPrice));

export interface ContractLine {
  id: string;
  description: string;
  qty: string;
  unitPrice: string;
  claimedQty: string;
}

/** How much of a line has been claimed, to two decimals. */
export const claimedPercent = (l: Pick<ContractLine, 'qty' | 'claimedQty'>) =>
  trim(div(mul(l.claimedQty, '100'), l.qty, 2));

/**
 * The cumulative quantity for «this much is done»: four decimals, exactly the contract quantity at
 * 100%, and never below what was already claimed (an empty box means nothing new).
 */
export function qtyAt(percent: string, l: Pick<ContractLine, 'qty' | 'claimedQty'>): string {
  if (!/^\d+(\.\d+)?$/.test(percent)) return trim(l.claimedQty);
  // What the box shows for the claimed part is rounded: typing it back claims nothing.
  if (compare(percent, claimedPercent(l)) <= 0) return trim(l.claimedQty);
  if (compare(percent, '100') >= 0) return trim(l.qty);
  const qty = div(mul(l.qty, percent), '100', 4);
  if (compare(qty, l.claimedQty) < 0) return trim(l.claimedQty);
  return trim(compare(qty, l.qty) > 0 ? l.qty : qty);
}

/** The value of one line in this claim, as the server prices it: to date, less what was claimed. */
export function claimValue(cumulativeQty: string, l: ContractLine, currency: string): string {
  return sub(
    roundToCurrency(mul(cumulativeQty, l.unitPrice), currency),
    roundToCurrency(mul(l.claimedQty, l.unitPrice), currency),
  );
}

export interface ClaimTotals {
  work: string;
  tax: string;
  retention: string;
  advance: string;
  /** What the customer pays now. */
  pays: string;
}

/** Tax is on each line, retention on the work before tax; both as the server does them. */
export function claimTotals(
  values: string[],
  taxRate: string,
  retentionPercent: string | null,
  advance: string,
  currency: string,
): ClaimTotals {
  const round = (v: string) => roundToCurrency(v, currency);
  const work = round(add('0', ...values));
  const tax = round(add('0', ...values.map((v) => round(div(mul(v, taxRate), '100', 10)))));
  const retention = round(div(mul(work, retentionPercent || '0'), '100', 10));
  const taken = round(advance || '0');
  return { work, tax, retention, advance: taken, pays: sub(sub(add(work, tax), retention), taken) };
}
