'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  FLEET,
  TRIP_STATUS,
  type Contract,
  type Driver,
  type Options,
  type Trip,
  type Vehicle,
} from '../../../components/fleet/data';
import { InvoiceDialog, MoveDialog, TripDialog, useSave } from '../../../components/fleet/dialogs';
import { ConfirmDialog, money, Pending, useLoad } from '../../../components/purchases/common';
import { CUSTOMERS, type Customer } from '../../../components/sales/data';
import { Alert, Empty, SelectField } from '../../../components/ui';
import { api } from '../../../lib/api';
import { formatDate } from '../../../lib/format';
import { tr } from '../../../lib/i18n';
import { FLEET_ERRORS } from '../../../lib/messages/fleet';
import { can } from '../../../lib/nav';
import { useSession } from '../../../lib/session';

type View = 'open' | 'unbilled' | 'all';

export default function TripsPage() {
  const { access } = useSession();
  const writable = access.subscription.writable;
  const manage = writable && can(access, 'fleet.trips.manage');
  const bill = writable && can(access, 'fleet.invoice');
  const [view, setView] = useState<View>('open');
  const [dialog, setDialog] = useState<Trip | 'new' | { backFrom: Trip } | null>(null);
  const [moving, setMoving] = useState<{ trip: Trip; status: 'started' | 'delivered' } | null>(
    null,
  );
  const [cancelling, setCancelling] = useState<Trip | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [billing, setBilling] = useState(false);
  const data = useLoad(
    async () => {
      const [trips, vehicles, drivers, options, customers, contracts] = await Promise.all([
        api<Trip[]>(
          `${FLEET}/trips${view === 'all' ? '' : view === 'open' ? '?open=true' : '?unbilled=true'}`,
        ),
        can(access, 'fleet.vehicles.view') ? api<Vehicle[]>(`${FLEET}/vehicles`) : [],
        can(access, 'fleet.vehicles.view') ? api<Driver[]>(`${FLEET}/drivers`) : [],
        api<Options>(`${FLEET}/options`),
        can(access, 'sales.customers.view')
          ? api<Customer[]>(`${CUSTOMERS}?limit=200`)
          : Promise.resolve([] as Customer[]),
        api<Contract[]>(`${FLEET}/contracts`),
      ]);
      return { trips, vehicles, drivers, options, customers, contracts };
    },
    view,
    FLEET_ERRORS,
  );
  const done = () => {
    setDialog(null);
    setMoving(null);
    setCancelling(null);
    setBilling(false);
    setPicked([]);
    data.reload();
  };
  const cancel = useSave(done);
  const all = data.data?.trips ?? [];
  const shown = all;
  const chosen = all.filter((t) => picked.includes(t.id));
  const oneCustomer =
    chosen.length > 0 &&
    chosen.every(
      (t) => t.customerId === chosen[0]!.customerId && t.branchId === chosen[0]!.branchId,
    );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الرحلات')}</h1>
        <div className="t-row t-push">
          <Link href="/fleet/contracts" className="t-btn t-btn-ghost">
            {tr('عقود النقل الشهرية')}
          </Link>
          <Link href="/fleet/vehicles" className="t-btn t-btn-ghost">
            {tr('السيارات')}
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setDialog('new')}>
              {tr('رحلة جديدة')}
            </button>
          ) : null}
        </div>
      </div>
      <SelectField
        label={tr('اعرض')}
        value={view}
        onChange={(e) => {
          setView(e.target.value as View);
          setPicked([]);
        }}
      >
        <option value="open">{tr('المخططة والخارجة')}</option>
        <option value="unbilled">{tr('سُلِّمت ولم تُفوتر بعد')}</option>
        <option value="all">{tr('آخر الرحلات')}</option>
      </SelectField>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          {cancel.error ? <Alert tone="bad" title={cancel.error} /> : null}
          {view === 'unbilled' && bill && shown.length ? (
            <div className="t-row">
              <button
                type="button"
                className="t-btn t-btn-primary"
                disabled={!oneCustomer}
                onClick={() => setBilling(true)}
              >
                {tr('أصدر فاتورة للمحدد')}
              </button>
              <span className="t-muted">{tr('اختر رحلات عميل واحد')}</span>
            </div>
          ) : null}
          {shown.length === 0 ? (
            <Empty title={tr('لا توجد رحلات هنا')} icon="info" />
          ) : (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الرحلة')}</th>
                    <th>{tr('العميل')}</th>
                    <th>{tr('السيارة والسائق')}</th>
                    <th>{tr('الحالة')}</th>
                    <th>{tr('السعر')}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t) => (
                    <tr key={t.id}>
                      <td data-label={tr('الرحلة')} className="c-title">
                        {view === 'unbilled' && bill ? (
                          <input
                            type="checkbox"
                            aria-label={t.number}
                            checked={picked.includes(t.id)}
                            onChange={(e) =>
                              setPicked((p) =>
                                e.target.checked ? [...p, t.id] : p.filter((id) => id !== t.id),
                              )
                            }
                          />
                        ) : null}{' '}
                        <Link href={`/fleet/trips/${t.id}`}>
                          {t.origin} ← {t.destination}
                        </Link>
                        <div className="t-muted">
                          {t.number} · {formatDate(t.tripDate)}
                          {t.cargo ? ` · ${t.cargo}` : ''}
                          {t.returnOf
                            ? ` · ${tr('عودة الرحلة {number}', { number: t.returnOf })}`
                            : ''}
                          {t.contract ? ` · ${tr('عقد {number}', { number: t.contract })}` : ''}
                        </div>
                      </td>
                      <td data-label={tr('العميل')}>{t.customer}</td>
                      <td data-label={tr('السيارة والسائق')}>
                        {t.plate} · {t.driver}
                      </td>
                      <td data-label={tr('الحالة')}>
                        <span className={`t-badge ${TRIP_STATUS[t.status].tone}`}>
                          {tr(TRIP_STATUS[t.status].text)}
                        </span>{' '}
                        {t.invoiceId ? (
                          <Link href={`/sales/invoices/${t.invoiceId}`}>{tr('الفاتورة')}</Link>
                        ) : null}
                      </td>
                      <td data-label={tr('السعر')}>
                        {t.contract ? tr('ضمن العقد') : money(t.price, data.data!.options.currency)}
                      </td>
                      <td className="c-wide">
                        <span className="t-row">
                          {manage && t.status === 'planned' ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary t-btn-sm"
                              onClick={() => setMoving({ trip: t, status: 'started' })}
                            >
                              {tr('خرجت')}
                            </button>
                          ) : null}
                          {manage && (t.status === 'planned' || t.status === 'started') ? (
                            <button
                              type="button"
                              className="t-btn t-btn-secondary t-btn-sm"
                              onClick={() => setMoving({ trip: t, status: 'delivered' })}
                            >
                              {tr('وصلت')}
                            </button>
                          ) : null}
                          {manage && t.status !== 'cancelled' && !t.returnOfId && !t.hasReturn ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => setDialog({ backFrom: t })}
                            >
                              {tr('رحلة عودة')}
                            </button>
                          ) : null}
                          {manage && t.status !== 'cancelled' && !t.invoiceId ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => setDialog(t)}
                            >
                              {tr('تعديل')}
                            </button>
                          ) : null}
                          {manage && (t.status === 'planned' || t.status === 'started') ? (
                            <button
                              type="button"
                              className="t-btn t-btn-ghost t-btn-sm"
                              onClick={() => setCancelling(t)}
                            >
                              {tr('إلغاء الرحلة')}
                            </button>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {dialog && data.data ? (
        <TripDialog
          trip={dialog === 'new' || 'backFrom' in dialog ? undefined : dialog}
          returnOf={dialog !== 'new' && 'backFrom' in dialog ? dialog.backFrom : undefined}
          contracts={data.data.contracts}
          vehicles={data.data.vehicles}
          drivers={data.data.drivers}
          customers={data.data.customers}
          onClose={() => setDialog(null)}
          onSaved={done}
        />
      ) : null}
      {moving ? <MoveDialog {...moving} onClose={() => setMoving(null)} onSaved={done} /> : null}
      {cancelling ? (
        <ConfirmDialog
          title={tr('إلغاء الرحلة {number}؟', { number: cancelling.number })}
          confirm={tr('إلغاء الرحلة')}
          danger
          busy={cancel.busy}
          onClose={() => setCancelling(null)}
          onConfirm={() =>
            void cancel.save(() =>
              api(`${FLEET}/trips/${cancelling.id}/status`, {
                method: 'POST',
                body: { status: 'cancelled' },
              }),
            )
          }
        >
          {tr('لا تُصدر فاتورة للرحلة الملغاة.')}
        </ConfirmDialog>
      ) : null}
      {billing && data.data ? (
        <InvoiceDialog
          trips={chosen}
          options={data.data.options}
          onClose={() => setBilling(false)}
          onSaved={done}
        />
      ) : null}
    </>
  );
}
