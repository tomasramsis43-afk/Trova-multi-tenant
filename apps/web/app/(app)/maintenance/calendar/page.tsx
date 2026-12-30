'use client';

import { useState } from 'react';
import {
  MNT,
  useMntAccess,
  type Calendar,
  type VisitCard,
} from '../../../../components/maintenance/data';
import { VisitRow } from '../../../../components/maintenance/visit-card';
import { VisitDialog } from '../../../../components/maintenance/visit-dialog';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../../../lib/messages/maintenance';
import { loginLabel } from '../../../../components/maintenance/format';

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export default function MaintenanceCalendarPage() {
  const { may, access } = useMntAccess();
  const manage = may('orders.manage') && access.subscription.writable;
  const [date, setDate] = useState(today());
  const [booking, setBooking] = useState<VisitCard | null>(null);
  const data = useLoad(
    () => api<Calendar>(`${MNT}/calendar?date=${date}`),
    date,
    MAINTENANCE_ERRORS,
  );
  const day = data.data?.date === date ? data.data : null;

  const book = (v: VisitCard) =>
    manage && v.status !== 'done' ? (
      <button
        type="button"
        className="t-btn t-btn-secondary t-btn-sm"
        onClick={() => setBooking(v)}
      >
        {v.visitAt ? tr('تعديل الموعد') : tr('جدولة')}
      </button>
    ) : null;

  // Each technician's day in turn, and last the visits nobody has been given.
  const groups = new Map<string, VisitCard[]>();
  for (const t of day?.technicians ?? []) groups.set(t.userId, []);
  for (const v of day?.visits ?? []) {
    const key = v.assigneeId ?? '';
    groups.set(key, [...(groups.get(key) ?? []), v]);
  }
  const nameOf = (id: string) =>
    loginLabel(day?.technicians.find((t) => t.userId === id)?.email) ?? tr('بدون فني');
  const busy = [...groups].filter(([, visits]) => visits.length);
  const free = (day?.technicians ?? []).filter((t) => !groups.get(t.userId)?.length);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('تقويم الفنيين')}</h1>
          <p className="t-muted">{formatDate(date)}</p>
        </div>
        <div className="t-row t-push mnt-side">
          <button
            type="button"
            className="t-btn t-btn-ghost"
            onClick={() => setDate(shift(date, -1))}
          >
            {tr('اليوم السابق')}
          </button>
          <Field
            label={tr('التاريخ')}
            type="date"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
          <button
            type="button"
            className="t-btn t-btn-ghost"
            onClick={() => setDate(shift(date, 1))}
          >
            {tr('اليوم التالي')}
          </button>
        </div>
      </div>
      {data.error && day ? <Alert tone="bad" title={data.error} /> : null}
      {!day ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {busy.length ? (
            busy.map(([id, visits]) => (
              <section key={id} className="t-panel" aria-label={nameOf(id)}>
                <div className="t-panel-h">
                  <h2>{nameOf(id)}</h2>
                </div>
                <ul className="t-list">
                  {visits.map((v) => (
                    <VisitRow key={v.id} visit={v}>
                      {book(v)}
                    </VisitRow>
                  ))}
                </ul>
              </section>
            ))
          ) : (
            <Empty title={tr('لا توجد زيارات مجدولة في هذا اليوم')} icon="info" />
          )}
          {free.length ? (
            <p className="t-muted">
              {tr('فنيون بلا زيارات: {names}', {
                names: free.map((t) => loginLabel(t.email)).join('، '),
              })}
            </p>
          ) : null}
          <section className="t-panel" aria-label={tr('تنتظر موعدًا')}>
            <div className="t-panel-h">
              <h2>{tr('تنتظر موعدًا')}</h2>
            </div>
            {day.unscheduled.length ? (
              <ul className="t-list">
                {day.unscheduled.map((v) => (
                  <VisitRow key={v.id} visit={v} missed>
                    {book(v)}
                  </VisitRow>
                ))}
              </ul>
            ) : (
              <p className="t-muted t-panel-b">{tr('كل الأوامر المفتوحة القريبة لها مواعيد.')}</p>
            )}
          </section>
        </>
      )}
      {booking && day ? (
        <VisitDialog
          order={booking}
          people={day.technicians}
          date={date}
          onClose={() => setBooking(null)}
          onDone={() => {
            setBooking(null);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
