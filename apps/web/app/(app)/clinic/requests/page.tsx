'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import { clock, CLN, useClinicAccess } from '../../../../components/clinic/data';
import {
  DAY_PART,
  unless404,
  type AppointmentRequest,
} from '../../../../components/clinic/front-data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { telLink, waLink } from '../../../../components/site-admin/data';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { CLINIC_ERRORS } from '../../../../lib/messages/clinic';

const ConfirmRequestDialog = dynamic(
  () => import('../../../../components/clinic/request-dialogs').then((m) => m.ConfirmRequestDialog),
  { ssr: false },
);
const DeclineRequestDialog = dynamic(
  () => import('../../../../components/clinic/request-dialogs').then((m) => m.DeclineRequestDialog),
  { ssr: false },
);

const STATUS = {
  pending: { text: 'ينتظر', tone: 'is-warn' },
  confirmed: { text: 'حُجز الموعد', tone: 'is-ok' },
  declined: { text: 'مرفوض', tone: 'is-bad' },
} as const;

/** How long the request has been waiting, in the unit that reads best. */
function waiting(since: string): string {
  const n = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 60_000));
  if (n < 60) return tr('مدة الانتظار بالدقائق: {n}', { n });
  if (n < 48 * 60) return tr('مدة الانتظار بالساعات: {n}', { n: Math.floor(n / 60) });
  return tr('مدة الانتظار بالأيام: {n}', { n: Math.floor(n / 1440) });
}

/** Booked, then cancelled or missed. */
const dropped = (r: AppointmentRequest) =>
  r.booking?.status === 'cancelled' || r.booking?.status === 'no_show';

/** The words the desk sends from its own phone: always Arabic, as the visitor wrote. */
function message(r: AppointmentRequest, company: string): string {
  const hello = `مرحبًا ${r.name}، معك ${company}.`; // i18n-ignore: sent to the patient
  if (r.booking && !dropped(r)) {
    const at = r.booking.startMinute === null ? '' : ` الساعة ${clock(r.booking.startMinute)}`; // i18n-ignore: sent to the patient
    return `${hello} تأكد موعدك يوم ${formatDate(r.booking.date)}${at} مع ${r.booking.doctor}.`; // i18n-ignore: sent to the patient
  }
  if (r.booking) {
    return `${hello} أُلغي موعدك يوم ${formatDate(r.booking.date)}. تواصل معنا لاختيار موعد آخر.`; // i18n-ignore: sent to the patient
  }
  if (r.status === 'declined') {
    return `${hello} تعذر تحديد الموعد المطلوب يوم ${formatDate(r.date)}. تواصل معنا لاختيار موعد آخر.`; // i18n-ignore: sent to the patient
  }
  return `${hello} وصلنا طلب موعدك يوم ${formatDate(r.date)}، ونرغب في الاتفاق معك على الوقت المناسب.`; // i18n-ignore: sent to the patient
}

export default function AppointmentRequestsPage() {
  const { access, may, writable } = useClinicAccess();
  const manage = may('appointments.manage') && writable;
  const list = useLoad(
    async () => ({
      rows: await unless404(api<AppointmentRequest[]>(`${CLN}/appointment-requests`)),
    }),
    'requests',
    CLINIC_ERRORS,
  );
  const [confirming, setConfirming] = useState<AppointmentRequest | null>(null);
  const [declining, setDeclining] = useState<AppointmentRequest | null>(null);
  const company = access.company.tradeName ?? access.company.legalName;

  function done() {
    setConfirming(null);
    setDeclining(null);
    list.reload();
  }

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('طلبات المواعيد')}</h1>
          <p className="t-muted">
            {tr('ما طلبه زوار موقعك. لا تُرسل أي رسالة تلقائيًا: اتصل أو راسل بنفسك.')}
          </p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-secondary" href="/clinic">
            {tr('المواعيد')}
          </Link>
        </div>
      </div>
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : !list.data.rows ? (
        <Empty title={tr('طلبات المواعيد غير متاحة الآن. حاول بعد قليل.')} icon="info" />
      ) : !list.data.rows.length ? (
        <Empty title={tr('لا توجد طلبات')} />
      ) : (
        <section className="t-panel">
          <ul className="t-list">
            {list.data.rows.map((r) => (
              <li
                key={r.id}
                className="t-list-row"
                style={{ flexWrap: 'wrap' }}
                aria-label={tr('طلب من {name}', { name: r.name })}
              >
                <div style={{ flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' }}>
                  <b>{r.name}</b> <bdi dir="ltr">{r.phone}</bdi>{' '}
                  <span className={`t-badge ${dropped(r) ? 'is-bad' : STATUS[r.status].tone}`}>
                    {tr(dropped(r) ? 'لم يعد الموعد قائمًا' : STATUS[r.status].text)}
                  </span>
                  <p>
                    {tr('المطلوب: {date}، {part}', {
                      date: formatDate(r.date),
                      part: tr(DAY_PART[r.part]),
                    })}
                    {r.doctor ? ` · ${r.doctor.name}` : ''}
                    {r.department ? ` · ${r.department.name}` : ''}
                  </p>
                  {r.note ? <p>{r.note}</p> : null}
                  <p className="t-muted">
                    {r.status === 'pending' ? waiting(r.createdAt) : formatDateTime(r.createdAt)}
                    {r.declineReason ? ` · ${r.declineReason}` : ''}
                    {r.booking
                      ? ` · ${tr('الموعد: {date}', { date: formatDate(r.booking.date) })}${
                          r.booking.startMinute === null ? '' : ` ${clock(r.booking.startMinute)}`
                        } · ${r.booking.doctor}`
                      : ''}
                  </p>
                </div>
                <div className="t-row" style={{ flexWrap: 'wrap' }}>
                  <a className="t-btn t-btn-secondary t-btn-sm" href={telLink(r.phone)}>
                    {tr('اتصال')}
                  </a>
                  <a
                    className="t-btn t-btn-secondary t-btn-sm"
                    href={`${waLink(r.phone, access.company.countryCode)}?text=${encodeURIComponent(message(r, company))}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {tr('واتساب')}
                  </a>
                  {manage && r.status === 'pending' ? (
                    <>
                      <button
                        type="button"
                        className="t-btn t-btn-primary t-btn-sm"
                        onClick={() => setConfirming(r)}
                      >
                        {tr('تأكيد الموعد')}
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn-danger-quiet t-btn-sm"
                        onClick={() => setDeclining(r)}
                      >
                        {tr('رفض')}
                      </button>
                    </>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {confirming ? (
        <ConfirmRequestDialog
          request={confirming}
          onClose={() => setConfirming(null)}
          onSaved={done}
        />
      ) : null}
      {declining ? (
        <DeclineRequestDialog
          request={declining}
          onClose={() => setDeclining(null)}
          onSaved={done}
        />
      ) : null}
    </>
  );
}
