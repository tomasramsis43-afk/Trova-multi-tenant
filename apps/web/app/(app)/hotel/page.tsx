'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BookDialog } from '../../../components/hotel/book-dialog';
import {
  HOTEL,
  ROOM_STATE,
  type Board,
  type BoardRoom,
  type Options,
} from '../../../components/hotel/data';
import { CleaningDialog } from '../../../components/hotel/cleaning-dialog';
import { useSave } from '../../../components/hotel/dialogs';
import { Pending, useLoad } from '../../../components/purchases/common';
import { CUSTOMERS, type Customer } from '../../../components/sales/data';
import { Alert, Empty } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { tr } from '../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../lib/messages/hotel';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

export default function HotelBoardPage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const book = writable && can(access, 'hotel.reservations.manage');
  const clean = writable && can(access, 'hotel.housekeeping');
  const sees = can(access, 'hotel.reservations.view');
  const [booking, setBooking] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [mine, setMine] = useState(false);
  const data = useLoad(
    async () => {
      const [board, options, customers] = await Promise.all([
        api<Board>(`${HOTEL}/board`),
        sees ? api<Options>(`${HOTEL}/options`) : Promise.resolve(null),
        book && can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([] as Customer[]),
      ]);
      return { board, options, customers };
    },
    '',
    HOTEL_ERRORS,
  );
  const state = useSave(() => data.reload());
  const setState = (r: BoardRoom, to: BoardRoom['state']) =>
    void state.save(() =>
      api(`${HOTEL}/rooms/${r.id}/state`, { method: 'POST', body: { state: to } }),
    );
  const rooms = data.data?.board.rooms ?? [];
  const occupied = rooms.filter((r) => r.occupied).length;
  const shown = mine ? rooms.filter((r) => r.mine) : rooms;
  const dirty = rooms.filter((r) => r.state === 'dirty');

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الغرف اليوم')}</h1>
        <div className="t-row t-push">
          {sees ? (
            <Link href="/hotel/reservations" className="t-btn t-btn-ghost">
              {tr('الحجوزات')}
            </Link>
          ) : null}
          {can(access, 'hotel.rooms.manage') ? (
            <Link href="/hotel/rooms" className="t-btn t-btn-ghost">
              {tr('الغرف والأسعار')}
            </Link>
          ) : null}
          {clean && dirty.length ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => setAssigning(true)}
            >
              {tr('توزيع التنظيف')}
            </button>
          ) : null}
          {book ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setBooking('')}>
              {tr('حجز جديد')}
            </button>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {state.error ? <Alert tone="bad" title={state.error} /> : null}
          {rooms.length ? (
            <p>{tr('{occupied} مشغولة من {all} غرفة', { occupied, all: rooms.length })}</p>
          ) : (
            <Empty title={tr('ابدأ بإضافة أنواع الغرف ثم الغرف')} />
          )}
          {rooms.some((r) => r.mine) ? (
            <label className="t-row">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
              {tr('غرفي المطلوب تنظيفها فقط')}
            </label>
          ) : null}
          <div className="t-tablewrap">
            <table className="t-table t-cardlist">
              <thead>
                <tr>
                  <th>{tr('الغرفة')}</th>
                  <th>{tr('النوع')}</th>
                  <th>{tr('الحالة')}</th>
                  <th>{tr('النزيل')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id}>
                    <td data-label={tr('الغرفة')} className="c-title">
                      {r.number}
                    </td>
                    <td data-label={tr('النوع')}>{r.type}</td>
                    <td data-label={tr('الحالة')}>
                      <span
                        className={`t-badge ${r.occupied ? 'is-info' : ROOM_STATE[r.state].tone}`}
                      >
                        {r.occupied ? tr('مشغولة') : tr(ROOM_STATE[r.state].text)}
                      </span>{' '}
                      {r.cleaner && r.state === 'dirty' ? (
                        <span className="t-muted">
                          {tr('للتنظيف: {name}', { name: r.cleaner })}{' '}
                        </span>
                      ) : null}
                      {r.departing ? (
                        <span className="t-badge is-warn">{tr('مغادر اليوم')}</span>
                      ) : null}
                    </td>
                    <td data-label={tr('النزيل')} className="c-wide">
                      {[r.stay, r.arriving].map((s, i) =>
                        s ? (
                          <div key={i}>
                            {s.id ? (
                              <Link href={`/hotel/reservations/${s.id}`}>{s.guest}</Link>
                            ) : null}{' '}
                            <span className="t-muted">
                              {i === 1 ? tr('وصول') : tr('حتى')}{' '}
                              {formatDate(i === 1 ? s.arrival : s.departure)}
                            </span>
                          </div>
                        ) : null,
                      )}
                    </td>
                    <td className="c-wide">
                      <span className="t-row">
                        {clean && !r.occupied && r.state !== 'clean' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-secondary t-btn-sm"
                            disabled={state.busy}
                            onClick={() => setState(r, 'clean')}
                          >
                            {tr('تم التنظيف')}
                          </button>
                        ) : null}
                        {clean && !r.occupied && r.state !== 'out_of_order' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            disabled={state.busy}
                            onClick={() => setState(r, 'out_of_order')}
                          >
                            {tr('خارج الخدمة')}
                          </button>
                        ) : null}
                        {book && !r.occupied && !r.arriving && r.state !== 'out_of_order' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            onClick={() => setBooking(r.id)}
                          >
                            {tr('احجز')}
                          </button>
                        ) : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {assigning ? (
        <CleaningDialog
          rooms={dirty}
          onClose={() => setAssigning(false)}
          onSaved={() => {
            setAssigning(false);
            data.reload();
          }}
        />
      ) : null}
      {booking !== null && data.data?.options ? (
        <BookDialog
          today={data.data.board.today}
          options={data.data.options}
          customers={data.data.customers}
          roomId={booking || undefined}
          onClose={() => setBooking(null)}
          onSaved={() => {
            setBooking(null);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
