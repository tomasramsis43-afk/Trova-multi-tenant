import { money } from '../purchases/common';
import { tr } from '../../lib/i18n';

export { money as foreignMoney };

interface Foreign {
  currency?: string | null;
  fxRate?: string | null;
  netTotal: string;
  taxTotal: string;
  total: string;
}

function note(doc: Foreign, base: string, sentence: string): string | null {
  const { currency } = doc;
  if (!currency) return null;
  const vars: Record<string, string> = {
    currency,
    rate: doc.fxRate ?? '',
    base,
    net: money(doc.netTotal, base),
    tax: money(doc.taxTotal, base),
    total: money(doc.total, base),
  };
  return sentence.replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
}

const NOTE =
  'سعر الصرف: 1 {currency} = {rate} {base}. ما يعادلها بعملة الشركة: قبل الضريبة {net}، الضريبة {tax}، الإجمالي {total} {base}.';

/** Said on a foreign invoice or credit note: its rate, and what it is in the company's money. */
export const fxNote = (doc: Foreign, base: string) => note(doc, base, tr(NOTE));

/** The same sentence on the paper, which stays Arabic. */
export const fxNoteAr = (doc: Foreign, base: string) => note(doc, base, NOTE);
