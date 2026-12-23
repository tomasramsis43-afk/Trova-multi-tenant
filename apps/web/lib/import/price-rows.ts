import { PRICE } from '../../components/sales/amounts';
import { latin } from '../../components/sales/common';
import { numberText, openTable } from './table';
import { tr } from '../i18n';

export class SheetError extends Error {}

/** Empty stays empty (it is not a price of zero), and Excel's long fractions are cut to six. */
function priceText(raw: string) {
  if (!raw) return '';
  const text = numberText(raw);
  return /^\d+\.\d{7,}$/.test(text)
    ? Number(text)
        .toFixed(6)
        .replace(/\.?0+$/, '')
    : text;
}

/** The first sheet as code and price. */
export function priceRows(bytes: Uint8Array) {
  const table = openTable(bytes);
  const rows = table.read(table.sheets[0]!).map((l) => ({
    row: l.n,
    sku: (l.cells[0] ?? '').trim(),
    unitPrice: priceText(latin((l.cells[1] ?? '').trim())),
  }));
  // A heading has words in the price column; a price written badly has digits and is reported.
  if (rows[0] && rows[0].unitPrice && !/\d/.test(rows[0].unitPrice)) rows.shift();
  const bad = rows.find((r) => !r.sku || !PRICE.test(r.unitPrice));
  if (bad) throw new SheetError(tr('سطر {row}: رمز صنف ناقص أو سعر غير صحيح.', { row: bad.row }));
  if (rows.length === 0) throw new SheetError(tr('الملف لا يحتوي على أسعار.'));
  if (rows.length > 2000) throw new SheetError(tr('أقصى عدد 2000 سطر في المرة.'));
  return rows;
}
