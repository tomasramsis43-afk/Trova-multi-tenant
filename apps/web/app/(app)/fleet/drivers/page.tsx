'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  daysLeft,
  FLEET,
  WARN_DAYS,
  type Driver,
  type Options,
} from '../../../../components/fleet/data';
import { DriverDialog } from '../../../../components/fleet/dialogs';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { FLEET_ERRORS } from '../../../../lib/messages/fleet';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';

export default function DriversPage() {
  const { access } = useSession();
  const manage = access.subscription.writable && can(access, 'fleet.vehicles.manage');
  const [open, setOpen] = useState<Driver | 'new' | null>(null);
  const data = useLoad(
    async () => {
      const [drivers, options] = await Promise.all([
        api<Driver[]>(`${FLEET}/drivers`),
        api<Options>(`${FLEET}/options`),
      ]);
      return { drivers, options };
    },
    '',
    FLEET_ERRORS,
  );

  return (
    <>
      <div className="t-ph">
        <h1>{tr('السائقون')}</h1>
        <div className="t-row t-push">
          <Link href="/fleet/vehicles" className="t-btn t-btn-ghost">
            {tr('السيارات')}
          </Link>
          {manage ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('سائق جديد')}
            </button>
          ) : null}
        </div>
      </div>
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : data.data.drivers.length === 0 ? (
        <Empty title={tr('ابدأ بإضافة سائقيك')} icon="info" />
      ) : (
        <section className="t-panel t-panel-b">
          <ul>
            {data.data.drivers.map((d) => {
              const left = d.licenseExpiry ? daysLeft(d.licenseExpiry, today()) : null;
              return (
                <li key={d.id} className="t-row">
                  <span>{d.name}</span>
                  {d.phone ? (
                    <a href={`tel:${d.phone}`} dir="ltr">
                      {d.phone}
                    </a>
                  ) : null}
                  {!d.isActive ? <span className="t-badge">{tr('متوقف')}</span> : null}
                  {left !== null && left <= WARN_DAYS ? (
                    <span className={`t-badge ${left < 0 ? 'is-bad' : 'is-warn'}`}>
                      {tr('الرخصة تنتهي {date}', { date: formatDate(d.licenseExpiry) })}
                    </span>
                  ) : null}
                  {manage ? (
                    <button
                      type="button"
                      className="t-btn t-btn-ghost t-btn-sm t-push"
                      onClick={() => setOpen(d)}
                    >
                      {tr('تعديل')}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {open && data.data ? (
        <DriverDialog
          driver={open === 'new' ? undefined : open}
          options={data.data.options}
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
