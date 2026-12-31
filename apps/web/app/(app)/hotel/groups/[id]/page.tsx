'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { HOTEL, STATUS_TEXT, type Group, type Options } from '../../../../../components/hotel/data';
import { MoneyDialog } from '../../../../../components/hotel/dialogs';
import { GroupCheckoutDialog } from '../../../../../components/hotel/group-checkout';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../../../lib/messages/hotel';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

export default function GroupPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const collect = access.subscription.writable && can(access, 'hotel.collect');
  const [open, setOpen] = useState<'pay' | 'checkout' | null>(null);
  const data = useLoad(
    async () => {
      const [group, options] = await Promise.all([
        api<Group>(`${HOTEL}/groups/${id}`),
        api<Options>(`${HOTEL}/options`),
      ]);
      return { group, options };
    },
    id,
    HOTEL_ERRORS,
  );
  const saved = () => {
    setOpen(null);
    data.reload();
  };
  const g = data.data?.group;
  // A deposit of the group is held on its first open room; all of them count at check-out.
  const payable = g?.rooms.find((r) => r.status === 'booked' || r.status === 'checked_in');
  if (!g || !data.data) return <Pending error={data.error} retry={data.reload} />;

  return (
    <>
      <div className="t-ph">
        <h1>
          {g.name} · {g.customer}
        </h1>
        <div className="t-row t-push">
          <Link href="/hotel/reservations" className="t-btn t-btn-ghost">
            {tr('الحجوزات')}
          </Link>
          {collect && payable ? (
            <button type="button" className="t-btn t-btn-secondary" onClick={() => setOpen('pay')}>
              {tr('دفعة مقدمة')}
            </button>
          ) : null}
          {collect && g.inside > 0 && !g.waiting ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setOpen('checkout')}
            >
              {tr('مغادرة المجموعة بفاتورة واحدة')}
            </button>
          ) : null}
        </div>
      </div>
      <section className="t-panel t-panel-b">
        <p>
          {g.phone ? `${g.phone} · ` : ''}
          {tr('مدفوع مقدمًا {amount}', { amount: formatAmount(g.deposits) })}
          {g.invoiceId ? (
            <>
              {' · '}
              <Link href={`/sales/invoices/${g.invoiceId}`}>{tr('فاتورة المجموعة')}</Link>
            </>
          ) : (
            ` · ${tr('الإجمالي')} ${formatAmount(g.total)}`
          )}
        </p>
        {g.waiting && g.inside > 0 ? (
          <p className="t-muted">
            {tr('سجّل وصول الغرف الباقية أو ألغِها أو افصلها قبل مغادرة المجموعة.')}
          </p>
        ) : null}
      </section>
      <div className="t-tablewrap">
        <table className="t-table t-cardlist">
          <thead>
            <tr>
              <th>{tr('الحجز')}</th>
              <th>{tr('الغرفة')}</th>
              <th>{tr('الوصول')}</th>
              <th>{tr('المغادرة')}</th>
              <th>{tr('الحالة')}</th>
              <th>{tr('الإجمالي')}</th>
            </tr>
          </thead>
          <tbody>
            {g.rooms.map((r) => (
              <tr key={r.id}>
                <td data-label={tr('الحجز')}>
                  <Link href={`/hotel/reservations/${r.id}`}>{r.number}</Link>
                </td>
                <td data-label={tr('الغرفة')} className="c-title">
                  {r.room}
                </td>
                <td data-label={tr('الوصول')}>{formatDate(r.arrival)}</td>
                <td data-label={tr('المغادرة')}>{formatDate(r.departure)}</td>
                <td data-label={tr('الحالة')}>
                  <span className={`t-badge ${STATUS_TEXT[r.status].tone}`}>
                    {tr(STATUS_TEXT[r.status].text)}
                  </span>
                </td>
                <td data-label={tr('الإجمالي')}>{r.total ? formatAmount(r.total) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open === 'pay' && payable ? (
        <MoneyDialog
          title={tr('دفعة مقدمة')}
          branchId={g.branchId}
          options={data.data.options}
          initial=""
          path={`reservations/${payable.id}/payments`}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {open === 'checkout' ? (
        <GroupCheckoutDialog
          group={g}
          options={data.data.options}
          onClose={() => setOpen(null)}
          onSaved={saved}
          onStale={data.reload}
        />
      ) : null}
    </>
  );
}
