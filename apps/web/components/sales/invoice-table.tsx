'use client';

import { isZero } from '@trova/money';
import Link from 'next/link';
import { daysLate, dueWords, shortDate } from '../../lib/invoices';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { money as foreignMoney } from '../purchases/common';
import { StatusBadge, useMoney } from './common';
import type { ListRow } from './data';
import { DueRail } from './due-rail';
import type { Reminder } from './reminder-dialog';
import { tr } from '../../lib/i18n';

export interface InvoiceRow extends ListRow {
  customerName: string;
  /** Null unless posted. */
  open: string | null;
  /** Set on a posted foreign invoice: what is owed in its currency. */
  fxOpen?: string | null;
}

export type View =
  'unpaid' | 'overdue' | 'paid' | 'draft' | 'pending_approval' | 'rejected' | 'all';

export function InvoiceTable({
  rows,
  view,
  today,
  onRemind,
}: {
  rows: InvoiceRow[];
  view: View;
  today: string;
  onRemind: (r: Reminder) => void;
}) {
  const { access } = useSession();
  const { money } = useMoney();
  const owing = view === 'unpaid' || view === 'overdue';
  const all = view === 'all';
  const dueDateColumn = view === 'draft' || view === 'pending_approval' || view === 'rejected';
  // The dialog asks for the phone itself; it is given to those who may see customers.
  const mayRemind = can(access, 'sales.customers.view');
  const mayReceive = can(access, 'sales.receipts.create');

  return (
    <div className="t-tablewrap">
      <table className={`t-table t-invlist${owing ? ' is-owing' : ''}`}>
        <thead>
          <tr>
            <th>{tr('العميل')}</th>
            <th className="c-number">{tr('الرقم')}</th>
            <th className="c-date">{tr('التاريخ')}</th>
            {dueDateColumn ? <th>{tr('الاستحقاق')}</th> : null}
            <th className="n">{tr('الإجمالي')}</th>
            {owing || all ? <th className="n">{tr('المتبقي')}</th> : null}
            {owing ? <th className="c-rail">{tr('حول موعد السداد')}</th> : null}
            {owing || all ? <th>{tr('الاستحقاق')}</th> : null}
            {owing ? <th className="n">{tr('إجراء')}</th> : <th>{tr('الحالة')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const fxOpen = r.currency ? (r.fxOpen ?? null) : null;
            const left = fxOpen ?? r.open;
            const open = r.status === 'posted' && left !== null && !isZero(left);
            const due = r.dueDate ?? r.date;
            const late = open && daysLate(due, today) > 0;
            return (
              <tr key={r.id}>
                <td className="c-name">
                  <Link href={`/sales/invoices/${r.id}`}>{r.customerName}</Link>
                </td>
                <td className="c-number">
                  <bdi dir="ltr">{r.number ?? tr('مسودة')}</bdi>
                </td>
                <td className="c-date">{shortDate(r.date, today)}</td>
                {dueDateColumn ? <td className="c-duedate">{shortDate(due, today)}</td> : null}
                <td className="c-total n t-num">
                  {money(r.total)}
                  {r.currency ? (
                    <small className="t-muted">
                      {' '}
                      {foreignMoney(r.fxTotal!, r.currency)} {r.currency}
                    </small>
                  ) : null}
                </td>
                {owing || all ? (
                  <td className="c-open n t-num">
                    {r.open === null ? '' : money(r.open)}
                    {fxOpen !== null ? (
                      <small className="t-muted">
                        {' '}
                        {foreignMoney(fxOpen, r.currency!)} {r.currency}
                      </small>
                    ) : null}
                  </td>
                ) : null}
                {owing ? (
                  <td className="c-rail">
                    <DueRail dueDate={due} today={today} />
                  </td>
                ) : null}
                {owing || all ? (
                  <td className={`c-due${late ? ' is-late' : ''}`}>
                    {open ? dueWords(due, today) : ''}
                  </td>
                ) : null}
                {owing ? (
                  <td className="c-action n">
                    {late && mayRemind && left !== null ? (
                      <button
                        type="button"
                        className="t-btn t-btn-primary t-btn-sm"
                        aria-label={tr('ذكّرهم: {customerName} {number}', {
                          customerName: r.customerName,
                          number: r.number ?? '',
                        })}
                        onClick={() =>
                          onRemind({
                            invoiceId: r.id,
                            customer: r.customerName,
                            number: r.number ?? '',
                            open: left,
                            currency: fxOpen !== null ? r.currency! : undefined,
                            dueDate: due,
                          })
                        }
                      >
                        {tr('ذكّرهم')}
                      </button>
                    ) : open && mayReceive ? (
                      <Link
                        className="t-btn t-btn-secondary t-btn-sm"
                        aria-label={tr('سجّل قبضًا: {customerName} {number}', {
                          customerName: r.customerName,
                          number: r.number ?? '',
                        })}
                        href={`/sales/receipts/new?customer=${r.customerId}&invoice=${r.id}`}
                      >
                        {tr('سجّل قبضًا')}
                      </Link>
                    ) : null}
                  </td>
                ) : (
                  <td className="c-status">
                    {view === 'paid' || (all && left !== null && isZero(left)) ? (
                      <span className="t-badge is-ok">{tr('مسددة')}</span>
                    ) : (
                      <StatusBadge status={r.status} />
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
