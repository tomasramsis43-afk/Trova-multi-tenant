'use client';

import { isZero } from '@trova/money';
import { formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import { A4Document } from '../print/a4-document';
import { qtyText, useMoney } from './common';
import {
  CUSTOMERS,
  itemLabel,
  ITEMS,
  useSearchList,
  type Customer,
  type DocLine,
  type Item,
} from './data';
import { foreignMoney } from './fx';
import { tr } from '../../lib/i18n';

/** The document as it is printed: seller, customer, lines and totals. */
export function DocSheet({
  customerId,
  lines,
  totals,
  memo,
  printMemo = memo,
  dates,
  print,
  named = true,
  currency: foreign,
}: {
  customerId: string;
  lines: DocLine[];
  totals: { netTotal: string; taxTotal: string; total: string };
  memo: string | null;
  /** The memo on the paper, when the screen words it in another language. */
  printMemo?: string | null;
  dates: [string, string | null | undefined][];
  print: { title: string; number: string | null; warning: string | null; qr?: string | null };
  /** False where the screen names the seller and customer above. The paper always does. */
  named?: boolean;
  /** Of the lines and totals, when it is not the company's. */
  currency?: string;
}) {
  const { access } = useSession();
  const base = useMoney();
  const currency = foreign ?? base.currency;
  const money = foreign ? (v: string) => foreignMoney(v, foreign) : base.money;
  const customers = useSearchList<Customer>(CUSTOMERS);
  const items = useSearchList<Item>(ITEMS);
  const c = customers.byId.get(customerId);
  const inBase = (l: DocLine) =>
    `= ${qtyText(l.qty)} ${items.byId.get(l.itemId)?.baseUnit ?? ''}`.trim();
  const withTax = (v: string) => (
    <span className="t-sub">
      {tr('شامل الضريبة')} {money(v)}
    </span>
  );
  return (
    <section className="t-panel">
      <div className="t-panel-b t-row" style={{ alignItems: 'flex-start', gap: 32 }}>
        {named ? (
          <div>
            <b>{access.company.legalName}</b>
          </div>
        ) : null}
        <div>
          {named ? (
            <b>
              {tr('العميل:')} {c ? c.nameAr : '—'}
            </b>
          ) : null}
          {c?.vatNumber ? (
            <div className="t-muted">
              {tr('الرقم الضريبي:')} {c.vatNumber}
            </div>
          ) : null}
          {c?.address ? <div className="t-muted">{c.address}</div> : null}
        </div>
        <div className="t-push">
          {dates.map(([label, value]) =>
            value ? (
              <div key={label}>
                {tr(label)}: <span className="t-num">{formatDate(value)}</span>
              </div>
            ) : null,
          )}
        </div>
      </div>
      <div className="t-tablewrap">
        <table className="t-table t-lines">
          <thead>
            <tr>
              <th>#</th>
              <th>{tr('الصنف')}</th>
              <th className="n">{tr('الكمية')}</th>
              <th className="n">{tr('سعر الوحدة')}</th>
              <th className="n">{tr('خصم')}</th>
              <th className="n">{tr('الصافي')}</th>
              <th className="n">{tr('الضريبة')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.lineNo}>
                <td className="c-no t-num">{l.lineNo}</td>
                <td className="c-item">
                  {l.description ?? itemLabel(items.byId.get(l.itemId))}
                  {l.lotCode ? <span className="t-sub t-num">{l.lotCode}</span> : null}
                </td>
                <td className="c-qty n t-num">
                  {l.pack ? `${qtyText(l.pack.qty)} ${l.pack.unit}` : qtyText(l.qty)}
                  {l.pack ? <span className="t-sub">{inBase(l)}</span> : null}
                </td>
                <td className="c-price n t-num">
                  {money(l.pack?.unitPrice ?? l.unitPrice)}
                  {l.grossUnitPrice != null ? withTax(l.grossUnitPrice) : null}
                </td>
                <td className="c-discount n t-num">
                  {isZero(l.discount) ? '' : money(l.discount)}
                  {l.grossDiscount != null && !isZero(l.grossDiscount)
                    ? withTax(l.grossDiscount)
                    : null}
                </td>
                <td className="c-net n t-num">{money(l.net)}</td>
                <td className="c-tax n t-num">
                  {money(l.tax)} <span className="t-sub">{l.taxRate}%</span>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5}>{tr('الإجمالي قبل الضريبة')}</td>
              <td className="n t-num" colSpan={2}>
                {money(totals.netTotal)}
              </td>
            </tr>
            <tr>
              <td colSpan={5}>{tr('ضريبة القيمة المضافة')}</td>
              <td className="n t-num" colSpan={2}>
                {money(totals.taxTotal)}
              </td>
            </tr>
            <tr>
              <td colSpan={5}>
                <b>
                  {tr('الإجمالي (')}
                  {currency})
                </b>
              </td>
              <td className="n t-num" colSpan={2}>
                <b>{money(totals.total)}</b>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {memo ? <div className="t-panel-f t-muted">{memo}</div> : null}
      <A4Document
        {...print}
        dates={dates}
        customer={c ?? null}
        lines={lines.map((l) => ({
          key: l.lineNo,
          name: l.description ?? itemLabel(items.byId.get(l.itemId)),
          qty: l.pack?.qty ?? l.qty,
          unitPrice: l.pack?.unitPrice ?? l.unitPrice,
          ...(l.pack ? { unit: l.pack.unit, inBase: inBase(l) } : {}),
          discount: l.discount,
          grossUnitPrice: l.grossUnitPrice,
          grossDiscount: l.grossDiscount,
          net: l.net,
          tax: l.tax,
          taxRate: l.taxRate,
        }))}
        totals={totals}
        notes={[printMemo]}
        currency={foreign}
      />
    </section>
  );
}
