'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import {
  CLN,
  clock,
  STATUS,
  useClinicAccess,
  useDoctors,
  type Appointment,
  type AppointmentStatus,
} from '../../../components/clinic/data';
import { unless404 } from '../../../components/clinic/front-data';
import { ReferralsInbox } from '../../../components/clinic/referrals';
import { errorText, Pending, StatusBadge, useLoad } from '../../../components/purchases/common';
import { Alert, Empty, Field, SelectField } from '../../../components/ui';
import { api } from '../../../lib/api';
import { today } from '../../../lib/ledger';
import { CLINIC_ERRORS } from '../../../lib/messages/clinic';
import { tr } from '../../../lib/i18n';

const CollectDialog = dynamic(
  () => import('../../../components/clinic/collect-dialog').then((m) => m.CollectDialog),
  { ssr: false },
);
const TestsFeeDialog = dynamic(
  () => import('../../../components/clinic/tests-fee-dialog').then((m) => m.TestsFeeDialog),
  { ssr: false },
);
const BookDialog = dynamic(
  () => import('../../../components/clinic/book-dialog').then((m) => m.BookDialog),
  { ssr: false },
);

const RescheduleDialog = dynamic(
  () => import('../../../components/clinic/reschedule-dialog').then((m) => m.RescheduleDialog),
  { ssr: false },
);

/** The next step of each status, and what the button says. */
const NEXT: Partial<Record<AppointmentStatus, [AppointmentStatus, string][]>> = {
  booked: [
    ['arrived', 'حضر'],
    ['no_show', 'لم يحضر'],
    ['cancelled', 'إلغاء الحجز'],
  ],
  arrived: [
    ['in_room', 'دخل للطبيب'],
    ['booked', 'تراجع'],
  ],
  in_room: [['done', 'انتهى الكشف']],
  no_show: [['arrived', 'حضر متأخرًا']],
};

/** The patient has been here: there is a visit to write. */
const SEEN: AppointmentStatus[] = ['arrived', 'in_room', 'done'];

