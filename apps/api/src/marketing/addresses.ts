/** Turning what was typed on a customer or lead into an address a message can go to. */

const DIAL: Record<string, string> = { SA: '966', EG: '20' };
const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase() ?? '';
  return v.length <= 200 && EMAIL.test(v) ? v : null;
}

/** International digits without "+", as wa.me wants them. */
export function normalizePhone(raw: string | null | undefined, countryCode: string): string | null {
  if (!raw) return null;
  // Arabic-Indic and Persian digits are what an Arabic keyboard types.
  const latin = raw.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));
  if (!/^[+\d\s().-]+$/.test(latin.trim())) return null;
  const international = latin.trim().startsWith('+');
  let digits = latin.replace(/\D/g, '');
  const dial = DIAL[countryCode];
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (!international && dial) {
    if (digits.startsWith('0')) digits = dial + digits.slice(1);
    else if (countryCode === 'SA' && /^5\d{8}$/.test(digits)) digits = dial + digits;
    else if (countryCode === 'EG' && /^1\d{9}$/.test(digits)) digits = dial + digits;
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** `{{الاسم}}` and `{{الشركة}}` become the recipient's name and the sending company's. */
export function fill(template: string, name: string, company: string): string {
  return template
    .replace(/\{\{\s*الاسم\s*\}\}/g, () => name)
    .replace(/\{\{\s*الشركة\s*\}\}/g, () => company);
}
