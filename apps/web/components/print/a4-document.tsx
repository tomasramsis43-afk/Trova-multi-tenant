'use client';

import { add, isZero } from '@trova/money';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import { qtyText, useMoney } from '../sales/common';
import { PrintPortal } from './print-portal';

interface Seller {
  legalName: string;
  tradeName: string | null;
  vatNumber: string | null;
  crNumber: string | null;
}

/**
 * The seller's printed details. The second address is for a server that has not been
 * redeployed yet; it needs company.settings.view.
 */
function useSeller(): Seller {
  const { access } = useSession();
  const [seller, setSeller] = useState<Seller | null>(null);
  useEffect(() => {
    setSeller(null);
    api<Seller>('/v1/sales/print-header')
      .catch(() => api<Seller>('/v1/company'))
      .then(setSeller, () => setSeller(null));
  }, [access.companyId]);
  return (
    seller ?? {
      legalName: access.company.legalName,
      tradeName: null,
      vatNumber: null,
      crNumber: null,
    }
  );
}

export interface A4Line {
  key: number;
  name: string;
  qty: string;
  unitPrice: string | null;
  discount: string | null;
  net: string;
  tax: string;
  taxRate: string | null;
}

export interface A4DocumentProps {
  title: string;
  number: string | null;
  /** Said across the top when the paper is not a final document. */
  warning: string | null;
  dates: [string, string | null | undefined][];
  customer: { nameAr: string; vatNumber: string | null; address: string | null } | null;
  lines: A4Line[];
  totals: { netTotal: string; taxTotal: string; total: string };
  notes: (string | null | undefined)[];
}

/** A sales document on A4. It is not an e-invoice: no QR code and no tax authority stamp. */
export function A4Document(doc: A4DocumentProps) {
  const seller = useSeller();
  const { money, currency } = useMoney();
  const discounts = doc.lines.some((l) => l.discount && !isZero(l.discount));
  const prices = doc.lines.some((l) => l.unitPrice !== null);
  return (
    <PrintPortal page="size: A4; margin: 12mm;">
      <div className="a4">
        {doc.warning ? <div className="a4-warn">{doc.warning}</div> : null}
        <div className="a4-head">
          <div>
            <h2>{seller.tradeName ?? seller.legalName}</h2>
            {seller.tradeName ? <div>{seller.legalName}</div> : null}
            {seller.vatNumber ? <div>الرقم الضريبي: {seller.vatNumber}</div> : null}
            {seller.crNumber ? <div>السجل التجاري: {seller.crNumber}</div> : null}
          </div>
          <div>
            <h1>{doc.title}</h1>
            {doc.number ? <div>رقم: {doc.number}</div> : null}
            {doc.dates.map(([label, value]) =>
              value ? (
                <div key={label}>
                  {label}: {formatDate(value)}
                </div>
              ) : null,
            )}
          </div>
        </div>
        <div className="a4-parties">
          <div>
            <b>العميل: {doc.customer?.nameAr ?? '—'}</b>
            {doc.customer?.vatNumber ? <div>الرقم الضريبي: {doc.customer.vatNumber}</div> : null}
            {doc.customer?.address ? <div>{doc.customer.address}</div> : null}
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>الصنف</th>
              <th className="n">الكمية</th>
              {prices ? <th className="n">سعر الوحدة</th> : null}
              {discounts ? <th className="n">خصم</th> : null}
              <th className="n">الصافي</th>
              <th className="n">الضريبة</th>
              <th className="n">الإجمالي</th>
            </tr>
          </thead>
          <tbody>
            {doc.lines.map((l) => (
              <tr key={l.key}>
                <td>{l.key}</td>
                <td>{l.name}</td>
                <td className="n">{qtyText(l.qty)}</td>
                {prices ? <td className="n">{l.unitPrice ? money(l.unitPrice) : ''}</td> : null}
                {discounts ? (
                  <td className="n">
                    {l.discount && !isZero(l.discount) ? money(l.discount) : ''}
                  </td>
                ) : null}
                <td className="n">{money(l.net)}</td>
                <td className="n">
                  {money(l.tax)}
                  {l.taxRate !== null ? ` (${l.taxRate}%)` : ''}
                </td>
                <td className="n">{money(add(l.net, l.tax))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="a4-totals">
          <tbody>
            <tr>
              <td>الإجمالي قبل الضريبة</td>
              <td className="n">{money(doc.totals.netTotal)}</td>
            </tr>
            <tr>
              <td>ضريبة القيمة المضافة</td>
              <td className="n">{money(doc.totals.taxTotal)}</td>
            </tr>
            <tr>
              <td>
                <b>الإجمالي ({currency})</b>
              </td>
              <td className="n">
                <b>{money(doc.totals.total)}</b>
              </td>
            </tr>
          </tbody>
        </table>
        {doc.notes.map((n, i) =>
          n ? (
            <div className="a4-memo" key={i}>
              {n}
            </div>
          ) : null,
        )}
      </div>
    </PrintPortal>
  );
}
