'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  FailureAlert,
  MNT,
  useMntAccess,
  useMntSave,
  type Calendar,
  type VisitCard,
} from '../../../../components/maintenance/data';
import { SignatureDialog } from '../../../../components/maintenance/signature-pad';
import { VisitRow } from '../../../../components/maintenance/visit-card';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDate } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { today } from '../../../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../../../lib/messages/maintenance';

/** The technician's own day, made for a phone. */
export default function MaintenanceTodayPage() {
  const { access } = useMntAccess();
  const writable = access.subscription.writable;
  const date = today();
  const data = useLoad(
    () => api<Calendar>(`${MNT}/calendar?date=${date}&mine=true`),
    date,
    MAINTENANCE_ERRORS,
  );
  const [signing, setSigning] = useState<VisitCard | null>(null);
  const { busy, failure, save } = useMntSave();

  const actions = (v: VisitCard) => (
    <>
      {writable && v.status === 'open' && !v.quotePending ? (
        <button
          type="button"
          className="t-btn t-btn-primary"
          disabled={busy}
          onClick={() =>
            void save(async () => {
              await api(`${MNT}/orders/${v.id}/start`, { method: 'POST', body: { date } });
              data.reload();
            })
          }
        >
          {tr('بدء العمل')}
        </button>
      ) : null}
      {writable && v.status === 'done' && !v.signed ? (
        <button type="button" className="t-btn t-btn-secondary" onClick={() => setSigning(v)}>
          {tr('توقيع العميل')}
        </button>
      ) : null}
      <Link href={`/maintenance/orders/${v.id}`} className="t-btn t-btn-ghost">
        {tr('التفاصيل')}
      </Link>
    </>
  );

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('زياراتي')}</h1>
          <p className="t-muted">{formatDate(date)}</p>
        </div>
      </div>
      <FailureAlert failure={failure} />
      {data.error && data.data ? <Alert tone="bad" title={data.error} /> : null}
      {!data.data ? (
        <Pending error={data.error} retry={data.reload} />
      ) : (
        <>
          <section className="t-panel" aria-label={tr('مواعيد اليوم')}>
            <div className="t-panel-h">
              <h2>{tr('مواعيد اليوم')}</h2>
            </div>
            {data.data.visits.length ? (
              <ul className="t-list">
                {data.data.visits.map((v) => (
                  <VisitRow key={v.id} visit={v}>
                    {actions(v)}
                  </VisitRow>
                ))}
              </ul>
            ) : (
              <Empty title={tr('لا توجد زيارات لك اليوم')} icon="info" />
            )}
          </section>
          {data.data.unscheduled.length ? (
            <section className="t-panel" aria-label={tr('مواعيد فائتة وأوامر بلا موعد')}>
              <div className="t-panel-h">
                <h2>{tr('مواعيد فائتة وأوامر بلا موعد')}</h2>
              </div>
              <ul className="t-list">
                {data.data.unscheduled.map((v) => (
                  <VisitRow key={v.id} visit={v} missed>
                    {actions(v)}
                  </VisitRow>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
      {signing ? (
        <SignatureDialog
          orderId={signing.id}
          name={signing.customer?.name}
          onClose={() => setSigning(null)}
          onDone={() => {
            setSigning(null);
            data.reload();
          }}
        />
      ) : null}
    </>
  );
}
