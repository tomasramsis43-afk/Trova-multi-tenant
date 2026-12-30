'use client';

import { useEffect, useState } from 'react';
import {
  FailureAlert,
  MFG,
  qty,
  useMfgSave,
  type FloorStep,
  type ShopFloor,
} from '../../../../components/manufacturing/data';
import { Pending, useLoad } from '../../../../components/purchases/common';
import { Alert, Empty, SelectField } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { MANUFACTURING_ERRORS } from '../../../../lib/messages/manufacturing';
import { tr } from '../../../../lib/i18n';

/** Recorded time plus the running session, in whole minutes. */
const spent = (s: FloorStep, now: number) =>
  Math.floor(
    Number(s.spentMinutes) +
      (s.runningSince ? Math.max(now - Date.parse(s.runningSince), 0) / 60_000 : 0),
  );

export default function ShopFloorPage() {
  const floor = useLoad(() => api<ShopFloor>(`${MFG}/shop-floor`), '', MANUFACTURING_ERRORS);
  const { busy, failure, save } = useMfgSave();
  const [centre, setCentre] = useState('');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  const data = floor.data;

  const act = (order: string, no: number, action: 'start' | 'pause' | 'done') =>
    void save(async () => {
      await api(`${MFG}/shop-floor/orders/${order}/steps/${no}/${action}`, { method: 'POST' });
      setNow(Date.now());
      floor.reload();
    });

  const shown = (data?.orders ?? [])
    .map((o) => ({ ...o, steps: o.steps.filter((s) => !centre || s.workCentreId === centre) }))
    .filter((o) => o.steps.length);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('صالة الإنتاج')}</h1>
          <p className="t-muted">
            {tr('ابدأ خطوتك، وأوقفها عند التوقف، واضغط «تمت» عند إتمامها.')}
          </p>
        </div>
      </div>
      <FailureAlert failure={failure} />
      {floor.error && data ? <Alert tone="bad" title={floor.error} /> : null}
      {!data ? (
        <Pending error={floor.error} retry={floor.reload} />
      ) : (
        <>
          <div style={{ maxWidth: 360 }}>
            <SelectField
              label={tr('مركز العمل')}
              value={centre}
              onChange={(e) => setCentre(e.target.value)}
            >
              <option value="">{tr('كل المراكز')}</option>
              {data.centres.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectField>
          </div>
          {shown.length === 0 ? (
            <Empty title={tr('لا توجد أوامر قيد التنفيذ لها خطوات')} />
          ) : (
            shown.map((o) => (
              <section key={o.id} className="t-panel" aria-label={o.number}>
                <div className="t-panel-h">
                  <h2>{o.product}</h2>
                  <span className="t-muted t-push t-num">{`${o.number} · ${qty(o.qty)} ${o.unit}`}</span>
                </div>
                <div className="t-panel-b" style={{ display: 'grid', gap: 12 }}>
                  {o.steps.map((s) => (
                    <div key={s.no} className="t-row" style={{ flexWrap: 'wrap' }}>
                      <b>{s.name}</b>
                      <span className="t-muted t-num">
                        {tr('{a} من {b} دقيقة', { a: spent(s, now), b: qty(s.plannedMinutes) })}
                      </span>
                      {s.done ? <span className="t-badge is-ok">{tr('تمت')}</span> : null}
                      {s.runningSince ? (
                        <span className="t-badge is-info">{tr('جارية')}</span>
                      ) : null}
                      <span className="t-push t-row">
                        {s.runningSince ? (
                          <button
                            type="button"
                            className="t-btn t-btn-secondary"
                            disabled={busy}
                            onClick={() => act(o.id, s.no, 'pause')}
                          >
                            {tr('إيقاف مؤقت')}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={s.done ? 't-btn t-btn-ghost' : 't-btn t-btn-primary'}
                            disabled={busy}
                            onClick={() => act(o.id, s.no, 'start')}
                          >
                            {s.done ? tr('إعادة فتح') : tr('بدء')}
                          </button>
                        )}
                        {s.done ? null : (
                          <button
                            type="button"
                            className="t-btn t-btn-secondary"
                            disabled={busy}
                            onClick={() => act(o.id, s.no, 'done')}
                          >
                            {tr('تمت الخطوة')}
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ))
          )}
        </>
      )}
    </>
  );
}
