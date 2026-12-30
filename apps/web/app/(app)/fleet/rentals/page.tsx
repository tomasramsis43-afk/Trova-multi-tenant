'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  FLEET,
  RENTAL_STATUS,
  type Options,
  type RentalRow,
} from '../../../../components/fleet/data';
import { BookDialog, RentalTermsDialog } from '../../../../components/fleet/rental-dialogs';
import { money, Pending, useLoad } from '../../../../components/purchases/common';
import { CUSTOMERS, type Customer } from '../../../../components/sales/data';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { FLEET_ERRORS } from '../../../../lib/messages/fleet';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function RentalsPage() {
  const { access } = useSession();
  const book = access.subscription.writable && can(access, 'fleet.rentals.manage');
  const [view, setView] = useState<'open' | 'all'>('open');
  const [open, setOpen] = useState(false);
  const [terms, setTerms] = useState<{ rentalTerms: string | null } | null>(null);
  const [termsError, setTermsError] = useState(false);
  const data = useLoad(
    async () => {
      const [rentals, options, customers] = await Promise.all([
        api<RentalRow[]>(`${FLEET}/rentals${view === 'open' ? '?open=true' : ''}`),
        api<Options>(`${FLEET}/options`),
        book && can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([] as Customer[]),
      ]);
      return { rentals, options, customers };
    },
    view,
    FLEET_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('التأجير')}</h1>
        <div className="t-row t-push">
          <Link href="/fleet/vehicles" className="t-btn t-btn-ghost">
            {tr('السيارات')}
          </Link>
          {book ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() =>
                void api<{ rentalTerms: string | null }>(`${FLEET}/rental-terms`)
                  .then(setTerms)
                  .catch(() => setTermsError(true))
              }
            >
              {tr('شروط العقد')}
            </button>
          ) : null}
          {book ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen(true)}>
              {tr('حجز جديد')}
            </button>
          ) : null}
        </div>
      </div>
      {termsError ? <Alert tone="bad" title={tr('تعذّر فتح شروط العقد. أعد المحاولة.')} /> : null}
      <SelectField
        label={tr('اعرض')}
        value={view}
        onChange={(e) => setView(e.target.value as 'open' | 'all')}
      >
        <option value="open">{tr('المحجوزة والمؤجرة حاليًا')}</option>
        <option value="all">{tr('الأحدث')}</option>
      </SelectField>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.rentals.length === 0 ? (
        <Empty title={tr('لا توجد حجوزات هنا')} icon="info" />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('العميل')}</th>
                <th>{tr('السيارة')}</th>
                <th>{tr('المدة')}</th>
                <th>{tr('الحالة')}</th>
                <th>{tr('سعر اليوم')}</th>
              </tr>
            </thead>
            <tbody>
              {data.data.rentals.map((r) => (
                <tr key={r.id}>
                  <td data-label={tr('العميل')} className="c-title">
                    <Link href={`/fleet/rentals/${r.id}`}>{r.customer}</Link>
                    <div className="t-muted">{r.number}</div>
                  </td>
                  <td data-label={tr('السيارة')}>{r.plate}</td>
                  <td data-label={tr('المدة')}>
                    {formatDate(r.startDate)} ← {formatDate(r.endDate)}
                  </td>
                  <td data-label={tr('الحالة')}>
                    <span className={`t-badge ${RENTAL_STATUS[r.status].tone}`}>
                      {tr(RENTAL_STATUS[r.status].text)}
                    </span>{' '}
                    {r.status === 'active' && r.endDate < today() ? (
                      <span className="t-badge is-bad">{tr('متأخرة')}</span>
                    ) : null}
                  </td>
                  <td data-label={tr('سعر اليوم')}>
                    {money(r.dailyRate, data.data!.options.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {terms ? (
        <RentalTermsDialog
          terms={terms.rentalTerms}
          onClose={() => setTerms(null)}
          onSaved={() => setTerms(null)}
        />
      ) : null}
      {open && data.data ? (
        <BookDialog
          options={data.data.options}
          customers={data.data.customers}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
