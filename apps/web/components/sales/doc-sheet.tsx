'use client';

import { isZero } from '@trova/money';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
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

/** The document as it is printed: seller, customer, lines and totals. */
export function DocSheet({
  customerId,
  lines,
  totals,
  memo,
  dates,
}: {
  customerId: string;
  lines: DocLine[];
  totals: { netTotal: string; taxTotal: string; total: string };
  memo: string | null;
  dates: [string, string | null | undefined][];
}) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  const customers = useSearchList<Customer>(CUSTOMERS);
  const items = useSearchList<Item>(ITEMS);
  const [vat, setVat] = useState<string | null>(null);
  useEffect(() => {
    // Needs company.settings.view; without it the sheet prints without the number.
    api<{ vatNumber: string | null }>('/v1/company').then(
      (c) => setVat(c.vatNumber),
      () => setVat(null),
    );
  }, [access.companyId]);
  const c = customers.byId.get(customerId);
  return (
    <section className="t-panel">
      <div className="t-panel-b t-row" style={{ alignItems: 'flex-start', gap: 32 }}>
        <div>
          <b>{access.company.legalName}</b>
          {vat ? <div className="t-muted">الرقم الضريبي: {vat}</div> : null}
        </div>
        <div>
          <b>العميل: {c ? c.nameAr : '—'}</b>
          {c?.vatNumber ? <div className="t-muted">الرقم الضريبي: {c.vatNumber}</div> : null}
          {c?.address ? <div className="t-muted">{c.address}</div> : null}
        </div>
        <div className="t-push">
          {dates.map(([label, value]) =>
            value ? (
              <div key={label}>
                {label}: <span className="t-num">{formatDate(value)}</span>
              </div>
            ) : null,
          )}
        </div>
      </div>
      <div className="t-tablewrap">
        <table className="t-table">
          <thead>
            <tr>
              <th>#</th>
              <th>الصنف</th>
              <th className="n">الكمية</th>
              <th className="n">سعر الوحدة</th>
              <th className="n">خصم</th>
              <th className="n">الصافي</th>
              <th className="n">الضريبة</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.lineNo}>
                <td className="t-num">{l.lineNo}</td>
                <td>
                  {l.description ?? itemLabel(items.byId.get(l.itemId))}
                  {l.lotCode ? <span className="t-sub t-num">{l.lotCode}</span> : null}
                </td>
                <td className="n t-num">{qtyText(l.qty)}</td>
                <td className="n t-num">{money(l.unitPrice)}</td>
                <td className="n t-num">{isZero(l.discount) ? '' : money(l.discount)}</td>
                <td className="n t-num">{money(l.net)}</td>
                <td className="n t-num">
                  {money(l.tax)} <span className="t-sub">{l.taxRate}%</span>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5}>الإجمالي قبل الضريبة</td>
              <td className="n t-num" colSpan={2}>
                {money(totals.netTotal)}
              </td>
            </tr>
            <tr>
              <td colSpan={5}>ضريبة القيمة المضافة</td>
              <td className="n t-num" colSpan={2}>
                {money(totals.taxTotal)}
              </td>
            </tr>
            <tr>
              <td colSpan={5}>
                <b>الإجمالي ({currency})</b>
              </td>
              <td className="n t-num" colSpan={2}>
                <b>{money(totals.total)}</b>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      {memo ? <div className="t-panel-f t-muted">{memo}</div> : null}
    </section>
  );
}
