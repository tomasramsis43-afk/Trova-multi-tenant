import { sub } from '@trova/money';
import { latin, packHint, qtyText } from './common';
import { itemLabel, ITEMS, useSearchList, type DocLine, type Item } from './data';

/** What an order line still has to be invoiced. */
export const remainingQty = (l: DocLine) => sub(l.qty, l.invoicedQty ?? '0');

/** How much of each line goes on this invoice; all that remains unless changed. */
export function InvoiceQty({
  lines,
  value,
  onChange,
}: {
  lines: DocLine[];
  value: Record<number, string>;
  onChange: (next: Record<number, string>) => void;
}) {
  const items = useSearchList<Item>(ITEMS);
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            <th>الصنف</th>
            <th className="n">المتبقي</th>
            <th className="n">في هذه الفاتورة</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const name = l.description ?? itemLabel(items.byId.get(l.itemId));
            return (
              <tr key={l.lineNo}>
                <td>
                  {name}
                  {packHint(l.pack, items.byId.get(l.itemId))}
                </td>
                <td className="n t-num">{qtyText(remainingQty(l))}</td>
                <td className="n">
                  <input
                    className="t-input t-num"
                    inputMode="decimal"
                    aria-label={`كمية السطر ${l.lineNo}`}
                    value={value[l.lineNo] ?? remainingQty(l)}
                    onChange={(e) => onChange({ ...value, [l.lineNo]: latin(e.target.value) })}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
