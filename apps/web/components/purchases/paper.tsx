'use client';

import { A4Document, type A4Line } from '../print/a4-document';
import { currencyLabelAr } from '../../lib/format';
import { inBase, money } from './common';
import type { Pack } from './types';

interface Line {
  lineNo: number;
  name: string;
  qty: string;
  unitPrice: string;
  pack?: Pack | null;
  baseUnit?: string;
  discount?: string | null;
  net: string;
  tax: string;
  taxRate?: string | null;
}

const party = (name: string) => ({ nameAr: name || '—', vatNumber: null, address: null });

/** A purchase order or a supplier's bill on A4. */
export function PurchasePaper({
  title,
  number,
  warning,
  supplier,
  dates,
  lines,
  totals,
  notes,
  currency,
}: {
  /** Of the lines and totals, when it is not the company's. */
  currency?: string;
  title: string;
  number: string | null;
  warning: string | null;
  supplier: string;
  dates: [string, string | null | undefined][];
  lines: Line[];
  totals: { netTotal: string; taxTotal: string; total: string };
  notes: (string | null | undefined)[];
}) {
  return (
    <A4Document
      title={title}
      number={number}
      warning={warning}
      partyLabel="المورد"
      customer={party(supplier)}
      dates={dates}
      lines={lines.map((l): A4Line => ({
        key: l.lineNo,
        name: l.name,
        qty: l.pack?.qty ?? l.qty,
        unitPrice: l.pack?.unitPrice ?? l.unitPrice,
        ...(l.pack ? { unit: l.pack.unit, inBase: inBase(l.qty, l.baseUnit) } : {}),
        discount: l.discount ?? null,
        net: l.net,
        tax: l.tax,
        taxRate: l.taxRate ?? null,
      }))}
      totals={totals}
      notes={notes}
      currency={currency}
    />
  );
}

/** A payment voucher on A4, with the places to sign. */
export function VoucherPaper({
  number,
  warning,
  supplier,
  date,
  amount,
  currency,
  reference,
  memo,
  settles,
  unallocated,
}: {
  number: string | null;
  warning: string | null;
  supplier: string;
  date: string;
  amount: string;
  currency: string;
  reference: string | null;
  memo: string | null;
  settles: { number: string; amount: string }[];
  /** Paid but not yet set against a bill. Empty when there is none. */
  unallocated: string | null;
}) {
  return (
    <A4Document
      title="سند صرف"
      number={number}
      warning={warning}
      partyLabel="المستفيد"
      customer={party(supplier)}
      dates={[['التاريخ', date]]}
      lines={[]}
      totals={{ netTotal: amount, taxTotal: '0', total: amount }}
      notes={[reference ? `المرجع: ${reference}` : null, memo]}
      body={
        <>
          <p>
            المبلغ المصروف:{' '}
            <b>
              {money(amount, currency)} {currencyLabelAr(currency)}
            </b>
          </p>
          {unallocated ? <p>غير موزّع على فواتير: {money(unallocated, currency)}</p> : null}
          {settles.length ? (
            <table>
              <thead>
                <tr>
                  <th>سداد فاتورة</th>
                  <th className="n">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {settles.map((s) => (
                  <tr key={s.number}>
                    <td>{s.number}</td>
                    <td className="n">{money(s.amount, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          <table className="a4-totals a4-sign">
            <tbody>
              <tr>
                <td>المستلم</td>
                <td>التوقيع</td>
                <td>المحاسب</td>
                <td>المدير</td>
              </tr>
              <tr>
                <td style={{ height: 48 }} />
                <td />
                <td />
                <td />
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}
