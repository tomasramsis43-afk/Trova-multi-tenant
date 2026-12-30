'use client';

import Link from 'next/link';
import { use } from 'react';
import { FLEET, type TripDetail } from '../../../../../../components/fleet/data';
import { WaybillPaper } from '../../../../../../components/fleet/paper';
import { Pending, useLoad } from '../../../../../../components/purchases/common';
import { api } from '../../../../../../lib/api';
import { tr } from '../../../../../../lib/i18n';
import { FLEET_ERRORS } from '../../../../../../lib/messages/fleet';

export default function WaybillPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const data = useLoad(() => api<TripDetail>(`${FLEET}/trips/${id}`), id, FLEET_ERRORS);
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  return (
    <>
      <div className="t-ph">
        <h1>
          {tr('بوليصة الشحن')} <span dir="ltr">{data.data.number}</span>
        </h1>
        <div className="t-row t-push">
          <Link href={`/fleet/trips/${id}`} className="t-btn t-btn-ghost">
            {tr('الرحلة')}
          </Link>
          <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
            {tr('طباعة', undefined, 'action')}
          </button>
        </div>
      </div>
      <WaybillPaper trip={data.data} />
    </>
  );
}
