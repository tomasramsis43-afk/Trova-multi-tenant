'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  daysLeft,
  FLEET,
  WARN_DAYS,
  type Options,
  type Vehicle,
} from '../../../../components/fleet/data';
import { VehicleDialog } from '../../../../components/fleet/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { FLEET_ERRORS } from '../../../../lib/messages/fleet';
import { can } from '../../../../lib/nav';
import { suits } from '../../../../lib/sector-screens';
import { useSession } from '../../../../lib/session';

function Paper({ label, date }: { label: string; date: string | null }) {
  if (!date) return null;
  const left = daysLeft(date, today());
  if (left > WARN_DAYS) return null;
  return (
    <span className={`t-badge ${left < 0 ? 'is-bad' : 'is-warn'}`}>
      {left < 0
        ? tr('{label} منتهي من {date}', { label, date: formatDate(date) })
        : tr('{label} ينتهي {date}', { label, date: formatDate(date) })}
    </span>
  );
}

export default function VehiclesPage() {
  const { access } = useSession();
  const manage = access.subscription.writable && can(access, 'fleet.vehicles.manage');
  const [open, setOpen] = useState<Vehicle | 'new' | null>(null);
  const data = useLoad(
    async () => {
      const [vehicles, options] = await Promise.all([
        api<Vehicle[]>(`${FLEET}/vehicles`),
        api<Options>(`${FLEET}/options`),
      ]);
      return { vehicles, options };
    },
    '',
    FLEET_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('السيارات')}</h1>
        <div className="t-row t-push">
          {suits('fleet-drivers', access) ? (
            <Link href="/fleet/drivers" className="t-btn t-btn-ghost">
              {tr('السائقون')}
            </Link>
          ) : null}
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('سيارة جديدة')}
            </button>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.vehicles.length === 0 ? (
        <Empty title={tr('ابدأ بإضافة سياراتك')} icon="info" />
      ) : (
        <section className="t-panel t-panel-b">
          <ul>
            {data.data.vehicles.map((v) => (
              <li key={v.id} className="t-row">
                <Link href={`/fleet/vehicles/${v.id}`}>{v.plate}</Link>
                <span>{v.name}</span>
                {v.status === 'out_of_service' ? (
                  <span className="t-badge is-bad">{tr('خارج الخدمة')}</span>
                ) : v.onRoad ? (
                  <span className="t-badge is-info">{tr('في الطريق')}</span>
                ) : null}
                {v.inService ? <span className="t-badge is-warn">{tr('في الصيانة')}</span> : null}
                {v.serviceDue ? <span className="t-badge is-bad">{tr('صيانة مستحقة')}</span> : null}
                <Paper label={tr('الاستمارة')} date={v.registrationExpiry} />
                <Paper label={tr('التأمين')} date={v.insuranceExpiry} />
                <Paper label={tr('الفحص')} date={v.inspectionExpiry} />
                {manage ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost t-btn-sm t-push"
                    onClick={() => setOpen(v)}
                  >
                    {tr('تعديل')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )}
      {open && data.data ? (
        <VehicleDialog
          vehicle={open === 'new' ? undefined : open}
          options={data.data.options}
          rental={access.company.sector !== 'transport'}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
