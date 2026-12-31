'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  HOTEL,
  ID_TYPES,
  STATUS_TEXT,
  type Options,
  type Payment,
  type Rent,
  type Stay,
} from '../../../../../components/hotel/data';
import { MoneyDialog, useSave } from '../../../../../components/hotel/dialogs';
import {
  ChargeDialog,
  CheckInDialog,
  CheckoutDialog,
  CloseDialog,
  EditDialog,
} from '../../../../../components/hotel/stay-dialogs';
import { Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { HOTEL_ERRORS } from '../../../../../lib/messages/hotel';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

type Open =
  | { kind: 'check-in' | 'charge' | 'edit' | 'pay' | 'checkout' | 'collect' }
  | { kind: 'refund'; payment: Payment }
  | { kind: 'collect-rent'; rent: Rent }
  | { kind: 'close'; status: 'cancel' | 'no-show' }
  | null;

export default function StayPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'hotel.reservations.manage');
  const collect = writable && can(access, 'hotel.collect');
  const [open, setOpen] = useState<Open>(null);
  const data = useLoad(
    async () => {
      const [stay, options] = await Promise.all([
        api<Stay>(`${HOTEL}/reservations/${id}`),
        api<Options>(`${HOTEL}/options`),
      ]);
      return { stay, options };
    },
    id,
    HOTEL_ERRORS,
  );
  const saved = () => {
    setOpen(null);
    data.reload();
  };
  const action = useSave(saved);
  const close = () => setOpen(null);
  const s = data.data?.stay;
  const active = s?.status === 'booked' || s?.status === 'checked_in';

  return (
    <>
      <div className="t-ph">
        <h1>{s ? `${s.number} · ${s.guest}` : tr('الحجز')}</h1>
        <div className="t-row t-push">
          <Link href="/hotel/reservations" className="t-btn t-btn-ghost">
            {tr('الحجوزات')}
          </Link>
          {s?.status === 'booked' || s?.status === 'checked_in' ? (
            <Link
              href={`/hotel/reservations/${id}/print/confirmation`}
              className="t-btn t-btn-ghost"
            >
              {tr('تأكيد الحجز')}
            </Link>
          ) : null}
          {s ? (
            <Link href={`/hotel/reservations/${id}/print/statement`} className="t-btn t-btn-ghost">
              {tr('كشف الحساب')}
            </Link>
          ) : null}
          {manage && s?.status === 'booked' ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setOpen({ kind: 'check-in' })}
            >
              {tr('تسجيل الوصول')}
            </button>
          ) : null}
          {s?.groupId ? (
            <Link href={`/hotel/groups/${s.groupId}`} className="t-btn t-btn-ghost">
              {tr('المجموعة')}
            </Link>
          ) : null}
          {collect && s?.status === 'checked_in' && !s.groupId ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              onClick={() => setOpen({ kind: 'checkout' })}
            >
              {tr('تسجيل المغادرة')}
            </button>
          ) : null}
        </div>
      </div>
      {!s || !data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {action.error ? <Alert tone="bad" title={action.error} /> : null}
          {s.cancelled ? (
            <Alert tone="bad" title={tr('أُلغيت الفاتورة بإشعار دائن من المبيعات.')} />
          ) : null}
          <section className="t-panel t-panel-b">
            <p>
              <span className={`t-badge ${STATUS_TEXT[s.status].tone}`}>
                {tr(STATUS_TEXT[s.status].text)}
              </span>{' '}
              {tr('الغرفة {room}', { room: s.room })} · {formatDate(s.arrival)} ←{' '}
              {formatDate(s.departure)} ·{' '}
              {s.monthlyRate
                ? `${formatAmount(s.monthlyRate)} ${tr('شهريًا')}`
                : new Set(s.nightRates?.map((n) => n.rate)).size > 1
                  ? tr('تختلف الأسعار بين الليالي')
                  : `${formatAmount(s.nightRates?.[0]?.rate ?? s.nightlyRate)} ${tr('لليلة')}`}
              {s.phone ? ` · ${s.phone}` : ''}
            </p>
            {!s.monthlyRate && new Set(s.nightRates?.map((n) => n.rate)).size > 1 ? (
              <ul className="t-muted">
                {s.nightRates!.map((n) => (
                  <li key={n.day}>
                    {formatDate(n.day)} · {formatAmount(n.rate)}
                  </li>
                ))}
              </ul>
            ) : null}
            {s.source ? (
              <p className="t-muted">
                {tr('المصدر')}: {tr(s.source)}
              </p>
            ) : null}
            {s.notes ? <p className="t-muted">{s.notes}</p> : null}
            {manage && active ? (
              <div className="t-row">
                {s.groupId ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm"
                    disabled={action.busy}
                    onClick={() =>
                      void action.save(() =>
                        api(`${HOTEL}/reservations/${s.id}/leave-group`, { method: 'POST' }),
                      )
                    }
                  >
                    {tr('فصل من المجموعة')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-btn-sm"
                  onClick={() => setOpen({ kind: 'edit' })}
                >
                  {tr('تعديل الحجز')}
                </button>
                {s.status === 'booked' ? (
                  <>
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm"
                      onClick={() => setOpen({ kind: 'close', status: 'cancel' })}
                    >
                      {tr('إلغاء الحجز')}
                    </button>
                    {s.arrival <= s.today ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => setOpen({ kind: 'close', status: 'no-show' })}
                      >
                        {tr('لم يحضر')}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </section>

          {s.monthlyRate && (s.rent?.length || s.nextRent) ? (
            <section className="t-panel">
              <div className="t-panel-h">
                <h2>{tr('فواتير الإيجار')}</h2>
                {collect && s.nextRent ? (
                  <button
                    type="button"
                    className="t-btn t-btn-primary t-btn-sm t-push"
                    disabled={action.busy}
                    onClick={() =>
                      void action.save(() =>
                        api(`${HOTEL}/reservations/${s.id}/rent`, {
                          method: 'POST',
                          body: { from: s.nextRent!.from },
                        }),
                      )
                    }
                  >
                    {tr('إصدار فاتورة الشهر {amount}', {
                      amount: formatAmount(s.nextRent.total),
                    })}
                  </button>
                ) : null}
              </div>
              <div className="t-panel-b">
                <ul>
                  {(s.rent ?? []).map((i) => (
                    <li key={i.invoiceId}>
                      <Link href={`/sales/invoices/${i.invoiceId}`}>{i.number}</Link> ·{' '}
                      {formatDate(i.from)} ← {formatDate(i.to)} · {formatAmount(i.total)} ·{' '}
                      {tr('المتبقي {amount}', { amount: formatAmount(i.owed) })}{' '}
                      {collect && Number(i.owed) > 0 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setOpen({ kind: 'collect-rent', rent: i })}
                        >
                          {tr('تحصيل')}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ) : null}

          {s.guests.length ? (
            <section className="t-panel">
              <div className="t-panel-h">
                <h2>{tr('النزلاء')}</h2>
              </div>
              <div className="t-panel-b">
                <ul>
                  {s.guests.map((g, i) => (
                    <li key={i}>
                      {g.name} · {tr(ID_TYPES[g.idType])} {g.idNumber} · {g.nationality}
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          ) : null}

          <section className="t-panel">
            <div className="t-panel-h">
              <h2>{tr('حساب النزيل')}</h2>
              {manage && active ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm t-push"
                  onClick={() => setOpen({ kind: 'charge' })}
                >
                  {tr('إضافة خدمة')}
                </button>
              ) : null}
            </div>
            <div className="t-panel-b">
              {s.charges.length ? (
                <ul>
                  {s.charges.map((c) => (
                    <li key={c.id}>
                      {c.description} × {c.qty} · {formatAmount(c.amount)}{' '}
                      {manage && active ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          disabled={action.busy}
                          onClick={() =>
                            void action.save(() =>
                              api(`${HOTEL}/reservations/${s.id}/charges/${c.id}/void`, {
                                method: 'POST',
                              }),
                            )
                          }
                        >
                          {tr('حذف')}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {s.bill ? (
                <p>
                  {tr('{nights} ليلة', { nights: s.bill.nights })}: {formatAmount(s.bill.room)} ·{' '}
                  {tr('الخدمات')} {formatAmount(s.bill.services)} · {tr('الرسوم')}{' '}
                  {formatAmount(s.bill.fee)} ·{' '}
                  <strong>
                    {tr('الإجمالي')} {formatAmount(s.bill.total)}
                  </strong>
                </p>
              ) : s.invoiceId ? (
                <p>
                  {tr('الفاتورة')}{' '}
                  <Link href={`/sales/invoices/${s.invoiceId}`}>{s.invoiceNumber}</Link> ·{' '}
                  {formatAmount(s.invoiceTotal ?? '0')} ·{' '}
                  {tr('المتبقي {amount}', { amount: formatAmount(s.owed ?? '0') })}
                </p>
              ) : null}
              <div className="t-row">
                {collect && active ? (
                  <button
                    type="button"
                    className="t-btn t-btn-secondary t-btn-sm"
                    onClick={() => setOpen({ kind: 'pay' })}
                  >
                    {tr('دفعة مقدمة')}
                  </button>
                ) : null}
                {collect && s.status === 'checked_out' && Number(s.owed) > 0 ? (
                  <button
                    type="button"
                    className="t-btn t-btn-primary t-btn-sm"
                    onClick={() => setOpen({ kind: 'collect' })}
                  >
                    {tr('تحصيل المتبقي')}
                  </button>
                ) : null}
              </div>
              {s.payments.length ? (
                <ul>
                  {s.payments.map((p) => (
                    <li key={p.receiptId}>
                      {p.number} · {formatDate(p.date)} · {formatAmount(p.amount)}
                      {p.reversed ? ` · ${tr('ملغي')}` : ''}{' '}
                      {collect && Number(p.left) > 0 ? (
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setOpen({ kind: 'refund', payment: p })}
                        >
                          {tr('رد')}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>

          {open?.kind === 'check-in' ? (
            <CheckInDialog stay={s} onClose={close} onSaved={saved} />
          ) : null}
          {open?.kind === 'charge' ? (
            <ChargeDialog stay={s} onClose={close} onSaved={saved} />
          ) : null}
          {open?.kind === 'edit' ? (
            <EditDialog stay={s} options={data.data.options} onClose={close} onSaved={saved} />
          ) : null}
          {open?.kind === 'checkout' ? (
            <CheckoutDialog
              stay={s}
              options={data.data.options}
              onClose={close}
              onSaved={saved}
              onStale={data.reload}
            />
          ) : null}
          {open?.kind === 'pay' ? (
            <MoneyDialog
              title={tr('دفعة مقدمة')}
              branchId={s.branchId}
              options={data.data.options}
              initial=""
              path={`reservations/${s.id}/payments`}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'collect' ? (
            <MoneyDialog
              title={tr('تحصيل المتبقي')}
              branchId={s.branchId}
              options={data.data.options}
              initial={s.owed ?? ''}
              path={`reservations/${s.id}/collect`}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'collect-rent' ? (
            <MoneyDialog
              title={tr('تحصيل')}
              branchId={s.branchId}
              options={data.data.options}
              initial={open.rent.owed}
              path={`reservations/${s.id}/collect`}
              extra={{ invoiceId: open.rent.invoiceId }}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'refund' ? (
            <MoneyDialog
              title={tr('رد دفعة')}
              branchId={s.branchId}
              options={data.data.options}
              initial={open.payment.left}
              path={`reservations/${s.id}/payments/${open.payment.receiptId}/refund`}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
          {open?.kind === 'close' ? (
            <CloseDialog
              stay={s}
              options={data.data.options}
              status={open.status}
              collect={collect}
              onClose={close}
              onSaved={saved}
            />
          ) : null}
        </>
      )}
    </>
  );
}
