import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';

interface Line {
  qty: string;
  unitPrice: string;
  discount: string;
}

const AMOUNT = /^\d{1,12}(\.\d{1,6})?$/;

/**
 * A discount given on the whole document ("50" or "10%"), shared between the lines by what each
 * is worth, so tax stays right line by line. Returns each line's new discount, or null when the
 * text is not a discount the lines can take.
 */
export function spreadDiscount(lines: Line[], text: string, currency: string): string[] | null {
  const percent = /[%٪]$/.test(text.trim());
  const value = text.trim().replace(/[%٪]$/, '').trim();
  if (!AMOUNT.test(value) || compare(value, '0') <= 0) return null;
  // A line still being typed ("5.") would make the sums throw.
  const complete = (l: Line) =>
    AMOUNT.test(l.qty) && AMOUNT.test(l.unitPrice) && (!l.discount || AMOUNT.test(l.discount));
  if (!lines.every(complete)) return null;
  const worth = lines.map((l) => {
    // Down, so no share is ever larger than the line itself.
    const v = roundToCurrency(sub(mul(l.qty, l.unitPrice), l.discount || '0'), currency, 'down');
    return compare(v, '0') > 0 ? v : '0';
  });
  const total = add('0', ...worth);
  const amount = roundToCurrency(percent ? div(mul(total, value), '100', 6) : value, currency);
  if (compare(amount, '0') <= 0 || compare(amount, total) >= 0) return null;

  // Shares are rounded on the running sum, so they always add up to the amount exactly.
  let seen = '0';
  let given = '0';
  return lines.map((l, i) => {
    seen = add(seen, worth[i]!);
    const upTo = roundToCurrency(div(mul(amount, seen), total, 8), currency);
    const share = sub(upTo, given);
    given = upTo;
    return compare(share, '0') > 0 ? add(l.discount || '0', share) : l.discount;
  });
}
