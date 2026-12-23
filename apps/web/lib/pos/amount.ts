/** A typed amount such as "1,250.5" as a plain decimal string, or null when it is not one. */
export function parseAmount(text: string): string | null {
  const clean = text.replace(/[,\s]/g, '');
  return /^\d{1,12}(\.\d{1,2})?$/.test(clean) ? clean : null;
}
