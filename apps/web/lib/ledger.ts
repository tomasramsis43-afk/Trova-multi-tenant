// Decimal arithmetic on money strings. JS numbers never touch amounts.

const SCALE = 6;

export function toScaled(value: string): bigint {
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!m) return 0n;
  const frac = (m[3] ?? '').slice(0, SCALE).padEnd(SCALE, '0');
  const n = BigInt(m[2]! + frac);
  return m[1] ? -n : n;
}

export function fromScaled(n: bigint): string {
  const neg = n < 0n;
  const digits = (neg ? -n : n).toString().padStart(SCALE + 1, '0');
  const int = digits.slice(0, -SCALE);
  const frac = digits.slice(-SCALE).replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

export function sum(values: string[]): string {
  return fromScaled(values.reduce((acc, v) => acc + toScaled(v), 0n));
}

export function diff(a: string, b: string): string {
  return fromScaled(toScaled(a) - toScaled(b));
}

export function isPositive(value: string): boolean {
  return toScaled(value) > 0n;
}

export function isValidAmount(value: string): boolean {
  return /^\d{1,14}(\.\d{1,6})?$/.test(value.trim());
}

/** Debits and credits of draft lines, and whether they agree. */
export function balanceOf(lines: { debit: string; credit: string }[]) {
  const debit = sum(lines.map((l) => l.debit || '0'));
  const credit = sum(lines.map((l) => l.credit || '0'));
  return { debit, credit, difference: diff(debit, credit), balanced: debit === credit };
}

export function today(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}
