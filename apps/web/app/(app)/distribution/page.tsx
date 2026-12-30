'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useState } from 'react';
import {
  DIST,
  OUTCOME,
  useDistributionAccess,
  type Round,
  type Summary,
} from '../../../components/distribution/data';
import { RefusedOps } from '../../../components/distribution/refused-ops';
import { Pending, StatusBadge, useLoad } from '../../../components/purchases/common';
import { Empty, Field } from '../../../components/ui';
import { api } from '../../../lib/api';
import { tr } from '../../../lib/i18n';
import { today } from '../../../lib/ledger';
import { DISTRIBUTION_ERRORS, NO_SALE_REASONS } from '../../../lib/messages/distribution';

const VisitDialog = dynamic(
  () => import('../../../components/distribution/visit-dialog').then((m) => m.VisitDialog),
  { ssr: false },
);

export default function DistributionDayPage() {
  const { may, writable } = useDistributionAccess();
  const follows = may('visits.view');
  const [date, setDate] = useState(today());
  const [repId, setRepId] = useState('');
  const [visiting, setVisiting] = useState<Round['stops'][number] | null>(null);
  // A rep records today only; an older day is for reading.
  const manage = may('route.work') && writable && date === today() && !repId;
  const summary = useLoad(
    async () => (follows ? await api<Summary>(`${DIST}/summary?date=${date}`) : null),
    `${follows}:${date}`,
    DISTRIBUTION_ERRORS,
  );
  const params = new URLSearchParams({ date });
  if (repId) params.set('repId', repId);
  const query = params.toString();
  const round = useLoad(
    async () => ({ query, data: await api<Round>(`${DIST}/round?${query}`) }),
    query,
    DISTRIBUTION_ERRORS,
  );
  const data = round.data?.query === query ? round.data.data : null;

  return (
    <>
      <div className="t-ph">
        <h1>{tr('الزيارات')}</h1>
        <div className="t-row t-push">
          {may('route.work') ? (
            <Link className="t-btn t-btn-primary" href="/rep">
              {tr('شاشة المندوب (بيع وتحصيل)')}
            </Link>
          ) : null}
          <Field
            label={tr('اليوم')}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value || today())}
          />
        </div>
      </div>

      {follows ? <RefusedOps /> : null}

      {follows && summary.data ? (
        <section className="t-panel">
          {summary.data.reps.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('المندوب')}</th>
                    <th>{tr('المطلوب')}</th>
                    <th>{tr('تمت')}</th>
                    <th>{tr('بدون بيع')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {summary.data.reps.map((r) => (
                    <tr key={r.id}>
                      <td data-label={tr('المندوب')} className="c-title">
                        {r.name}
                      </td>
                      <td data-label={tr('المطلوب')}>{r.planned}</td>
                      <td data-label={tr('تمت')}>{r.visited}</td>
                      <td data-label={tr('بدون بيع')}>{r.noSale}</td>
                      <td>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost"
                          onClick={() => setRepId(r.id)}
                        >
                          {tr('عرض خط سيره')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا يوجد مناديب بعد')} icon="info" />
          )}
        </section>
      ) : null}

      {!data ? (
        <Pending error={round.error} retry={round.reload} />
      ) : data.rep ? (
        <section className="t-panel t-panel-b">
          <div className="t-row">
            <h2>{data.rep.name}</h2>
            {repId ? (
              <button
                type="button"
                className="t-btn t-btn-ghost t-push"
                onClick={() => setRepId('')}
              >
                {tr('رجوع')}
              </button>
            ) : null}
          </div>
          {data.stops.length ? (
            <ul className="t-list">
              {data.stops.map((s) => (
                <li key={s.customer.id} className="t-list-row t-row">
                  <span>
                    <strong>{s.customer.nameAr}</strong>
                    <span className="t-muted">
                      {' '}
                      {[s.customer.district, s.customer.city].filter(Boolean).join(' · ')}
                    </span>
                    {s.visit?.reason ? (
                      <span className="t-muted"> · {tr(NO_SALE_REASONS[s.visit.reason]!)}</span>
                    ) : null}
                    {s.visit?.note ? <span className="t-muted"> · {s.visit.note}</span> : null}
                  </span>
                  <span className="t-row t-push">
                    {s.customer.phone ? (
                      <a className="t-btn t-btn-ghost" href={`tel:${s.customer.phone}`}>
                        {tr('اتصال')}
                      </a>
                    ) : null}
                    {s.visit ? <StatusBadge status={s.visit.outcome} of={OUTCOME} /> : null}
                    {manage ? (
                      <button type="button" className="t-btn" onClick={() => setVisiting(s)}>
                        {s.visit ? tr('تعديل') : tr('تسجيل الزيارة')}
                      </button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tr('لا يوجد عملاء على خط سير هذا اليوم')} icon="info" />
          )}
        </section>
      ) : !follows ? (
        <Empty title={tr('حسابك غير مربوط بمندوب. اطلب من المشرف ربطه.')} icon="info" />
      ) : null}
      {visiting ? (
        <VisitDialog
          shop={visiting.customer}
          visit={visiting.visit}
          onClose={() => setVisiting(null)}
          onSaved={() => {
            setVisiting(null);
            round.reload();
            summary.reload();
          }}
        />
      ) : null}
    </>
  );
}
