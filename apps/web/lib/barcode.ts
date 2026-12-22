import JsBarcode from 'jsbarcode';

/**
 * The bars of a Code 128 symbol, one character per module ('1' is black), or null when the
 * value has characters Code 128 cannot carry (Arabic, for one).
 */
export function code128(value: string): string | null {
  if (!value) return null;
  const out: { encodings?: { data: string }[] } = {};
  try {
    JsBarcode(out, value, { format: 'CODE128' });
  } catch {
    return null;
  }
  return out.encodings?.map((e) => e.data).join('') || null;
}

/** Blank modules a scanner needs on each side. */
export const QUIET_MODULES = 10;
