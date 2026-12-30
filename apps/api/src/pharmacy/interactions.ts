import type { TenantTx } from '@trova/db';

export type Severity = 'major' | 'moderate';
export interface Interaction {
  a: string;
  b: string;
  severity: Severity;
  note: string | null;
}

/**
 * Well-known pairs, each with the Arabic spellings it may be typed as. A starting list, not a
 * complete reference: the screen says so, and the pharmacy adds its own.
 */
const NAMES: Record<string, string[]> = {
  warfarin: ['وارفارين'],
  aspirin: ['acetylsalicylic acid', 'أسبرين', 'اسيتيل ساليسيليك'],
  ibuprofen: ['ايبوبروفين'],
  diclofenac: ['ديكلوفيناك'],
  naproxen: ['نابروكسين'],
  metronidazole: ['ميترونيدازول'],
  fluconazole: ['فلوكونازول'],
  itraconazole: ['ايتراكونازول'],
  clarithromycin: ['كلاريثروميسين'],
  ciprofloxacin: ['سيبروفلوكساسين'],
  trimethoprim: ['تريميثوبريم'],
  amiodarone: ['اميودارون'],
  digoxin: ['ديجوكسين'],
  verapamil: ['فيراباميل'],
  simvastatin: ['سيمفاستاتين'],
  atorvastatin: ['أتورفاستاتين'],
  sildenafil: ['سيلدينافيل'],
  tadalafil: ['تادالافيل'],
  nitroglycerin: ['glyceryl trinitrate', 'نيتروجليسرين'],
  'isosorbide mononitrate': ['ايزوسوربيد مونونيترات'],
  'isosorbide dinitrate': ['ايزوسوربيد داينيترات'],
  methotrexate: ['ميثوتركسات'],
  clopidogrel: ['كلوبيدوجريل'],
  omeprazole: ['أوميبرازول'],
  spironolactone: ['سبيرونولاكتون'],
  'potassium chloride': ['كلوريد البوتاسيوم'],
  enalapril: ['انالابريل'],
  lisinopril: ['ليزينوبريل'],
  tramadol: ['ترامادول'],
  fluoxetine: ['فلوكستين'],
  sertraline: ['سيرترالين'],
  alprazolam: ['البرازولام'],
  diazepam: ['ديازيبام'],
  morphine: ['مورفين'],
  theophylline: ['ثيوفيللين'],
  tizanidine: ['تيزانيدين'],
  lithium: ['lithium carbonate', 'ليثيوم'],
  hydrochlorothiazide: ['هيدروكلوروثيازيد'], // terminology-ignore: a drug name
};

/** Lower case, single spaces, and one spelling for the Arabic letters typed in several ways. */
const fold = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0640]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const ALIASES = new Map(
  Object.entries(NAMES).flatMap(([name, others]) =>
    [name, ...others].map((o) => [fold(o), name] as const),
  ),
);

/** The salt written after a name changes nothing about what it interacts with. */
const SALT =
  / (sodium|potassium|calcium|hydrochloride|hcl|sulfate|sulphate|citrate|maleate|tartrate|mesylate|besylate|succinate|fumarate|carbonate|trihydrate|صوديوم|بوتاسيوم|كالسيوم|هيدروكلوريد|سلفات|كبريتات|سترات|ماليات|طرطرات)$/; // terminology-ignore: salt names of drugs

const named = (part: string): string => {
  let p = part;
  while (!ALIASES.has(p) && SALT.test(p)) p = p.replace(SALT, '');
  return ALIASES.get(p) ?? p;
};

/** The single ingredients of what was typed: "Amoxicillin + Clavulanic acid" is two. */
export function ingredients(typed: string): string[] {
  const parts = typed
    .split(/[+/,،]| و | and /i)
    .map(fold)
    .filter(Boolean);
  return [...new Set(parts.map(named))];
}

