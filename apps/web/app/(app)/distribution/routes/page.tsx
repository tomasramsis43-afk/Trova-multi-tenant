'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import {
  DIST,
  useDistributionAccess,
  WEEKDAYS,
  type RouteRow,
} from '../../../../components/distribution/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../../../lib/messages/distribution';

const RouteDialog = dynamic(
  () => import('../../../../components/distribution/route-dialog').then((m) => m.RouteDialog),
  { ssr: false },
);

export default function RoutesPage() {
  const { may, writable } = useDistributionAccess();
  const manage = may('setup.manage') && writable;
  const routes = useLoad(() => api<RouteRow[]>(`${DIST}/routes`), '', DISTRIBUTION_ERRORS);
  const [open, setOpen] = useState<string | 'new' | null>(null);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('خطوط السير')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('خط سير جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {!routes.data ? (
        <Pending error={routes.error} retry={routes.reload} />
      ) : (
        <section className="t-panel">
          {routes.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('الخط')}</th>
                    <th>{tr('المندوب')}</th>
                    <th>{tr('الأيام')}</th>
                    <th>{tr('العملاء')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {routes.data.map((r) => (
                    <tr key={r.id}>
                      <td data-label={tr('الخط')} className="c-title">
                        {r.name}
                        {r.isActive ? null : <span className="t-badge is-bad">{tr('موقوف')}</span>}
                      </td>
                      <td data-label={tr('المندوب')}>{r.rep.name}</td>
                      <td data-label={tr('الأيام')}>
                        {r.weekdays.map((d) => tr(WEEKDAYS[d]!)).join(' · ')}
                      </td>
                      <td data-label={tr('العملاء')}>{r.stops}</td>
                      <td>
                        {manage ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setOpen(r.id)}
                          >
                            {tr('تعديل')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title={tr('لا توجد خطوط سير بعد')} icon="info" />
          )}
        </section>
      )}
      {open ? (
        <RouteDialog
          id={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            routes.reload();
          }}
        />
      ) : null}
    </>
  );
}
