'use client';

import Link from 'next/link';
import { use } from 'react';
import { RE, type Lease } from '../../../../../../../components/real-estate/data';
import { RentReceiptPaper } from '../../../../../../../components/real-estate/papers';
import { Pending, useLoad } from '../../../../../../../components/purchases/common';
import { Empty } from '../../../../../../../components/ui';
import { api } from '../../../../../../../lib/api';
import { formatAmount, formatDate } from '../../../../../../../lib/format';
import { tr } from '../../../../../../../lib/i18n';
import { REAL_ESTATE_ERRORS } from '../../../../../../../lib/messages/real-estate';

export default function RentReceiptPage({
  params,
}: {
  params: Promise<{ id: string; collection: string }>;
}) {
  const { id, collection } = use(params);
  const data = useLoad(() => api<Lease>(`${RE}/leases/${id}`), id, REAL_ESTATE_ERRORS);
  if (!data.data) return <Pending error={data.error} retry={data.reload} />;
  const lease = data.data;
  const row = lease.installments.find((r) => r.collections.some((c) => c.id === collection));
  const taken = row?.collections.find((c) => c.id === collection);
  return (
    <>
      <div className="t-ph">
        <h1>{tr('إيصال استلام')}</h1>
        <div className="t-row t-push">
          <Link href={`/realestate/leases/${id}`} className="t-btn t-btn-ghost">
            {tr('العقد')}
          </Link>
          {taken ? (
            <button type="button" className="t-btn t-btn-primary" onClick={() => window.print()}>
              {tr('طباعة', undefined, 'action')}
            </button>
          ) : null}
        </div>
      </div>
      {row && taken ? (
        <>
          <section className="t-panel t-panel-b">
            <p>
              {lease.tenant} · {formatDate(taken.date)} · {formatAmount(taken.amount)}
              {taken.number ? (
                <>
                  {' '}
                  · <span dir="ltr">{taken.number}</span>
                </>
              ) : null}
            </p>
          </section>
          <RentReceiptPaper lease={lease} row={row} collection={taken} />
        </>
      ) : (
        <Empty title={tr('لا يوجد إيصال بهذا الرقم')} />
      )}
    </>
  );
}
