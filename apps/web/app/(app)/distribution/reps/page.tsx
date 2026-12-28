'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { useDistributionAccess, useReps, type Rep } from '../../../../components/distribution/data';
import { Pending } from '../../../../components/purchases/common';
import { Empty } from '../../../../components/ui';
import { tr } from '../../../../lib/i18n';

const RepDialog = dynamic(
  () => import('../../../../components/distribution/rep-dialog').then((m) => m.RepDialog),
  { ssr: false },
);

export default function RepsPage() {
  const { may, writable } = useDistributionAccess();
  const manage = may('setup.manage') && writable;
  const reps = useReps();
  const [open, setOpen] = useState<Rep | 'new' | null>(null);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('المناديب')}</h1>
        {manage ? (
          <div className="t-row t-push">
            <button type="button" className="t-btn t-btn-primary" onClick={() => setOpen('new')}>
              {tr('مندوب جديد')}
            </button>
          </div>
        ) : null}
      </div>
      {!reps.data ? (
        <Pending error={reps.error} retry={reps.reload} />
      ) : (
        <section className="t-panel">
          {reps.data.length ? (
            <div className="t-tablewrap">
              <table className="t-table t-cardlist">
                <thead>
                  <tr>
                    <th>{tr('المندوب')}</th>
                    <th>{tr('مستودع السيارة')}</th>
                    <th>{tr('حسابه')}</th>
                    <th>{tr('الحالة')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {reps.data.map((r) => (
                    <tr key={r.id}>
                      <td data-label={tr('المندوب')} className="c-title">
                        {r.name}
                        <span className="t-muted"> {r.vehiclePlate ?? ''}</span>
                      </td>
                      <td data-label={tr('مستودع السيارة')}>{r.van?.code ?? ''}</td>
                      <td data-label={tr('حسابه')}>{r.login ?? tr('بدون حساب')}</td>
                      <td data-label={tr('الحالة')}>
                        <span className={`t-badge ${r.isActive ? 'is-ok' : 'is-bad'}`}>
                          {r.isActive ? tr('يعمل') : tr('موقوف')}
                        </span>
                      </td>
                      <td>
                        {manage ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost"
                            onClick={() => setOpen(r)}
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
            <Empty title={tr('لا يوجد مناديب بعد')} icon="info" />
          )}
        </section>
      )}
      {open ? (
        <RepDialog
          rep={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={() => {
            setOpen(null);
            reps.reload();
          }}
        />
      ) : null}
    </>
  );
}
