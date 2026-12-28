// Typed commands of the bottom bar (docs/DESIGN_SYSTEM.md section 5): plain rules, no AI and
// no server. A command only opens a screen or shows a figure; nothing is saved from here.
import { can, normalize, type Access } from './nav';
import { suits } from './sector-screens';

export type Figure =
  'salesToday' | 'salesMonth' | 'profitMonth' | 'cash' | 'receivable' | 'payable';

/** The name as typed, and `alt`: the same with its first «ل» kept, for a name that starts so. */
interface Named {
  name?: string;
  alt?: string;
}

export type Command =
  | ({ kind: 'new'; doc: 'invoice' | 'quote' | 'order' } & Named)
  | ({ kind: 'receipt'; amount?: string } & Named)
  | ({ kind: 'invoices' } & Named)
  | ({ kind: 'statement'; party?: 'customer' | 'supplier' } & Named)
  | { kind: 'overdue' }
  | { kind: 'number'; number: string }
  | { kind: 'figure'; figure: Figure };

interface Word {
  /** As typed, to search the server with. */
  raw: string;
  /** Folded, to match the rules with. */
  key: string;
}

const list = (text: string) => new Set(text.split(' '));

/** Asking for something to be made: enough to mean "new" without the word. */
const MAKE = list('اعمل سجل انشئ انشاء اضف ضيف سوي سو اصدر حرر جهز');
const POLITE = list(
  'افتح اعرض هات وريني ورني طلع اريد ابغي ابي عايز عاوز عايزه محتاج ممكن قم لي لنا رجاء',
);
const NEW = list('جديد جديده');
/** First words that make «فواتير …» or «فاتورة …» something else than a customer's. */
const NOT_A_CUSTOMER = list(
  'المبيعات مبيعات البيع بيع الشراء شراء المشتريات مشتريات المورد مورد الموردين موردين ' +
    'متاخره المتاخره مسدده المسدده غير المسوده مسوده مسودات الالكترونيه الكترونيه ' +
    'اليوم الشهر الاسعار اسعار جديده جديد',
);
const CURRENCY = list('ريال ريالا ريالات ر.س رس sar جنيه جنيها ج.م جم egp');
const BIG = list('الف الاف مليون k');
const AMOUNT = /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;

/** Arabic-Indic and Persian digits and their separators, as Latin ones. */
function latinDigits(text: string): string {
  return text
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\u066C/g, ',')
    .replace(/\u066B/g, '.');
}

