const LENGTH: Record<string, number> = { SA: 24, EG: 29 };

/** A Saudi or Egyptian IBAN of the right length whose ISO 13616 check digits add up (mod 97). */
export function validIban(value: string): boolean {
  const iban = value.replace(/\s/g, '').toUpperCase();
  if (iban.length !== LENGTH[iban.slice(0, 2)] || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) {
    return false;
  }
  let rest = 0;
  for (const c of iban.slice(4) + iban.slice(0, 4)) {
    const n = parseInt(c, 36);
    rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
  }
  return rest === 1;
}
