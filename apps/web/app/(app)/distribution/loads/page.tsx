'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import {
  DIST,
  LOAD_STATUS,
  useDistributionAccess,
  useReps,
  type Load,
  type VanStock,
} from '../../../../components/distribution/data';
import { Pending, StatusBadge, useLoad } from '../../../../components/purchases/common';
import { Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { formatDateTime } from '../../../../lib/format';
import { tr } from '../../../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../../../lib/messages/distribution';

const RequestDialog = dynamic(
  () => import('../../../../components/distribution/load-dialogs').then((m) => m.RequestDialog),
  { ssr: false },
);
const MoveDialog = dynamic(
  () => import('../../../../components/distribution/load-dialogs').then((m) => m.MoveDialog),
  { ssr: false },
);

export default function LoadsPage() {
  const { may, writable } = useDistributionAccess();
  const loader = may('load.manage') && writable;
  const sees = may('load.manage') || may('visits.view');
  const rep = may('route.work') && writable;
  const [repId, setRepId] = useState('');
  const reps = useReps();
  const vanLoad = useLoad(
    async () => ({
      asked: repId,
      data: await api<VanStock>(`${DIST}/van${repId ? `?repId=${repId}` : ''}`),
    }),
    repId,
    DISTRIBUTION_ERRORS,
  );
  // Never another rep's van while the chosen one is still loading.
  const van = { data: vanLoad.data?.asked === repId ? vanLoad.data.data : null };
  const loads = useLoad(
    () => api<Load[]>(`${DIST}/loads${repId ? `?repId=${repId}` : ''}`),
    repId,
    DISTRIBUTION_ERRORS,
  );
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState<{
    rep: { id: string; name: string };
    direction: 'load' | 'unload' | 'swap';
    request?: Load;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chosen = reps.data?.find((r) => r.id === (repId || van.data?.repId));

  function done() {
    setAsking(false);
    setMoving(null);
    loads.reload();
    vanLoad.reload();
  }

  async function reject(id: string) {
    setError(null);
    try {
      await api(`${DIST}/loads/${id}/reject`, { method: 'POST' });
      loads.reload();
    } catch {
      setError(tr('تعذر الرفض. حدّث الصفحة وحاول مرة أخرى.'));
    }
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('تحميل السيارات')}</h1>
        {rep && van.data?.repId && !repId ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setAsking(true)}>
              {tr('طلب تحميل')}
            </button>
          </div>
        ) : null}
      </div>
      {sees && reps.data?.length ? (
        <SelectField label={tr('المندوب')} value={repId} onChange={(e) => setRepId(e.target.value)}>
          <option value="">{tr('كل المناديب')}</option>
          {reps.data.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}

      {!loads.data ? (
        <Pending error={loads.error} retry={loads.reload} />
      ) : (
        <section className="t-panel">
          <h2>{tr('طلبات التحميل')}</h2>
          {loads.data.length ? (
            <ul className="t-list">
              {loads.data.map((l) => (
                <li key={l.id} className="t-list-row t-row">
                  <span>
                    <strong>{l.rep.name}</strong>
                    <span className="t-muted"> {formatDateTime(l.createdAt)}</span>
                    <br />
                    {l.lines.map((x) => `${x.name} × ${x.qtyLoaded ?? x.qty}`).join(' · ')}
                  </span>
                  <span className="t-row t-push">
                    <StatusBadge status={l.status} of={LOAD_STATUS} />
                    {loader && l.status === 'requested' ? (
                      <>
                        <button
                          type="button"
                          className="t-btn t-btn-primary"
                          onClick={() => setMoving({ rep: l.rep, direction: 'load', request: l })}
                        >
                          {tr('تحميل', undefined, 'vehicle')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost"
                          onClick={() => void reject(l.id)}
                        >
                          {tr('رفض')}
                        </button>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tr('لا توجد طلبات')} icon="info" />
          )}
        </section>
      )}

      {van.data?.repId ? (
        <section className="t-panel">
          <div className="t-row">
            <h2>{chosen ? tr('على سيارة {name}', { name: chosen.name }) : tr('على سيارتك')}</h2>
            {loader && chosen ? (
              <span className="t-row t-push">
                <button
                  type="button"
                  className="t-btn"
                  onClick={() => setMoving({ rep: chosen, direction: 'load' })}
                >
                  {tr('تحميل مباشر')}
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  onClick={() => setMoving({ rep: chosen, direction: 'unload' })}
                >
                  {tr('استرجاع للمستودع')}
                </button>
                {(reps.data?.length ?? 0) > 1 ? (
                  <button
                    type="button"
                    className="t-btn t-btn-ghost"
                    onClick={() => setMoving({ rep: chosen, direction: 'swap' })}
                  >
                    {tr('تحويل لسيارة أخرى')}
                  </button>
                ) : null}
              </span>
            ) : null}
          </div>
          {van.data.items.length ? (
            <ul className="t-list">
              {van.data.items.map((i) => (
                <li key={i.itemId} className="t-list-row t-row">
                  <span>{i.name}</span>
                  <span className="t-push">
                    {i.qty} <span className="t-muted">{i.unit}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={tr('السيارة فارغة.')} icon="info" />
          )}
        </section>
      ) : null}

      {asking ? <RequestDialog onClose={() => setAsking(false)} onSaved={done} /> : null}
      {moving ? (
        <MoveDialog
          rep={moving.rep}
          request={moving.request}
          direction={moving.direction}
          held={moving.direction === 'load' ? undefined : van.data?.items}
          others={reps.data?.filter((r) => r.isActive && r.id !== moving.rep.id)}
          vanWarehouseId={van.data?.warehouseId}
          onClose={() => setMoving(null)}
          onSaved={done}
        />
      ) : null}
    </>
  );
}
