'use client';

import { mul, roundToCurrency } from '@trova/money';
import type { EstimateDetail } from '../projects/estimate-data';
import { qtyText, useMoney } from '../sales/common';
import { A4Document } from './a4-document';

/** The client's paper: prices only, never our cost. It is Arabic like other documents. */
export function EstimatePaper({ estimate: e }: { estimate: EstimateDetail }) {
  const { money, currency } = useMoney();
  return (
    <A4Document
      title="مقايسة وعرض سعر"
      number={String(e.number)}
      warning={null}
      dates={[
        ['التاريخ', e.date],
        ['سارية حتى', e.validUntil],
      ]}
      customer={{ nameAr: e.customerName ?? '—', vatNumber: e.customerVatNumber, address: null }}
      lines={[]}
      totals={{ netTotal: e.price, taxTotal: '0', total: e.price }}
      notes={[e.notes, 'الأسعار لا تشمل ضريبة القيمة المضافة.']}
      body={
        <table className="a4-lines">
          <thead>
            <tr>
              <th>#</th>
              <th className="a4-item">بيان الأعمال</th>
              <th>الوحدة</th>
              <th className="n">الكمية</th>
              <th className="n">سعر الوحدة</th>
              <th className="n">القيمة</th>
            </tr>
          </thead>
          <tbody>
            {e.lines.map((l, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td className="a4-item">{l.description}</td>
                <td>{l.unit}</td>
                <td className="n">{qtyText(l.qty)}</td>
                <td className="n">{money(l.unitPrice)}</td>
                <td className="n">{money(roundToCurrency(mul(l.qty, l.unitPrice), currency))}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={5}>الإجمالي</td>
              <td className="n">{money(e.price)}</td>
            </tr>
          </tbody>
        </table>
      }
    />
  );
}