const MAJOR: [string, string[]][] = [
  [
    'warfarin',
    [
      'aspirin',
      'ibuprofen',
      'diclofenac',
      'naproxen',
      'metronidazole',
      'fluconazole',
      'amiodarone',
      'ciprofloxacin',
      'clarithromycin',
    ],
  ],
  ['simvastatin', ['clarithromycin', 'itraconazole']],
  ['atorvastatin', ['clarithromycin', 'itraconazole']],
  ['sildenafil', ['nitroglycerin', 'isosorbide mononitrate', 'isosorbide dinitrate']],
  ['tadalafil', ['nitroglycerin', 'isosorbide mononitrate', 'isosorbide dinitrate']],
  ['methotrexate', ['trimethoprim', 'ibuprofen', 'diclofenac', 'naproxen']],
  ['spironolactone', ['potassium chloride', 'enalapril', 'lisinopril']],
  ['digoxin', ['amiodarone', 'verapamil', 'clarithromycin']],
  ['tizanidine', ['ciprofloxacin']],
  ['tramadol', ['alprazolam', 'diazepam']],
  ['morphine', ['alprazolam', 'diazepam']],
];
const MODERATE: [string, string[]][] = [
  ['clopidogrel', ['omeprazole']],
  ['potassium chloride', ['enalapril', 'lisinopril']],
  ['tramadol', ['fluoxetine', 'sertraline']],
  ['theophylline', ['ciprofloxacin']],
  ['lithium', ['ibuprofen', 'diclofenac', 'hydrochlorothiazide']],
];

export const pairKey = (x: string, y: string): [string, string] => (x < y ? [x, y] : [y, x]);

export const BUILT_IN: readonly Interaction[] = (
  [
    [MAJOR, 'major'],
    [MODERATE, 'moderate'],
  ] as const
).flatMap(([list, severity]) =>
  list.flatMap(([x, others]) =>
    others.map((y) => {
      const [a, b] = pairKey(x, y);
      return { a, b, severity, note: null };
    }),
  ),
);

/** The built-in pairs and the pharmacy's own; its own say wins on the same pair. */
export async function allInteractions(tx: TenantTx): Promise<Interaction[]> {
  const pairs = new Map(BUILT_IN.map((i) => [`${i.a}|${i.b}`, i]));
  for (const own of await tx.pharmacyInteraction.findMany()) {
    pairs.set(`${own.aKey}|${own.bKey}`, {
      a: own.aKey,
      b: own.bKey,
      severity: own.severity as Severity,
      note: own.note,
    });
  }
  return [...pairs.values()];
}

export interface Warning extends Interaction {
  first: string;
  second: string;
}

/** Each interaction between two different medicines of a list; not within one combination. */
export function warningsAmong(
  medicines: { name: string; ingredient: string }[],
  pairs: readonly Interaction[],
): Warning[] {
  const found = new Map<string, Warning>();
  const parts = medicines.map((m) => ingredients(m.ingredient));
  medicines.forEach((m, i) =>
    medicines.slice(i + 1).forEach((n, k) => {
      const j = i + 1 + k;
      for (const p of pairs) {
        const hit =
          (parts[i]!.includes(p.a) && parts[j]!.includes(p.b)) ||
          (parts[i]!.includes(p.b) && parts[j]!.includes(p.a));
        if (hit)
          found.set(`${m.name}|${n.name}|${p.a}|${p.b}`, { ...p, first: m.name, second: n.name });
      }
    }),
  );
  return [...found.values()];
}

/** The interactions between the medicines among these items. */
export async function itemWarnings(tx: TenantTx, itemIds: string[]): Promise<Warning[]> {
  const drugs = await tx.drugInfo.findMany({
    where: { itemId: { in: itemIds } },
    select: { ingredient: true, item: { select: { nameAr: true } } },
  });
  if (drugs.length < 2) return [];
  return warningsAmong(
    drugs.map((d) => ({ name: d.item.nameAr, ingredient: d.ingredient })),
    await allInteractions(tx),
  );
}
