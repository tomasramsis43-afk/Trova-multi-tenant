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
const noArticle = (w: string): string => (w.length > 4 && w.startsWith('ال') ? w.slice(2) : w);

const bare = (s: string): string =>
  s
    .split(' ')
    .filter((w) => !FILLER.has(w))
    .map(noArticle)
    .join(' ');

/** Names of a family (also said as the allergy), of its members, and the endings its members share. */
interface Family {
  starts: string[];
  ends?: string[];
  /** Also warned about: the allergy of this family crosses to that one. */
  also?: string;
}

const family = (f: Family): Family => ({
  starts: f.starts.map((s) => fold(s).split(' ').map(noArticle).join(' ')),
  ends: f.ends?.map(fold),
  also: f.also,
});

const FAMILIES: Readonly<Record<string, Family>> = {
  penicillin: family({
    starts: [
      'penicillin',
      'بنسلين',
      'بنيسيلين',
      'بنسيلين',
      'augmentin',
      'أوجمنتين',
      'اوجمانتين',
      'amoxil',
      'اموكسيل',
      'curam',
      'كيورام',
      'hibiotic',
      'هاي بيوتك',
      'هايبيوتك',
      'unasyn',
      'يوناسين',
    ],
    ends: ['cillin', 'سيلين', 'سلين'],
    also: 'cephalosporin',
  }),
  cephalosporin: family({
    starts: [
      'cef',
      'ceph',
      'سيف',
    ],
  }),
  sulfonamide: family({
    starts: [
      'sulfa',
      'sulpha',
      'sulfonamide',
      'sulphonamide',
      'سلفا',
      'سلفوناميد',
      'cotrimoxazole',
      'trimoxazole',
      'septrin',
      'سبترين',
      'bactrim',
      'باكتريم',
      'كوتريموكسازول',
    ],
  }),
  nsaid: family({
    starts: [
      'nsaid',
      'مضادات الالتهاب غير',
      'مضادات التهاب غير',
      'aspirin',
      'اسبرين',
      'أسبيرين',
      'acetylsalicylic',
      'استيل ساليسيليك',
      'diclofenac',
      'ديكلوفيناك',
      'naproxen',
      'نابروكسين',
      'ketorolac',
      'كيتورولاك',
      'indomethacin',
      'اندوميثاسين',
      'brufen',
      'بروفين',
      'voltaren',
      'فولتارين',
      'cataflam',
      'كتافلام',
    ],
    ends: ['profen', 'بروفين', 'xicam', 'وكسيكام', 'coxib', 'كوكسيب'],
  }),
  macrolide: family({
    starts: ['macrolide', 'ماكرولايد', 'ماكروليد', 'zithromax', 'زيثروماكس', 'klacid', 'كلاسيد'],
    ends: ['thromycin', 'ثرومايسين', 'ثروميسين'],
  }),
  quinolone: family({
    starts: [
      'quinolone',
      'fluoroquinolone',
      'كينولون',
      'فلوروكينولون',
      'ciprobay',
      'سيبروباي',
      'tavanic',
      'تافانيك',
    ],
    ends: ['floxacin', 'فلوكساسين'],
  }),
  tetracycline: family({
    starts: ['tetracycline', 'تتراسيكلين', 'vibramycin', 'فيبرامايسين'],
    ends: ['cycline', 'سيكلين'],
  }),
  opioid: family({
    starts: [
      'opioid',
      'opiate',
      'افيون',
      'أفيونات',
      'codeine',
      'كودايين',
      'كودين',
      'morphine',
      'مورفين',
      'tramadol',
      'ترامادول',
      'tramal',
      'ترامال',
    ],
  }),
};

/** The families a name belongs to, by any of its words. */
function familiesOf(name: string): string[] {
  const words = name.split(/[^\p{L}]+/u).map(noArticle);
  const text = ` ${words.join(' ')}`;
  return Object.entries(FAMILIES)
    .filter(
      ([, f]) =>
        f.starts.some((s) => text.includes(` ${s}`)) ||
        f.ends?.some((e) => words.some((w) => w.endsWith(e))),
    )
    .map(([key]) => key);
}

/** «لا يوجد» and its like, the whole entry: nothing is recorded. */
const NONE =
  /^(لا( يوجد| توجد)?( شيء| اي)?( معروفه?)?|لا يعاني|none( known)?|nil|nk(d|f)?a|no( known)?( allergy| allergies)?)\.?$/;

/** A salt says nothing about an allergy: «sulfate» is not «sulfa». */
const SALTS = /(^|\s)(sulfate|sulphate|سلفات|كبريتات)(?=\s|$)/g;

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

/**
 * The drug as written, the stock item's name and its active ingredient, each against what is
 * recorded: by name, and by the family either belongs to.
 */
export function allergyHit(
  allergies: string | null | undefined,
  drug: string,
  itemName?: string | null,
  ingredient?: string | null,
): boolean {
  if (!allergies) return false;
  const names = [drug, itemName ?? '', ingredient ?? '']
    .map((n) => bare(fold(n)).replace(SALTS, ' ').trim())
    .filter((n) => n.length >= 3);
  const said = terms(allergies).filter((t) => !NONE.test(t));
  if (said.some((t) => names.some((n) => n.includes(t) || t.includes(n)))) return true;
  const warned = new Set(said.flatMap(familiesOf));
  for (const key of [...warned]) {
    const also = FAMILIES[key]!.also;
    if (also) warned.add(also);
  }
  return warned.size > 0 && names.some((n) => familiesOf(n).some((f) => warned.has(f)));
}
