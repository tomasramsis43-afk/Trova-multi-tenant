'use client';

import { isZero } from '@trova/money';
import { currencyLabelAr, formatDate } from '../../lib/format';
import type { Account } from '../../lib/types';
import { A4Document } from '../print/a4-document';
import { money as foreignMoney } from '../purchases/common';
import { useMoney } from './common';
import type { Customer, Receipt } from './data';

/**
 * A receipt voucher on A4, in Arabic whatever the screen's language. The Arabic screen
 * prints itself, so this is only used under the English one.
 */
export function ReceiptPaper({
  receipt,
  customer,
  account,
  numbers,
  left,
}: {
  receipt: Receipt;
  customer: Customer | undefined;
  account: Pick<Account, 'code' | 'nameAr'> | null | undefined;
  numbers: Map<string, string | null>;
  /** Received and not yet set against an invoice. */
  left: string;
}) {
  const { money, currency } = useMoney();
  return (
    <A4Document
      title="سند قبض"
      number={receipt.number}
      warning={receipt.reversal ? `سند معكوس بتاريخ ${formatDate(receipt.reversal.date)}` : null}
      customer={customer ?? null}
      dates={[['التاريخ', receipt.date]]}
      lines={[]}
      totals={{ netTotal: receipt.amount, taxTotal: '0', total: receipt.amount }}
      notes={[
        receipt.reference ? `المرجع: ${receipt.reference}` : null,
        receipt.memo,
        receipt.reversal?.reason,
      ]}
      body={
        <>
          <p>
            المبلغ المقبوض:{' '}
            <b>
              {money(receipt.amount)} {currencyLabelAr(currency)}
            </b>
          </p>
          {receipt.currency ? (
            <p>
              دفع العميل {foreignMoney(receipt.fxAmount!, receipt.currency)} {receipt.currency}.
              مبالغ الفواتير بعملة الشركة بسعر كل فاتورة، وفرقها عن المبلغ المقبوض فرق صرف.
            </p>
          ) : null}
          {account ? (
            <p>
              في حساب: {account.code} {account.nameAr}
            </p>
          ) : null}
          {!receipt.reversal && !isZero(left) ? <p>غير الموزع: {money(left)}</p> : null}
          {receipt.allocations.length ? (
            <table>
              <thead>
                <tr>
                  <th>الفاتورة</th>
                  <th className="n">المبلغ</th>
                </tr>
              </thead>
              <tbody>
                {receipt.allocations.map((a, n) => (
                  <tr key={a.invoiceId ?? n}>
                    <td>{a.invoiceId ? (numbers.get(a.invoiceId) ?? '—') : 'فاتورة في فرع آخر'}</td>
                    <td className="n">
                      {money(a.amount)}
                      {receipt.currency ? (
                        <div>
                          {foreignMoney(a.fxAmount!, receipt.currency)} {receipt.currency}
                        </div>
                      ) : null}
                    </td>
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
              </tr>
              <tr>
                <td style={{ height: '16mm' }} />
                <td />
              </tr>
            </tbody>
          </table>
        </>
      }
    />
  );
}