function words(text: string): Word[] {
  return latinDigits(text)
    .replace(/[؟?!«»"“”:]/g, ' ')
    .replace(/[.،,]+(?=\s|$)/g, ' ')
    .split(/\s+/)
    .map((raw) => ({ raw, key: normalize(raw) }))
    .filter((w) => w.key);
}

const TODAY = '(?:اليوم|النهارده|النهاردا|انهارده)';
const MONTH = '(?:(?:خلال |في )?(?:(?:هذا|هاذا) الشهر|الشهر (?:ده|دا|هذا|الحالي)|هالشهر|الشهر))';
const ASK = '(?:كم|كام|بكم|بكام|قد ايه|ايش|وش)';
const rule = (body: string) => new RegExp(`^${body}$`);
const either = (subject: string, period: string) =>
  rule(`(?:${ASK} )?(?:${subject})(?: ${ASK})? ${period}(?: ${ASK})?`);

const FIGURES: [Figure, RegExp[]][] = [
  ['salesToday', [either('بعنا|مبيعاتنا|المبيعات|مبيعات', TODAY)]],
  ['salesMonth', [either('بعنا|مبيعاتنا|المبيعات|مبيعات', MONTH)]],
  ['profitMonth', [either('ربحنا|كسبنا|ارباحنا|ارباح|الارباح|ربح|الربح|صافي الربح', MONTH)]],
  [
    'cash',
    [
      rule(
        `${ASK} (?:معي|معايا|معنا|معانا|عندي|عندنا)(?: (?:فلوس|كاش|نقد|سيوله))?(?: في (?:الصندوق|الخزنه|البنك))?`,
      ),
      rule(`(?:معي|معايا|معنا|معانا|عندي|عندنا) ${ASK}(?: (?:فلوس|كاش))?`),
      rule(
        `(?:${ASK} )?(?:رصيد|فلوس) (?:الصندوق|الخزنه|الخزينه|البنك|النقديه)(?: والبنك)?(?: ${ASK})?`,
      ),
      rule(`${ASK} (?:في )?(?:الصندوق|الخزنه|الخزينه)`),
    ],
  ],
  [
    'receivable',
    [
      rule(
        `(?:${ASK} )?(?:لي|لنا|لينا|فلوسي|فلوسنا)(?: ${ASK})? (?:عند|علي|لدي) (?:العملاء|الزباين|الزبائن)`,
      ),
      rule(`(?:${ASK} )?(?:ال)?مستحق(?:ات)? (?:علي|عند) (?:العملاء|الزباين|الزبائن)`),
    ],
  ],
  [
    'payable',
    [
      rule(`(?:${ASK} )?(?:علي|علينا)(?: ${ASK})? (?:للموردين|للمورد)`),
      rule(`(?:${ASK} )?(?:ال)?مستحق(?:ات)? (?:للموردين|الموردين)`),
    ],
  ],
];

/** The words from `at` on as a name, with a leading «ل», «إلى», «العميل» and the like taken off. */
function nameFrom(rest: Word[], { lam = true } = {}): Named & { tied: boolean } {
  let ws = rest;
  let tied = false;
  let alt: string | undefined;
  const drop = () => (ws = ws.slice(1));
  const first = () => ws[0]?.key ?? '';
  if (first() === 'ل' || first() === 'الي') {
    drop();
    tied = true;
  } else if (lam && /^ل.{2,}/.test(first())) {
    const bare = ws[0]!.raw.replace(/^ل[\u064B-\u065F\u0640]*/, '');
    const raw = bare.startsWith('ل') ? `ا${bare}` : bare;
    alt = ws.map((w) => w.raw).join(' ');
    ws = [{ raw, key: normalize(raw) }, ...ws.slice(1)];
    tied = true;
  }
  if (/^(العميل|عميل|الزبون|زبون)$/.test(first())) drop();
  const name = ws
    .map((w) => w.raw)
    .join(' ')
    .slice(0, 100);
  return name ? { name, ...(alt ? { alt } : {}), tied } : { tied };
}

const named = ({ name, alt }: Named): Named => (name ? { name, ...(alt ? { alt } : {}) } : {});

/** «فاتورة», «عرض سعر» or «أمر بيع», then who it is for. */
function newDocument(ws: Word[], make: boolean): Command | null {
  const two = `${ws[0]?.key} ${ws[1]?.key ?? ''}`;
  let doc: 'invoice' | 'quote' | 'order';
  let at = 2;
  if (/^(عرض (سعر|اسعار)) ?$/.test(two)) doc = 'quote';
  else if (/^(امر|طلب) بيع ?$/.test(two)) doc = 'order';
  else if (ws[0]?.key === 'فاتوره' || ws[0]?.key === 'الفاتوره') {
    doc = 'invoice';
    at = 1;
  } else return null;
  let fresh = make;
  while (ws[at] && (NEW.has(ws[at]!.key) || /^(مبيعات|بيع)$/.test(ws[at]!.key))) {
    fresh ||= NEW.has(ws[at]!.key);
    at++;
  }
  const who = nameFrom(ws.slice(at));
  if (!who.name) return fresh && !who.tied ? { kind: 'new', doc } : null;
  if (!who.tied && !fresh) return null;
  const head = normalize(who.name).split(' ')[0]!;
  if (NOT_A_CUSTOMER.has(head) || head === 'من') return null;
  return { kind: 'new', doc, ...named(who) };
}

const RECEIPT = /^(دفعه|قبض|تحصيل|استلمت|استلمنا|حصلت|حصلنا|وصلنا)$/;

function receipt(ws: Word[], make: boolean): Command | null {
  let rest = [...ws];
  let amount: string | undefined;
  let fresh = make;
  const from = () => {
    const i = rest.findIndex((w) => w.key === 'من');
    return i < 0 ? rest.length : i;
  };
  // The amount: before «من», or after the name when it is clearly money.
  const at = rest.findIndex((w, i) => {
    if (!AMOUNT.test(w.key.replace(/^ب/, ''))) return false;
    if (i < from()) return true;
    const before = rest[i - 1]?.key ?? '';
    const after = rest[i + 1]?.key ?? '';
    return (
      /^(ب?مبلغ)$/.test(before) || CURRENCY.has(after) || (i === rest.length - 1 && i - from() > 2)
    );
  });
  if (at >= 0) {
    // «10 آلاف» is not guessed at: the amount is left for the form.
    const big = BIG.has(rest[at + 1]?.key ?? '');
    if (!big) amount = rest[at]!.key.replace(/^ب/, '').replace(/,/g, '');
    let start = at;
    let end = at + (big || CURRENCY.has(rest[at + 1]?.key ?? '') ? 2 : 1);
    if (CURRENCY.has(rest[end]?.key ?? '')) end++;
    if (/^(ب|ب?مبلغ|بقيمه)$/.test(rest[start - 1]?.key ?? '')) start--;
    rest.splice(start, end - start);
  }
  let trigger = false;
  if (rest[0]?.key === 'سند' && rest[1]?.key === 'قبض') {
    trigger = true;
    rest = rest.slice(2);
  } else if (rest[0] && RECEIPT.test(rest[0].key)) {
    trigger = true;
    fresh ||= /^(استلم|حصل|وصلنا)/.test(rest[0].key);
    rest = rest.slice(1);
  }
  while (rest[0] && NEW.has(rest[0].key)) {
    fresh = true;
    rest = rest.slice(1);
  }
  const paidBy = rest[0]?.key === 'من';
  // «سجّل 500 من …» without the word still means money received.
  if (!trigger && !(make && amount && paidBy)) return null;
  if (!rest.length) return fresh || amount ? { kind: 'receipt', ...(amount && { amount }) } : null;
  // «دفعة لمورد» is money paid out: only «من» (or «سند قبض ل») is a receipt.
  const voucher = ws.some((w) => w.key === 'سند');
  if (!paidBy && !(voucher && rest[0]!.key.startsWith('ل'))) return null;
  const who = nameFrom(paidBy ? rest.slice(1) : rest, { lam: !paidBy });
  if (!who.name || NOT_A_CUSTOMER.has(normalize(who.name).split(' ')[0]!)) return null;
  return { kind: 'receipt', ...named(who), ...(amount && { amount }) };
}

function invoicesOf(ws: Word[]): Command | null {
  if (!/^(ال)?فواتير$/.test(ws[0]?.key ?? '')) return null;
  let rest = ws.slice(1);
  if (/^(ال)?متاخره$/.test(rest.map((w) => w.key).join(' '))) return { kind: 'overdue' };
  // «فواتير المبيعات» is the screen; «فواتير المبيعات لمكتب الوادي» is a customer's.
  let sales = false;
  if (/^(ال)?(مبيعات|بيع)$/.test(rest[0]?.key ?? '')) {
    sales = true;
    rest = rest.slice(1);
  }
  if (/^(من|حق|بتاعه|بتاعت|تبع)$/.test(rest[0]?.key ?? '')) rest = rest.slice(1);
  else if (rest[0]?.key === 'الخاصه') rest = rest.slice(rest[1]?.key === 'ب' ? 2 : 1);
  const who = nameFrom(rest);
  if (!who.name || (sales && !who.tied)) return null;
  if (NOT_A_CUSTOMER.has(normalize(who.name).split(' ')[0]!)) return null;
  return { kind: 'invoices', ...named(who) };
}

function statement(ws: Word[]): Command | null {
  if (!/^(ال)?كشف$/.test(ws[0]?.key ?? '') || !/^(ال)?حساب$/.test(ws[1]?.key ?? '')) return null;
  let rest = ws.slice(2);
  let party: 'customer' | 'supplier' | undefined;
  const who = () => rest[0]?.key.replace(/^لل/, 'ال') ?? '';
  if (/^(ال)?مورد$/.test(who())) party = 'supplier';
  else if (/^(ال)?(عميل|زبون)$/.test(who())) party = 'customer';
  if (party) rest = rest.slice(1);
  const name = nameFrom(rest);
  if (!name.name || /^(ال)?(عملاء|موردين)$/.test(normalize(name.name))) return null;
  return { kind: 'statement', ...named(name), ...(party && { party }) };
}

/** What the typed text asks for, or null when it is only a screen's name (or nothing known). */
export function parseCommand(text: string): Command | null {
  let ws = words(text);
  let make = false;
  for (;;) {
    const two = `${ws[0]?.key} ${ws[1]?.key}`;
    if (two === 'من فضلك' || two === 'لو سمحت') ws = ws.slice(2);
    else if (ws[0] && (MAKE.has(ws[0].key) || POLITE.has(ws[0].key))) {
      // «لي كم عند العملاء» is a question, not a polite word.
      if (ws[0].key === 'لي' && /^(كم|كام)$/.test(ws[1]?.key ?? '')) break;
      make ||= MAKE.has(ws[0].key);
      ws = ws.slice(1);
    } else break;
  }
  if (!ws.length) return null;
  const phrase = ws.map((w) => w.key).join(' ');

  const figure = FIGURES.find(([, rules]) => rules.some((r) => r.test(phrase)));
  if (figure) return { kind: 'figure', figure: figure[0] };
  if (/^(ال)?فواتير (ال)?متاخره$|^المتاخرات$/.test(phrase)) return { kind: 'overdue' };
  const number = /^(?:(?:ال)?فاتوره )?(?:رقم )?(inv[- ]?\d+|\d+)$/.exec(phrase);
  if (number) {
    return { kind: 'number', number: number[1]!.toUpperCase().replace(/^INV ?(?=\d)/, 'INV-') };
  }
  return statement(ws) ?? invoicesOf(ws) ?? newDocument(ws, make) ?? receipt(ws, make);
}

/** The permission and the app a command's target screen asks for. */
const NEEDS: Record<Command['kind'], [permission: string, module: string]> = {
  new: ['sales.invoices.create', 'sales'],
  receipt: ['sales.receipts.create', 'sales'],
  invoices: ['sales.invoices.view', 'sales'],
  overdue: ['sales.invoices.view', 'sales'],
  number: ['sales.invoices.view', 'sales'],
  statement: ['accounting.reports.view', 'accounting'],
  figure: ['accounting.reports.view', 'accounting'],
};

export function commandAllowed(command: Command, access: Access | null): boolean {
  if (!access) return false;
  const [permission, module] = NEEDS[command.kind];
  // Quotes and sales orders are not every line of business's.
  if (command.kind === 'new' && command.doc !== 'invoice' && !suits('sales-orders', access)) {
    return false;
  }
  return access.modules.includes(module) && can(access, permission);
}

const EXAMPLES = [
  'فاتورة لمكتب الوادي',
  'قبض 500 من مكتب الوادي',
  'كم بعنا اليوم',
  'كشف حساب مكتب الوادي',
  'الفواتير المتأخرة',
];

/** A few things to type, only ones this user may do. */
export function exampleCommands(access: Access | null): string[] {
  return EXAMPLES.filter((e) => commandAllowed(parseCommand(e)!, access)).slice(0, 4);
}

/** An id from the address bar, or nothing when it is not one. */
export function urlId(value: string | null | undefined): string {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : '';
}
