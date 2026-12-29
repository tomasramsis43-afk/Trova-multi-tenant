'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate, formatDateTime } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { MED_ROUTE } from '../../lib/labels';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Pending, useLoad } from '../purchases/common';
import { Alert, Dialog } from '../ui';
import { clock, CLN, type MedOrderRow } from './data';
import { GiveSupply } from './give-supply';
import { MedOrderDialog } from './med-order-dialog';
import { ReasonDialog, useSend } from './stay-common';
import { ScheduleText } from './stay-mar';

/** The doctor's medication orders of one stay, the running ones first. */
export function MedOrdersPanel({
  id,
  allergies,
  canOrder,
  canSupply,
  onChanged,
}: {
  id: string;
  allergies: string | null;
  canOrder: boolean;
  canSupply: boolean;
  onChanged: () => void;
}) {
  const list = useLoad(
    () => api<MedOrderRow[]>(`${CLN}/admissions/${id}/med-orders`),
    id,
    CLINIC_ERRORS,
  );
  const [editing, setEditing] = useState<MedOrderRow | 'new' | null>(null);
  const [stopping, setStopping] = useState<string | null>(null);
  const [giving, setGiving] = useState<MedOrderRow | null>(null);
  const supply = useSend();
  const done = () => {
    setEditing(null);
    setStopping(null);
    list.reload();
    onChanged();
  };
  const rows = list.data
    ? [...list.data].sort((a, b) => Number(!!a.stoppedAt) - Number(!!b.stoppedAt))
    : null;
  return (
    <section className="t-panel" aria-labelledby="h-meds">
      <div className="t-panel-h">
        <h2 id="h-meds">{tr('أوامر الأدوية')}</h2>
        {canOrder ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-push"
            onClick={() => setEditing('new')}
          >
            {tr('أمر دواء جديد')}
          </button>
        ) : null}
      </div>
      <div className="t-panel-b">
        {!rows ? (
          <Pending error={list.error} retry={list.reload} />
        ) : rows.length ? (
          <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 16 }}>
            {rows.map((o) => (
              <li key={o.id}>
                <div className="t-row" style={{ flexWrap: 'wrap' }}>
                  <b>{o.drug}</b>
                  <bdi>{o.dose}</bdi>
                  <span>{tr(MED_ROUTE[o.route])}</span>
                  {o.stoppedAt ? (
                    <span className="t-badge is-bad">{tr('موقوف')}</span>
                  ) : o.ended ? (
                    <span className="t-badge">{tr('انتهت مدته')}</span>
                  ) : (
                    <span className="t-badge is-ok">{tr('سارٍ')}</span>
                  )}
                </div>
                <div className="t-muted">
                  <ScheduleText order={o} />
                  {o.instructions ? <> · {o.instructions}</> : null}
                </div>
                <div className="t-muted">
                  {o.by} · <bdi>{formatDateTime(o.createdAt)}</bdi>
                  {o.nextLocal && !o.ended ? (
                    <>
                      {' '}
                      · {tr('الجرعة التالية')}: <bdi>{formatDate(o.nextLocal.date)}</bdi>{' '}
                      <bdi>{clock(o.nextLocal.minute)}</bdi>
                    </>
                  ) : null}
                </div>
                {o.stoppedAt ? (
                  <div className="t-muted">
                    {tr('أوقفه {name}: {reason}', { name: o.stoppedBy!, reason: o.stopReason! })} ·{' '}
                    <bdi>{formatDateTime(o.stoppedAt)}</bdi>
                  </div>
                ) : (
                  <div className="t-row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                    {canOrder ? (
                      <>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setEditing(o)}
                        >
                          {tr('تعديل')}
                        </button>
                        <button
                          type="button"
                          className="t-btn t-btn-ghost t-btn-sm"
                          onClick={() => setStopping(o.id)}
                        >
                          {tr('إيقاف')}
                        </button>
                      </>
                    ) : null}
                    {canSupply && o.itemId ? (
                      <button
                        type="button"
                        className="t-btn t-btn-ghost t-btn-sm"
                        onClick={() => setGiving(o)}
                      >
                        {tr('صرف من المخزون')}
                      </button>
                    ) : null}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لا توجد أوامر أدوية')}</p>
        )}
      </div>
      {editing ? (
        <MedOrderDialog
          admissionId={id}
          allergies={allergies}
          replacing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={done}
        />
      ) : null}
      {stopping ? (
        <ReasonDialog
          title={tr('إيقاف أمر الدواء')}
          label={tr('سبب الإيقاف')}
          path={`med-orders/${stopping}/stop`}
          onClose={() => setStopping(null)}
          onSaved={done}
        />
      ) : null}
      {giving ? (
        <Dialog
          wide
          title={`${tr('صرف من المخزون')} · ${giving.drug}`}
          onClose={() => setGiving(null)}
          footer={
            <button type="button" className="t-btn t-btn-ghost" onClick={() => setGiving(null)}>
              {tr('إغلاق')}
            </button>
          }
        >
          {supply.error ? <Alert tone="bad" title={supply.error} /> : null}
          <GiveSupply
            id={id}
            busy={supply.busy}
            send={supply.run}
            from={{
              medOrderId: giving.id,
              itemId: giving.itemId!,
              itemName: giving.itemName ?? '',
            }}
            onGiven={() => {
              setGiving(null);
              onChanged();
            }}
          />
        </Dialog>
      ) : null}
    </section>
  );
}
