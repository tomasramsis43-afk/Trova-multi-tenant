'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Pending, useLoad } from '../purchases/common';
import { Empty } from '../ui';
import { CLN, type OrderResult } from './data';
import { OrderResultView } from './order-result';
import { ReportDialog } from './report-dialog';

/** The patient's lab and imaging orders across visits. */
export function PatientResults({ patientId }: { patientId: string }) {
  const orders = useLoad(
    () => api<OrderResult[]>(`${CLN}/patients/${patientId}/orders`),
    patientId,
    CLINIC_ERRORS,
  );
  const [report, setReport] = useState<string | null>(null);
  return (
    <section className="t-panel" aria-labelledby="h-results">
      <div className="t-panel-h">
        <h2 id="h-results">{tr('نتائج المختبر والأشعة')}</h2>
      </div>
      {!orders.data ? (
        <Pending error={orders.error} retry={orders.reload} />
      ) : orders.data.length ? (
        <div className="t-panel-b">
          {orders.data.map((o) => (
            <OrderResultView
              key={o.id}
              order={o}
              onChanged={orders.reload}
              onPrint={() => setReport(o.id)}
            />
          ))}
        </div>
      ) : (
        <Empty title={tr('لا توجد طلبات')} icon="info" />
      )}
      {report ? <ReportDialog orderId={report} onClose={() => setReport(null)} /> : null}
    </section>
  );
}
