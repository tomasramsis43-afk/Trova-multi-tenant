'use client';

import { add, compare, sub } from '@trova/money';
import { formatDate } from '../../lib/format';
import { money as foreignMoney } from '../purchases/common';
import { isExactAmount } from './amounts';
import { latin, useMoney } from './common';
import type { OpenInvoice } from './data';
import { tr } from '../../lib/i18n';

export type Allocated = Record<string, string>;

export function checkAllocations(
  open: OpenInvoice[],
  values: Allocated,
  currency: string,
  available: string,
  date?: string,
) {
  const rows = open
    .filter((i) => values[i.id])
    .map((i) => ({ invoiceId: i.id, amount: values[i.id]!, invoice: i }));
  const good = rows.filter(
    (r) => isExactAmount(r.amount, currency) && compare(r.amount, r.invoice.open) <= 0,
  );
  const sum = add('0', ...good.map((r) => r.amount));
  const early = date !== undefined && rows.some((r) => date < r.invoice.date);
  return {
    allocations: rows.map(({ invoiceId, amount }) => ({ invoiceId, amount })),
    sum,
    early,
    valid: good.length === rows.length && !early && compare(sum, available) <= 0,
  };
}

/** Oldest due first, as the server lists them, until the money runs out. */
export function spread(open: OpenInvoice[], available: string): Allocated {
  const out: Allocated = {};
  let left = available;
  for (const i of open) {
    if (compare(left, '0') <= 0) break;
    const take = compare(left, i.open) < 0 ? left : i.open;
    out[i.id] = take;
    left = sub(left, take);
  }
  return out;
}

export function AllocationTable({
  open,
  values,
  onChange,
  foreign,
}: {
  open: OpenInvoice[];
  values: Allocated;
  onChange: (v: Allocated) => void;
  /** The currency of `open` when it is not the company's. */
  foreign?: string;
}) {
  const base = useMoney();
  const currency = foreign ?? base.currency;
  const money = foreign ? (v: string) => foreignMoney(v, foreign) : base.money;
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('الفاتورة')}</th>
            <th>{tr('الاستحقاق')}</th>
            <th className="n">{tr('المتبقي')}</th>
            <th style={{ minWidth: 120 }}>{tr('المبلغ الموزع')}</th>
          </tr>
        </thead>
        <tbody>
          {open.map((i) => {
            const v = values[i.id] ?? '';
            const bad = v !== '' && !(isExactAmount(v, currency) && compare(v, i.open) <= 0);
            return (
              <tr key={i.id}>
                <td className="c-wide t-num">{i.number}</td>
                <td data-label={tr('الاستحقاق')} className="t-num">
                  {formatDate(i.dueDate)}
                </td>
                <td data-label={tr('المتبقي')} className="n t-num">
                  {money(i.open)}
                </td>
                <td data-label={tr('المبلغ الموزع')}>
                  <input
                    className="t-input t-num"
                    dir="ltr"
                    inputMode="decimal"
                    aria-label={tr('المبلغ الموزع على {number}', { number: i.number })}
                    aria-invalid={bad ? true : undefined}
                    value={v}
                    onChange={(e) => onChange({ ...values, [i.id]: latin(e.target.value) })}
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
