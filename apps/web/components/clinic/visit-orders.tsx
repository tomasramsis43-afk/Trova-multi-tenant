'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { errorText, Pending, useLoad } from '../purchases/common';
import { Alert, SelectField } from '../ui';
import { CLN, type ClinicTest, type OrderResult } from './data';
import { OrderResultView } from './order-result';
import { tr } from '../../lib/i18n';

/** What the doctor asked the lab and imaging for at this visit, and what came back. */
export function VisitOrders({
  appointmentId,
  canWrite,
  onPrint,
}: {
  appointmentId: string;
  canWrite: boolean;
  /** Opens a verified report; the page decides what is on paper. */
  onPrint: (orderId: string) => void;
}) {
  const orders = useLoad(
    () => api<OrderResult[]>(`${CLN}/appointments/${appointmentId}/orders`),
    appointmentId,
    CLINIC_ERRORS,
  );
  const tests = useLoad(() => api<ClinicTest[]>(`${CLN}/tests`), '', CLINIC_ERRORS);
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(path: string, body: object) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/${path}`, { method: 'POST', body });
      setPicked('');
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    orders.reload();
    setBusy(false);
  }

  const active = tests.data?.filter((t) => t.isActive && t.kind !== 'service') ?? [];
  return (
    <section className="t-panel" aria-labelledby="h-orders">
      <div className="t-panel-h">
        <h2 id="h-orders">{tr('التحاليل والأشعة')}</h2>
      </div>
      <div className="t-panel-b">
        {error ? <Alert tone="bad" title={error} /> : null}
        {!orders.data ? (
          <Pending error={orders.error} retry={orders.reload} />
        ) : orders.data.length ? (
          <ul>
            {orders.data.map((o) => (
              <li key={o.id}>
                <OrderResultView
                  order={o}
                  onChanged={orders.reload}
                  onPrint={() => onPrint(o.id)}
                />
                {o.status === 'requested' && canWrite ? (
                  <button
                    type="button"
                    className="t-linkbtn"
                    disabled={busy}
                    onClick={() => void send(`orders/${o.id}/cancel`, {})}
                  >
                    {tr('إلغاء الطلب')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-muted">{tr('لا توجد طلبات')}</p>
        )}
        {canWrite && active.length ? (
          <div className="t-row" style={{ alignItems: 'end' }}>
            <SelectField
              label={tr('اطلب فحصًا')}
              value={picked}
              onChange={(e) => setPicked(e.target.value)}
            >
              <option value="">{tr('اختر')}</option>
              {active.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </SelectField>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !picked}
              onClick={() =>
                void send(`appointments/${appointmentId}/orders`, { testIds: [picked] })
              }
            >
              {tr('طلب')}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
