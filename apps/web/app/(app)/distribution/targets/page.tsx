'use client';

import dynamic from 'next/dynamic';
import { useState } from 'react';
import { DIST, useDistributionAccess } from '../../../../components/distribution/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Empty, Field } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { tr } from '../../../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../../../lib/messages/distribution';
import type { RepTarget } from '../../../../components/distribution/target-dialog';

const TargetDialog = dynamic(
  () => import('../../../../components/distribution/target-dialog').then((m) => m.TargetDialog),
  { ssr: false },
);

export default function TargetsPage() {
  const { may, writable } = useDistributionAccess();
  const manage = may('setup.manage') && writable;
  const [month, setMonth] = useState('');
  const load = useLoad(
    () =>
      api<{ month: string; reps: RepTarget[] }>(`${DIST}/targets${month ? `?month=${month}` : ''}`),
    month,
    DISTRIBUTION_ERRORS,
  );
  const [editing, setEditing] = useState<RepTarget | null>(null);

  return (
    <>
      <div className="t-ph">
        <h1>{tr('أهداف المناديب')}</h1>
      </div>
      <p className="t-muted">{tr('الهدف شهري ويتكرر كل شهر. هدف المبيعات في العمولات.')}</p>
      {!load.data ? (
        <Pending error={load.error} retry={load.reload} />
      ) : (
        <>
          <Field
            label={tr('الشهر')}
            type="month"
            value={month || load.data.month}
            onChange={(e) => setMonth(e.target.value)}
          />
          {load.data.reps.length ? (
            <section className="t-panel">
              <ul className="t-list">
                {load.data.reps.map((r) => (
                  <li key={r.id} className="t-list-row t-row">
                    <span>
                      <strong>{r.name}</strong>
                      <br />
                      {tr('الزيارات')}: {r.visits.done}
                      {r.visits.target ? ` / ${r.visits.target}` : ''}
                      {r.items.map((i) => (
                        <span key={i.itemId} style={{ display: 'block' }}>
                          {i.name}: {i.sold} / {i.target} {i.unit}
                        </span>
                      ))}
                    </span>
                    {manage ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-push"
                        onClick={() => setEditing(r)}
                      >
                        {tr('تعديل الهدف')}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <Empty title={tr('لا يوجد مناديب بعد')} icon="info" />
          )}
        </>
      )}
      {editing ? (
        <TargetDialog
          rep={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load.reload();
          }}
        />
      ) : null}
    </>
  );
}
