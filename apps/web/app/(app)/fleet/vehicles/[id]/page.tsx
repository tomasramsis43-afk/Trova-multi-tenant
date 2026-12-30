'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import {
  EXPENSE_KINDS,
  FLEET,
  type Options,
  type Trip,
  type Vehicle,
  type VehicleExpense,
} from '../../../../../components/fleet/data';
import { ExpenseDialog } from '../../../../../components/fleet/dialogs';
import { UpkeepPanel } from '../../../../../components/fleet/upkeep';
import { money, Pending, useLoad } from '../../../../../components/purchases/common';
import { Empty } from '../../../../../components/ui';
import { api } from '../../../../../lib/api';
import { formatDate } from '../../../../../lib/format';
import { tr } from '../../../../../lib/i18n';
import { FLEET_ERRORS } from '../../../../../lib/messages/fleet';
import { can, canCompany } from '../../../../../lib/nav';
import { suits } from '../../../../../lib/sector-screens';
import { useSession } from '../../../../../lib/session';

export default function VehiclePage() {
  const { id } = useParams<{ id: string }>();
  const { access } = useSession();
  const sees = can(access, 'fleet.reports.view');
  // The voucher is written for the whole company's books.
  const record =
    access.subscription.writable &&
    access.modules.includes('accounting') &&
    canCompany(access, 'accounting.journal.post') &&
    canCompany(access, 'accounting.journal.create');
  const manage = access.subscription.writable && can(access, 'fleet.vehicles.manage');
  const [adding, setAdding] = useState(false);
  const data = useLoad(
    async () => {
      const [vehicles, options, expenses, trips] = await Promise.all([
        api<Vehicle[]>(`${FLEET}/vehicles`),
        api<Options>(`${FLEET}/options`),
        sees
          ? api<VehicleExpense[]>(`${FLEET}/vehicles/${id}/expenses`)
          : Promise.resolve([] as VehicleExpense[]),
        suits('fleet-trips', access) && can(access, 'fleet.trips.view')
          ? api<Trip[]>(`${FLEET}/trips?vehicleId=${id}`)
          : Promise.resolve([] as Trip[]),
      ]);
      return { vehicle: vehicles.find((v) => v.id === id), options, expenses, trips };
    },
    id,
    FLEET_ERRORS,
  );
  const v = data.data?.vehicle;

  return (
    <>
      <div className="t-ph">
        <h1>{v ? `${v.plate} ${v.name}` : tr('السيارة')}</h1>
        <div className="t-row t-push">
          <Link href="/fleet/vehicles" className="t-btn t-btn-ghost">
            {tr('السيارات')}
          </Link>
          {v && record ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAdding(true)}>
              {tr('تسجيل مصروف')}
            </button>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : !v ? (
        <Empty title={tr('السيارة غير موجودة.')} icon="info" />
      ) : (
        <>
          <p className="t-muted">
            {tr('عداد الكيلومترات')}: {v.odometer}
          </p>
          <UpkeepPanel vehicle={v} manage={manage} onChange={data.reload} />
          {sees ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('المصروفات')}</h2>
              {data.data.expenses.length === 0 ? (
                <p className="t-muted">{tr('لا توجد مصروفات بعد')}</p>
              ) : (
                <ul>
                  {data.data.expenses.map((e) => (
                    <li key={e.id} className="t-row">
                      <span>{tr(EXPENSE_KINDS[e.kind])}</span>
                      <span>{formatDate(e.date)}</span>
                      <b>{money(e.total, data.data!.options.currency)}</b>
                      {e.status === 'draft' ? (
                        <span className="t-badge is-warn">{tr('بانتظار الاعتماد')}</span>
                      ) : e.status === 'reversed' ? (
                        <span className="t-badge is-bad">{tr('معكوس')}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
          {suits('fleet-trips', access) ? (
            <section className="t-panel t-panel-b">
              <h2>{tr('آخر الرحلات')}</h2>
              {data.data.trips.length === 0 ? (
                <p className="t-muted">{tr('لا توجد رحلات هنا')}</p>
              ) : (
                <ul>
                  {data.data.trips.slice(0, 20).map((t) => (
                    <li key={t.id} className="t-row">
                      <span>
                        {t.origin} ← {t.destination}
                      </span>
                      <span>{formatDate(t.tripDate)}</span>
                      <span>{t.customer}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}
        </>
      )}
      {adding && v && data.data ? (
        <ExpenseDialog
          vehicle={v}
          options={data.data.options}
          trips={data.data.trips}
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
