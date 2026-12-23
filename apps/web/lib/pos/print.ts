/** Receipt printing on this till, kept on the device. */
export interface PrintSettings {
  /** Roll width in millimetres. */
  paper: 80 | 58;
  /** Print as soon as a sale or a return is saved. */
  auto: boolean;
}

export const DEFAULT_PRINT: PrintSettings = { paper: 80, auto: false };

/** What a thermal head reaches: the rest of the roll is a margin no driver can print on. */
const PRINTABLE = { 80: 72, 58: 48 } as const;
/** Room for the last line, so rounding never pushes it to a second page. */
const TAIL_MM = 6;
const PX_PER_MM = 96 / 25.4;

/**
 * Prints one receipt alone on a page as long as the receipt. Browsers have no "auto" page
 * height, and without an exact one they fall back to a full A4 or Letter sheet.
 */
export function printReceipt(receipt: Element, paper: PrintSettings['paper']): void {
  // The last one stays until the next print: some browsers return from print() before using it.
  document.querySelectorAll('.pos-print, #pos-print-page').forEach((e) => e.remove());

  const slip = document.createElement('div');
  slip.className = 'pos-print';
  slip.setAttribute('aria-hidden', 'true');
  slip.style.width = `${PRINTABLE[paper]}mm`;
  const copy = receipt.cloneNode(true) as HTMLElement;
  // Receipts are Arabic on an English screen too. On the copy, not the slip: the slip is
  // parked off screen by its own direction.
  copy.lang = 'ar';
  copy.dir = 'rtl';
  slip.append(copy);
  document.body.append(slip);

  // A logo that is not decoded yet has no height, and would print blank.
  const waiting = Array.from(slip.querySelectorAll('img'), (img) =>
    img.decode ? img.decode().catch(() => undefined) : undefined,
  ).filter(Boolean);
  if (waiting.length) void Promise.all(waiting).then(() => printSlip(slip, paper));
  else printSlip(slip, paper);
}

function printSlip(slip: Element, paper: PrintSettings['paper']): void {
  if (!slip.isConnected) return;
  const height = Math.ceil(slip.getBoundingClientRect().height / PX_PER_MM) + TAIL_MM;
  const page = document.createElement('style');
  page.id = 'pos-print-page';
  const margin = (paper - PRINTABLE[paper]) / 2;
  page.textContent = `@page { size: ${paper}mm ${Math.max(height, paper)}mm; margin: 0 ${margin}mm; }`;
  document.head.append(page);
  window.print();
}
