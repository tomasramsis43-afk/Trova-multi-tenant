// Apart from the item dialog, so that picking a tax does not load it.
export interface TaxCode {
  id: string;
  rate: string;
  category: string;
  isActive: boolean;
}

/**
 * The VAT the company sells with, by the same rule as the server: with a VAT number the standard
 * rate, without one a zero rate, out of scope first.
 */
export function saleTax(codes: TaxCode[], registered: boolean): string | null {
  const live = codes.filter((c) => c.isActive);
  if (registered) {
    return live.find((c) => c.category === 'S' && Number(c.rate) > 0)?.id ?? null;
  }
  const zero = live.filter((c) => Number(c.rate) === 0);
  return (zero.find((c) => c.category === 'O') ?? zero[0])?.id ?? null;
}
