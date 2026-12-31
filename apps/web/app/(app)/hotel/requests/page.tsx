'use client';

import Link from 'next/link';
import { useState } from 'react';
import { BookDialog } from '../../../../components/hotel/book-dialog';
import { HOTEL, type BookingRequest, type Options } from '../../../../components/hotel/data';
import { useSave } from '../../../../components/hotel/dialogs';
import { DialogButtons, Pending, useLoad } from '../../../../components/purchases/common';
import { CUSTOMERS, type Customer } from '../../../../components/sales/data';
import { telLink, waLink } from '../../../../components/site-admin/data';
import { Alert, Dialog, Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../../lib/messages/hotel';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

const STATUS = {
  pending: { text: 'ينتظر الرد', tone: 'is-warn' },
  confirmed: { text: 'مؤكد', tone: 'is-ok' },
  declined: { text: 'مرفوض', tone: 'is-bad' },
} as const;

/** The words the desk sends from its own phone: always Arabic, as the visitor wrote. */
function message(r: BookingRequest, company: string): string {
  const hello = `مرحبًا ${r.name}، معك ${company}.`; // i18n-ignore: sent to the guest
  const { arrival, departure } = r.booking ?? r;
  const stay = `من ${formatDate(arrival)} إلى ${formatDate(departure)}`; // i18n-ignore: sent to the guest
  if (r.booking?.status === 'cancelled' || r.booking?.status === 'no_show') {
    return `${hello} أُلغي حجزك ${stay}. تواصل معنا إن أردت موعدًا آخر.`; // i18n-ignore: sent to the guest
  }
  if (r.status === 'confirmed') return `${hello} تأكد حجزك ${stay}.`; // i18n-ignore: sent to the guest
  if (r.status === 'declined') {
    return `${hello} تعذر تأكيد الحجز ${stay}. تواصل معنا لاختيار أيام أخرى.`; // i18n-ignore: sent to the guest
  }
  return `${hello} وصلنا طلب حجزك ${stay}، ونرغب في تأكيده معك.`; // i18n-ignore: sent to the guest
}

export default function BookingRequestsPage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'hotel.reservations.manage');
  const setup = writable && can(access, 'hotel.rooms.manage');
  const data = useLoad(
    async () => {
      const [rows, settings, options, customers] = await Promise.all([
        can(access, 'hotel.reservations.manage')
          ? api<BookingRequest[]>(`${HOTEL}/booking-requests`)
          : Promise.resolve([] as BookingRequest[]),
        api<{ webBookings: boolean; today: string }>(`${HOTEL}/booking-requests/settings`),
        api<Options>(`${HOTEL}/options`),
        manage && can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([] as Customer[]),
      ]);
      return { rows, settings, options, customers };
    },
    'booking-requests',
    HOTEL_ERRORS,
  );
  const [confirming, setConfirming] = useState<BookingRequest | null>(null);
  const [declining, setDeclining] = useState<BookingRequest | null>(null);
  const company = access.company.tradeName ?? access.company.legalName;
  const done = () => {
    setConfirming(null);
    setDeclining(null);
    data.reload();
  };
  const toggle = useSave(done);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('طلبات الحجز')}</h1>
          <p className="t-muted">
            {tr('ما طلبه زوار موقعك. لا تُرسل أي رسالة تلقائيًا: اتصل أو راسل بنفسك.')}
          </p>
        </div>
        <div className="t-row t-push">
          <Link className="t-btn t-btn-ghost" href="/hotel/reservations">
            {tr('الحجوزات')}
          </Link>
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {toggle.error ? <Alert tone="bad" title={toggle.error} /> : null}
          {setup ? (
            <section className="t-panel t-panel-b">
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={data.data.settings.webBookings}
                  disabled={toggle.busy}
                  onChange={(e) =>
                    void toggle.save(() =>
                      api(`${HOTEL}/booking-requests/settings`, {
                        method: 'PUT',
                        body: { webBookings: e.target.checked },
                      }),
                    )
                  }
                />
                {tr('استقبال طلبات الحجز من الموقع')}
              </label>
              <p className="t-muted">
                {tr(
                  'تظهر أنواع الغرف وسعر الأيام المختارة في موقعك، ويصل كل طلب إلى الاستقبال لتأكيده.',
                )}
              </p>
            </section>
          ) : null}
          {!data.data.rows.length ? (
            <Empty title={tr('لا توجد طلبات')} />
          ) : (
            <section className="t-panel">
              <ul className="t-list">
                {data.data.rows.map((r) => (
                  <li
                    key={r.id}
                    className="t-list-row"
                    style={{ flexWrap: 'wrap' }}
                    aria-label={tr('طلب من {name}', { name: r.name })}
                  >
                    <div style={{ flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' }}>
                      <b>{r.name}</b> <bdi dir="ltr">{r.phone}</bdi>{' '}
                      <span className={`t-badge ${STATUS[r.status].tone}`}>
                        {tr(STATUS[r.status].text)}
                      </span>
                      <p>
                        {r.type} · {formatDate(r.arrival)} ← {formatDate(r.departure)} ·{' '}
                        {tr('عدد الأشخاص')}: {r.guests}
                      </p>
                      {r.note ? <p>{r.note}</p> : null}
                      <p className="t-muted">
                        {formatDateTime(r.createdAt)}
                        {r.declineReason ? ` · ${r.declineReason}` : ''}
                        {r.reservationId ? (
                          <>
                            {' · '}
                            <Link href={`/hotel/reservations/${r.reservationId}`}>{r.number}</Link>
                          </>
                        ) : null}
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
                            {tr('تأكيد الحجز')}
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
            <BookDialog
              today={data.data.settings.today}
              options={data.data.options}
              customers={data.data.customers}
              request={confirming}
              onClose={() => setConfirming(null)}
              onSaved={done}
            />
          ) : null}
          {declining ? (
            <Decline request={declining} onClose={() => setDeclining(null)} onSaved={done} />
          ) : null}
        </>
      )}
    </>
  );
}

function Decline({
  request,
  onClose,
  onSaved,
}: {
  request: BookingRequest;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState('');
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('رفض الطلب')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('رفض الطلب')}
          disabled={busy || !reason.trim()}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/booking-requests/${request.id}/decline`, {
                method: 'POST',
                body: { reason: reason.trim() },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('سبب الرفض')}
        hint={tr('يبقى داخل المنشأة ولا يُرسل إلى صاحب الطلب.')}
        maxLength={300}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}
