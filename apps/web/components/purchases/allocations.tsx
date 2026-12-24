'use client';

import { add, compare, sub } from '@trova/money';
import { formatDate } from '../../lib/format';
import { exact, money, positive } from './common';
import type { OpenInvoice } from './types';
import { tr } from '../../lib/i18n';

export type Picks = Record<string, string>;

export function picked(picks: Picks) {
  return Object.entries(picks)
    .map(([invoiceId, amount]) => ({ invoiceId, amount: amount.trim() }))
    .filter((a) => a.amount);
}

/** Total set against invoices, and whether every amount is within what is open and available. */
export function checkPicks(picks: Picks, open: OpenInvoice[], available: string, currency: string) {
  const rows = picked(picks);
  const each = rows.every((a) => {
    const inv = open.find((i) => i.id === a.invoiceId);
    return (
      !!inv && positive(a.amount) && exact(a.amount, currency) && compare(a.amount, inv.open) <= 0
    );
  });
  const total = add('0', ...rows.map((a) => (positive(a.amount) ? a.amount : '0')));
  return { rows, total, ok: each && compare(total, available) <= 0 };
}

/** Oldest due first, until the money runs out. */
export function spread(amount: string, open: OpenInvoice[]): Picks {
  const out: Picks = {};
  let left = amount;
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
  picks,
  currency,
  onChange,
}: {
  open: OpenInvoice[];
  picks: Picks;
  currency: string;
  onChange: (p: Picks) => void;
}) {
  if (open.length === 0)
    return <p className="t-muted">{tr('لا توجد فواتير مفتوحة لهذا المورد.')}</p>;
  return (
    <div className="t-tablewrap">
      <table className="t-table t-cardlist">
        <thead>
          <tr>
            <th>{tr('الفاتورة')}</th>
            <th>{tr('الاستحقاق')}</th>
            <th className="n">{tr('المتبقي')}</th>
            <th style={{ minWidth: 110 }}>{tr('المبلغ المسدد')}</th>
          </tr>
        </thead>
        <tbody>
          {open.map((i) => (
            <tr key={i.id}>
              <td className="t-num c-wide">{i.number}</td>
              <td className="t-num" data-label={tr('الاستحقاق')}>
                {formatDate(i.dueDate)}
              </td>
              <td className="n t-num" data-label={tr('المتبقي')}>
                {money(i.open, currency)}
              </td>
              <td className="c-wide" data-label={tr('المبلغ المسدد')}>
                <input
                  className="t-input t-num"
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={tr('المبلغ المسدد للفاتورة {number}', { number: i.number })}
                  value={picks[i.id] ?? ''}
                  onChange={(e) => onChange({ ...picks, [i.id]: e.target.value })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