export default function ClinicDayPage() {
  const { access, may, writable } = useClinicAccess();
  const manage = may('appointments.manage') && writable;
  const [date, setDate] = useState(today());
  const [doctorId, setDoctorId] = useState('');
  const [mine, setMine] = useState(false);
  const doctors = useDoctors();
  const params = new URLSearchParams({ date });
  if (doctorId) params.set('doctorId', doctorId);
  if (mine) params.set('mine', 'true');
  const query = params.toString();
  const day = useLoad(
    async () => ({ query, rows: await api<Appointment[]>(`${CLN}/appointments?${query}`) }),
    query,
    CLINIC_ERRORS,
  );
  const [booking, setBooking] = useState(false);
  const [collecting, setCollecting] = useState<string | null>(null);
  const [billingTests, setBillingTests] = useState<string | null>(null);
  const [moving, setMoving] = useState<Appointment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const rows = day.data?.query === query ? day.data.rows : null;
  const linked = Boolean(doctors.data?.some((d) => d.userId));
  const waiting = rows?.filter((r) => r.status === 'arrived').length ?? 0;

  // Null without the right, or on a server without requests: then nothing is shown.
  const requests = useLoad(
    async () =>
      may('appointments.manage')
        ? unless404(api<{ pending: number }>(`${CLN}/appointment-requests/count`))
        : null,
    query,
    CLINIC_ERRORS,
  );

  const move = (id: string, status: AppointmentStatus) =>
    act(id, `${CLN}/appointments/${id}/status`, { status });
  const call = (id: string) => act(id, `${CLN}/appointments/${id}/call`);

  async function act(id: string, path: string, body?: object) {
    setBusy(id);
    setError(null);
    try {
      await api(path, { method: 'POST', body });
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    day.reload();
    setBusy(null);
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('المواعيد')}</h1>
          {rows ? <p className="t-muted">{tr('المنتظرون الآن: {n}', { n: waiting })}</p> : null}
        </div>
        <div className="t-row t-push">
          {requests.data && (access.modules.includes('website') || requests.data.pending > 0) ? (
            <Link className="t-btn t-btn-secondary" href="/clinic/requests">
              {tr('طلبات المواعيد')}
              {requests.data.pending ? (
                <span className="t-badge is-warn">{requests.data.pending}</span>
              ) : null}
            </Link>
          ) : null}
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setBooking(true)}>
              {tr('حجز موعد')}
            </button>
          ) : null}
        </div>
      </div>
      {may('records.view') ? <ReferralsInbox /> : null}
      <div className="t-row" style={{ flexWrap: 'wrap', alignItems: 'end' }}>
        <Field
          label={tr('اليوم')}
          type="date"
          value={date}
          onChange={(e) => e.target.value && setDate(e.target.value)}
        />
        {(doctors.data?.length ?? 0) > 1 ? (
          <SelectField
            label={tr('الطبيب')}
            value={doctorId}
            onChange={(e) => setDoctorId(e.target.value)}
          >
            <option value="">{tr('كل الأطباء')}</option>
            {doctors.data!.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </SelectField>
        ) : null}
        {linked ? (
          <label className="t-check">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
            {tr('مرضاي فقط')}
          </label>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {day.error && rows ? <Alert tone="bad" title={day.error} /> : null}
      {!rows ? (
        <Pending error={day.error} retry={day.reload} />
      ) : (
        <section className="t-panel">
          {rows.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الدور')}</th>
                    <th>{tr('الساعة')}</th>
                    <th>{tr('المريض')}</th>
                    <th>{tr('الطبيب')}</th>
                    <th>{tr('الحالة')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td data-label={tr('الدور')}>{r.queueNo}</td>
                      <td data-label={tr('الساعة')}>
                        {r.startMinute === null ? tr('بدون موعد') : clock(r.startMinute)}
                      </td>
                      <td data-label={tr('المريض')} className="c-title">
                        <Link href={`/clinic/patients/${r.patient.id}`}>{r.patient.name}</Link>
                        <span className="t-muted">
                          {' '}
                          {r.patient.fileNo}
                          {r.followUp ? ` · ${tr('متابعة')}` : ''}
                          {r.reason ? ` · ${r.reason}` : ''}
                        </span>
                        {r.patient.hasAllergy ? (
                          <span className="t-badge is-bad">{tr('لديه حساسية')}</span>
                        ) : null}
                      </td>
                      <td data-label={tr('الطبيب')}>{r.doctor.name}</td>
                      <td data-label={tr('الحالة')}>
                        <StatusBadge status={r.status} of={STATUS} />
                        {r.paid ? <span className="t-badge is-ok">{tr('مدفوع')}</span> : null}
                      </td>
                      <td>
                        {manage &&
                        r.status === 'arrived' &&
                        r.calledAt !== undefined &&
                        date === today() ? (
                          <button
                            type="button"
                            className="t-btn t-btn-primary"
                            disabled={busy === r.id}
                            onClick={() => void call(r.id)}
                          >
                            {r.calledAt ? tr('إعادة النداء') : tr('نداء')}
                          </button>
                        ) : null}
                        {manage
                          ? (NEXT[r.status] ?? []).map(([to, text], i) => (
                              <button
                                key={to}
                                type="button"
                                className={`t-btn ${i ? 't-btn-ghost' : 't-btn-secondary'}`}
                                disabled={busy === r.id}
                                onClick={() => void move(r.id, to)}
                              >
                                {tr(text)}
                              </button>
                            ))
                          : null}
                        {manage && r.status === 'booked' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setMoving(r)}
                          >
                            {tr('تغيير الموعد')}
                          </button>
                        ) : null}
                        {may('records.view') && SEEN.includes(r.status) ? (
                          <Link className="t-btn t-btn-ghost" href={`/clinic/visits/${r.id}`}>
                            {tr('الكشف')}
                          </Link>
                        ) : null}
                        {may('billing.collect') &&
                        writable &&
                        !r.paid &&
                        r.status !== 'cancelled' &&
                        r.status !== 'no_show' ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setCollecting(r.id)}
                          >
                            {tr('تحصيل')}
                          </button>
                        ) : null}
                        {may('billing.collect') && writable && r.testsDue ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setBillingTests(r.id)}
                          >
                            {tr('تحصيل الفحوص والخدمات')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد مواعيد في هذا اليوم')} icon="info">
              {doctors.data && !doctors.data.length && may('setup.manage') ? (
                <Link href="/clinic/doctors">{tr('أضف أول طبيب')}</Link>
              ) : null}
            </Empty>
          )}
        </section>
      )}
      {collecting ? (
        <CollectDialog
          appointmentId={collecting}
          onClose={() => setCollecting(null)}
          onSaved={() => {
            setCollecting(null);
            day.reload();
          }}
        />
      ) : null}
      {billingTests ? (
        <TestsFeeDialog
          appointmentId={billingTests}
          onClose={() => setBillingTests(null)}
          onSaved={() => {
            setBillingTests(null);
            day.reload();
          }}
        />
      ) : null}
      {moving ? (
        <RescheduleDialog
          appointment={moving}
          date={date}
          onClose={() => setMoving(null)}
          onSaved={() => {
            setMoving(null);
            day.reload();
          }}
        />
      ) : null}
      {booking ? (
        <BookDialog
          date={date}
          doctorId={doctorId || undefined}
          onClose={() => setBooking(false)}
          onSaved={() => {
            setBooking(false);
            day.reload();
          }}
        />
      ) : null}
    </>
  );
}
