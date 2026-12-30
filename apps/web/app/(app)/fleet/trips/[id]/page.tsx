'use client';

import Link from 'next/link';
import { use, useState } from 'react';
import { Attachments } from '../../../../../components/attachments/attachments';
import { FLEET, TRIP_STATUS, type TripDetail } from '../../../../../components/fleet/data';
import { useSave } from '../../../../../components/fleet/dialogs';
import { money, Pending, useLoad } from '../../../../../components/purchases/common';
import { Alert, Field } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { FLEET_ERRORS } from '../../../../../lib/messages/fleet';
import { can } from '../../../../../lib/nav';
import { useSession } from '../../../../../lib/session';

export default function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const data = useLoad(
    async () => {
      const [trip, options] = await Promise.all([
        api<TripDetail>(`${FLEET}/trips/${id}`),
        api<{ currency: string }>(`${FLEET}/options`),
      ]);
      return { trip, currency: options.currency };
    },
    id,
    FLEET_ERRORS,
  );
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const { trip: t, currency } = data.data;
  const facts: [string, string | null][] = [
    [tr('العميل'), t.customer],
    [tr('التاريخ'), formatDate(t.tripDate)],
    [tr('السيارة'), `${t.plate} - ${t.vehicle}`],
    [tr('السائق'), t.driver],
    [tr('الحمولة'), t.cargo],
    [tr('العدد أو الوزن'), t.cargoQty],
    [tr('المرسل إليه'), t.consigneeName],
    [tr('جوال المرسل إليه'), t.consigneePhone],
    [tr('السعر'), t.contract ? tr('ضمن العقد') : money(t.price, currency)],
    [tr('عقد النقل'), t.contract],
    [tr('رحلة العودة للرحلة'), t.returnOf],
    [tr('قراءة العداد عند الخروج'), t.odometerStart === null ? null : String(t.odometerStart)],
    [tr('قراءة العداد عند الوصول'), t.odometerEnd === null ? null : String(t.odometerEnd)],
  ];
  return (
    <>
      <div className="t-ph">
        <h1>
          {t.origin} ← {t.destination}
        </h1>
        <span className={`t-badge ${TRIP_STATUS[t.status].tone}`}>
          {tr(TRIP_STATUS[t.status].text)}
        </span>
        <div className="t-row t-push">
          <Link href="/fleet" className="t-btn t-btn-ghost">
            {tr('الرحلات')}
          </Link>
          <Link href={`/fleet/trips/${id}/waybill`} className="t-btn t-btn-secondary">
            {tr('بوليصة الشحن')}
          </Link>
        </div>
      </div>
      <section className="t-panel t-panel-b">
        <p dir="ltr">{t.number}</p>
        <dl>
          {facts.map(([label, value]) =>
            value ? (
              <div key={label} className="t-row">
                <dt className="t-muted">{label}</dt>
                <dd>{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
      </section>
      {t.status === 'started' || t.status === 'delivered' ? (
        <Proof trip={t} onSaved={data.reload} />
      ) : null}
    </>
  );
}

function Proof({ trip: t, onSaved }: { trip: TripDetail; onSaved: () => void }) {
  const { access } = useSession();
  const manage = access.subscription.writable && can(access, 'fleet.trips.manage');
  const [receivedBy, setReceivedBy] = useState(t.receivedBy ?? '');
  const [notes, setNotes] = useState(t.deliveryNotes ?? '');
  const action = useSave(onSaved);
  return (
    <section className="t-panel t-panel-b">
      <h2>{tr('إثبات التسليم')}</h2>
      {t.deliveredOn ? (
        <p>
          {tr('تاريخ الاستلام')}: {formatDate(t.deliveredOn)}
        </p>
      ) : null}
      {t.status === 'delivered' ? (
        <>
          {action.error ? <Alert tone="bad" title={action.error} /> : null}
          <Field
            label={tr('اسم المستلم')}
            value={receivedBy}
            readOnly={!manage}
            onChange={(e) => setReceivedBy(e.target.value)}
          />
          <Field
            label={tr('ملاحظات التسليم')}
            value={notes}
            readOnly={!manage}
            onChange={(e) => setNotes(e.target.value)}
          />
          {manage ? (
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={action.busy || !receivedBy.trim()}
              onClick={() =>
                void action.save(() =>
                  api(`${FLEET}/trips/${t.id}/proof`, {
                    method: 'POST',
                    body: { receivedBy: receivedBy.trim(), deliveryNotes: notes.trim() || null },
                  }),
                )
              }
            >
              {tr('حفظ')}
            </button>
          ) : null}
        </>
      ) : null}
      <h3>{tr('صور البوليصة الموقعة والحمولة')}</h3>
      <Attachments
        kind="trip-deliveries"
        id={t.id}
        canWrite={manage}
        canDelete={manage && t.status === 'started'}
      />
    </section>
  );
}
