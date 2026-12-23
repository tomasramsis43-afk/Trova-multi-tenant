import { money } from '../purchases/common';

export { money as foreignMoney };

interface Foreign {
  currency?: string | null;
  fxRate?: string | null;
  netTotal: string;
  taxTotal: string;
  total: string;
}

/** Said on a foreign invoice or credit note: its rate, and what it is in the company's money. */
export function fxNote(doc: Foreign, base: string): string | null {
  const { currency } = doc;
  if (!currency) return null;
  return `سعر الصرف: 1 ${currency} = ${doc.fxRate} ${base}. ما يعادلها بعملة الشركة: قبل الضريبة ${money(doc.netTotal, base)}، الضريبة ${money(doc.taxTotal, base)}، الإجمالي ${money(doc.total, base)} ${base}.`;
}
