'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  FLEET,
  FUEL,
  RENTAL_STATUS,
  type Options,
  type Rental,
} from '../../../../../components/fleet/data';
import { useSave } from '../../../../../components/fleet/dialogs';
import {
  ChargeDialog,
  ExtendDialog,
  FineDialog,
  HandOverDialog,
  MoneyDialog,
  ReturnDialog,
} from '../../../../../components/fleet/rental-dialogs';
import { Attachments } from '../../../../../components/attachments/attachments';
import { ConfirmDialog, money, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { FLEET_ERRORS } from '../../../../../lib/messages/fleet';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

type Open =
  | {
      kind: 'handover' | 'charge' | 'extend' | 'return' | 'cancel' | 'deposit' | 'collect' | 'fine';
    }
  | { kind: 'collect-fine'; invoiceId: string; owed: string }
  | { kind: 'refund'; receiptId: string; left: string };

export default function RentalPage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'fleet.rentals.manage');
  const collect = writable && can(access, 'fleet.collect');
  const [open, setOpen] = useState<Open | null>(null);
  const data = useLoad(
    async () => {
      const [rental, options] = await Promise.all([
        api<Rental>(`${FLEET}/rentals/${id}`),
        api<Options>(`${FLEET}/options`),
      ]);
      return { rental, options };
    },
    id,
    FLEET_ERRORS,
  );
  const saved = () => {
    setOpen(null);
    data.reload();
  };
  const action = useSave(saved);
  const r = data.data?.rental;
  const currency = data.data?.options.currency ?? '';
  const waiting = r?.status === 'booked' || r?.status === 'active';

  return (
    <>
      <div className="t-ph">
        <h1>{r ? `${r.plate} · ${r.customer}` : tr('التأجير')}</h1>
        <div className="t-row t-push">
          {manage ? (
            <Link href={`/fleet/rentals/${id}/contract`} className="t-btn t-btn-secondary">
              {tr('عقد التأجير')}
            </Link>
          ) : null}
          <Link href="/fleet/rentals" className="t-btn t-btn-ghost">
            {tr('التأجير')}
          </Link>
        </div>
      </div>
      {!r ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {action.error ? <Alert tone="bad" title={action.error} /> : null}
          <p className="t-row">
            <span className={`t-badge ${RENTAL_STATUS[r.status].tone}`}>
              {tr(RENTAL_STATUS[r.status].text)}
            </span>
            <span>{r.number}</span>
            <span>{r.vehicle}</span>
            <span>
              {formatDate(r.startDate)} ← {formatDate(r.endDate)}
            </span>
            <span>
              {tr('سعر اليوم')}: {money(r.dailyRate, currency)}
            </span>
          </p>
          {r.weeklyRate || r.monthlyRate || r.lateHourRate || Number(r.dropoffFee) ? (
            <p className="t-muted">
              {r.weeklyRate ? `${tr('سعر الأسبوع')}: ${money(r.weeklyRate, currency)} ` : ''}
              {r.monthlyRate ? `${tr('سعر الشهر')}: ${money(r.monthlyRate, currency)} ` : ''}
              {r.lateHourRate ? `${tr('ساعة التأخير')}: ${money(r.lateHourRate, currency)} ` : ''}
              {Number(r.dropoffFee)
                ? `${tr('رسوم التسليم في فرع آخر')}: ${money(r.dropoffFee, currency)}`
                : ''}
            </p>
          ) : null}
          {r.phone ? (
            <p>
              <a href={`tel:${r.phone}`} dir="ltr">
                {r.phone}
              </a>
            </p>
          ) : null}
          {r.kmPerDay ? (
            <p className="t-muted">
              {tr('المسموح {km} كم في اليوم، والزيادة {price} للكيلومتر', {
                km: r.kmPerDay,
                price: r.extraKmPrice,
              })}
            </p>
          ) : null}
          {r.renterName ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('المستأجر')}</h2>
              <p>
                {r.renterName} · {tr('الهوية')} {r.renterIdNumber} · {tr('الرخصة')}{' '}
                {r.licenseNumber}
              </p>
              <p>
                {r.pickupTime ? `${tr('وقت التسليم')}: ${r.pickupTime} · ` : ''}
                {tr('العداد عند التسليم')}: {r.kmOut}
                {r.kmIn !== null ? ` · ${tr('عند الرجوع')}: ${r.kmIn}` : ''}
              </p>
              {r.extraDriverName ? (
                <p>
                  {tr('سائق إضافي')}: {r.extraDriverName} · {tr('الرخصة')} {r.extraDriverLicense}
                </p>
              ) : null}
            </section>
          ) : null}
          {r.fuelOut !== null || r.conditionOut || r.fuelIn !== null || r.conditionIn ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('حالة السيارة')}</h2>
              <p>
                {tr('عند التسليم')}:{' '}
                {r.fuelOut !== null ? `${tr('الوقود')} ${tr(FUEL[r.fuelOut]!)}` : ''}{' '}
                {r.conditionOut}
              </p>
              {r.status === 'returned' ? (
                <p>
                  {tr('عند الرجوع')}:{' '}
                  {r.fuelIn !== null ? `${tr('الوقود')} ${tr(FUEL[r.fuelIn]!)}` : ''}{' '}
                  {r.conditionIn}
                </p>
              ) : null}
            </section>
          ) : null}
          {r.status !== 'cancelled' ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('صور السيارة عند التسليم')}</h2>
              <Attachments
                kind="rental-hand-over"
                id={r.id}
                canWrite={(manage || collect) && waiting}
                canDelete={(manage || collect) && r.status === 'booked'}
              />
            </section>
          ) : null}
          {r.status === 'active' || r.status === 'returned' ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('صور السيارة عند الرجوع')}</h2>
              <Attachments
                kind="rental-return"
                id={r.id}
                canWrite={manage || collect}
                canDelete={(manage || collect) && r.status === 'active'}
              />
            </section>
          ) : null}
          <div className="t-row">
            {manage && r.status === 'booked' ? (
              <>
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  onClick={() => setOpen({ kind: 'handover' })}
                >
                  {tr('سلّم السيارة')}
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setOpen({ kind: 'cancel' })}
                >
                  {tr('إلغاء الحجز')}
                </button>
              </>
            ) : null}
            {collect && r.status === 'active' ? (
              <button
                type="button"
                className="t-btn t-btn-primary"
                onClick={() => setOpen({ kind: 'return' })}
              >
                {tr('استلم السيارة')}
              </button>
            ) : null}
            {manage && r.status === 'active' ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setOpen({ kind: 'charge' })}
              >
                {tr('أضف على الحساب')}
              </button>
            ) : null}
            {manage && waiting ? (
              <button
                type="button"
                className="t-btn t-btn-ghost"
                onClick={() => setOpen({ kind: 'extend' })}
              >
                {tr('تغيير تاريخ الرجوع')}
              </button>
            ) : null}
            {collect && waiting ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setOpen({ kind: 'deposit' })}
              >
                {tr('تحصيل ضمان أو دفعة')}
              </button>
            ) : null}
            {collect && r.status === 'returned' ? (
              <button
                type="button"
                className="t-btn t-btn-secondary"
                onClick={() => setOpen({ kind: 'fine' })}
              >
                {tr('مخالفة بعد الرجوع')}
              </button>
            ) : null}
          </div>
          {r.fines.length ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('المخالفات')}</h2>
              <ul>
                {r.fines.map((f) => (
                  <li key={f.id} className="t-row">
                    <span>
                      {f.description} · {formatDate(f.date)}
                    </span>
                    <b>{money(f.amount, currency)}</b>
                    <Link href={`/sales/invoices/${f.invoiceId}`}>{f.invoiceNumber}</Link>
                    {Number(f.owed) > 0 ? (
                      <>
                        <span className="t-muted">
                          {tr('متبقي {amount}', { amount: money(f.owed, currency) })}
                        </span>
                        {collect ? (
                          <button
                            type="button"
                            className="t-btn t-btn-primary t-btn-sm t-push"
                            onClick={() =>
                              setOpen({
                                kind: 'collect-fine',
                                invoiceId: f.invoiceId,
                                owed: f.owed,
                              })
                            }
                          >
                            {tr('تحصيل')}
                          </button>
                        ) : null}
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {r.charges.length ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('إضافات')}</h2>
              <ul>
                {r.charges.map((c) => (
                  <li key={c.id} className="t-row">
                    <span>{c.description}</span>
                    <b>{money(c.amount, currency)}</b>
                    {manage && r.status === 'active' ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        disabled={action.busy}
                        onClick={() =>
                          void action.save(() =>
                            api(`${FLEET}/rentals/${r.id}/charges/${c.id}/void`, {
                              method: 'POST',
                            }),
                          )
                        }
                      >
                        {tr('إلغاء')}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {r.payments.length ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('الضمان والدفعات')}</h2>
              <ul>
                {r.payments.map((p) => (
                  <li key={p.receiptId} className="t-row">
                    <span>{p.number}</span>
                    <b>{money(p.amount, currency)}</b>
                    <span className="t-muted">
                      {tr('متبقي {amount}', { amount: money(p.left, currency) })}
                    </span>
                    {collect && Number(p.left) > 0 ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm t-push"
                        onClick={() =>
                          setOpen({ kind: 'refund', receiptId: p.receiptId, left: p.left })
                        }
                      >
                        {tr('رد للعميل')}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {r.invoiceId ? (
            <section className="t-panel t-panel-b">
              <p>
                <Link href={`/sales/invoices/${r.invoiceId}`}>
                  {tr('الفاتورة')} {r.invoiceNumber}
                </Link>{' '}
                {r.invoiceTotal ? money(r.invoiceTotal, currency) : ''}
              </p>
              {Number(r.owed) > 0 ? (
                <p className="t-row">
                  <b>{tr('متبقي {amount}', { amount: money(r.owed, currency) })}</b>
                  {collect ? (
                    <button
                      type="button"
                      className="t-btn t-btn-primary t-btn-sm"
                      onClick={() => setOpen({ kind: 'collect' })}
                    >
                      {tr('تحصيل')}
                    </button>
                  ) : null}
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      )}
      {r && open?.kind === 'handover' ? (
        <HandOverDialog rental={r} onClose={() => setOpen(null)} onSaved={saved} />
      ) : null}
      {r && open?.kind === 'charge' ? (
        <ChargeDialog rental={r} onClose={() => setOpen(null)} onSaved={saved} />
      ) : null}
      {r && open?.kind === 'extend' ? (
        <ExtendDialog rental={r} onClose={() => setOpen(null)} onSaved={saved} />
      ) : null}
      {r && data.data && open?.kind === 'return' ? (
        <ReturnDialog
          rental={r}
          options={data.data.options}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {r && data.data && open?.kind === 'deposit' ? (
        <MoneyDialog
          title={tr('تحصيل ضمان أو دفعة')}
          options={data.data.options}
          branchId={r.branchId}
          initial=""
          path={`rentals/${r.id}/payments`}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {r && data.data && open?.kind === 'refund' ? (
        <MoneyDialog
          title={tr('رد للعميل')}
          options={data.data.options}
          branchId={r.branchId}
          initial={open.left}
          path={`rentals/${r.id}/payments/${open.receiptId}/refund`}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {r && data.data && open?.kind === 'collect' ? (
        <MoneyDialog
          title={tr('تحصيل')}
          options={data.data.options}
          branchId={r.branchId}
          initial={r.owed}
          path={`rentals/${r.id}/collect`}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {r && data.data && open?.kind === 'collect-fine' ? (
        <MoneyDialog
          title={tr('تحصيل')}
          options={data.data.options}
          branchId={r.branchId}
          initial={open.owed}
          path={`rentals/${r.id}/collect`}
          extra={{ invoiceId: open.invoiceId }}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {r && data.data && open?.kind === 'fine' ? (
        <FineDialog
          rental={r}
          options={data.data.options}
          onClose={() => setOpen(null)}
          onSaved={saved}
        />
      ) : null}
      {r && open?.kind === 'cancel' ? (
        <ConfirmDialog
          title={tr('إلغاء الحجز {number}؟', { number: r.number })}
          confirm={tr('إلغاء الحجز')}
          danger
          busy={action.busy}
          onClose={() => setOpen(null)}
          onConfirm={() =>
            void action.save(() => api(`${FLEET}/rentals/${r.id}/cancel`, { method: 'POST' }))
          }
        >
          {tr('إذا وُجد مبلغ ضمان محفوظ فردّه أولًا.')}
        </ConfirmDialog>
      ) : null}
    </>
  );
}
