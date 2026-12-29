/** Whether a drug being ordered is one of the patient's recorded allergies. */
const fold = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();

/** Words said around the name of what one is allergic to. */
const FILLER = new Set(
  [
    'حساسية',
    'حساسيه',
    'من',
    'ضد',
    'تجاه',
    'دواء',
    'أدوية',
    'allergy',
    'allergic',
    'to',
    'drug',
  ].map(fold),
);

/** The article says nothing about which drug it is: «البنسلين» is «بنسلين». */
const bare = (s: string): string =>
  s
    .split(' ')
    .filter((w) => !FILLER.has(w))
    .map((w) => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w))
    .join(' ');

/** The names in a free text of allergies: split at commas and lines, and at «و» between words. */
function terms(allergies: string): string[] {
  return allergies.split(/[,،;؛\n\r/+]+/).flatMap((part) => {
    const whole = fold(part);
    // «و» may be its own word or lead the next one; the whole part is kept beside the pieces,
    // for a name that merely begins with that letter.
    const pieces = whole.split(/ (?:and |و ?)/);
    return [whole, ...(pieces.length > 1 ? pieces : [])].map(bare).filter((t) => t.length >= 3);
  });
}

export function allergyHit(
  allergies: string | null | undefined,
  drug: string,
  itemName?: string | null,
): boolean {
  if (!allergies) return false;
  const names = [drug, itemName ?? ''].map((n) => bare(fold(n))).filter((n) => n.length >= 3);
  return terms(allergies).some((t) => names.some((n) => n.includes(t) || t.includes(n)));
}
