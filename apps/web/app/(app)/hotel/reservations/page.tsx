'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BookDialog } from '../../../../components/hotel/book-dialog';
import {
  HOTEL,
  STATUS_TEXT,
  type Board,
  type Options,
  type ReservationRow,
  type Status,
} from '../../../../components/hotel/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { CUSTOMERS, type Customer } from '../../../../components/sales/data';
import { Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../../lib/messages/hotel';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function ReservationsPage() {
  const { access } = useSession();
  const book = access.subscription.writable && can(access, 'hotel.reservations.manage');
  const [status, setStatus] = useState<Status | ''>('booked');
  const [booking, setBooking] = useState(false);
  const data = useLoad(
    async () => {
      const [rows, options, board, customers] = await Promise.all([
        api<ReservationRow[]>(`${HOTEL}/reservations${status ? `?status=${status}` : ''}`),
        api<Options>(`${HOTEL}/options`),
        can(access, 'hotel.rooms.view') ? api<Board>(`${HOTEL}/board`) : Promise.resolve(null),
        book && can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([] as Customer[]),
      ]);
      return { rows, options, board, customers };
    },
    status,
    HOTEL_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الحجوزات')}</h1>
        <div className="t-row t-push">
          <Link href="/hotel" className="t-btn t-btn-ghost">
            {tr('الغرف اليوم')}
          </Link>
          {book ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setBooking(true)}>
              {tr('حجز جديد')}
            </button>
          ) : null}
        </div>
      </div>
      <SelectField
        label={tr('الحالة')}
        value={status}
        onChange={(e) => setStatus(e.target.value as Status | '')}
      >
        <option value="">{tr('الكل')}</option>
        {Object.entries(STATUS_TEXT).map(([key, s]) => (
          <option key={key} value={key}>
            {tr(s.text)}
          </option>
        ))}
      </SelectField>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.rows.length === 0 ? (
        <Empty title={tr('لا توجد حجوزات')} />
      ) : (
        <div className="t-tablewrap">
          <table className="t-table t-cardlist">
            <thead>
              <tr>
                <th>{tr('الحجز')}</th>
                <th>{tr('النزيل')}</th>
                <th>{tr('الغرفة')}</th>
                <th>{tr('الوصول')}</th>
                <th>{tr('المغادرة')}</th>
                <th>{tr('الحالة')}</th>
              </tr>
            </thead>
            <tbody>
              {data.data.rows.map((r) => (
                <tr key={r.id}>
                  <td data-label={tr('الحجز')}>
                    <Link href={`/hotel/reservations/${r.id}`}>{r.number}</Link>
                  </td>
                  <td data-label={tr('النزيل')} className="c-title">
                    {r.guest}
                  </td>
                  <td data-label={tr('الغرفة')}>{r.room}</td>
                  <td data-label={tr('الوصول')}>{formatDate(r.arrival)}</td>
                  <td data-label={tr('المغادرة')}>{formatDate(r.departure)}</td>
                  <td data-label={tr('الحالة')}>
                    <span className={`t-badge ${STATUS_TEXT[r.status].tone}`}>
                      {tr(STATUS_TEXT[r.status].text)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {booking && data.data ? (
        <BookDialog
          today={data.data.board?.today ?? new Date().toISOString().slice(0, 10)}
          options={data.data.options}
          customers={data.data.customers}
          onClose={() => setBooking(false)}
          onSaved={() => {
            setBooking(false);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
