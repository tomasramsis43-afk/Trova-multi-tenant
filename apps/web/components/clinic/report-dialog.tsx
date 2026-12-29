'use client';

import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Pending, useLoad } from '../purchases/common';
import { Dialog } from '../ui';
import { CLN, type OrderDetail } from './data';
import { LabReportPaper } from './lab-paper';
import { ResultTable } from './result-table';

/** Shows a verified result and prints it on A4. While open, it is what the browser prints. */
export function ReportDialog({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const order = useLoad(() => api<OrderDetail>(`${CLN}/orders/${orderId}`), orderId, CLINIC_ERRORS);
  const o = order.data;
  return (
    <Dialog
      wide
      title={o ? `${o.name} · ${o.patient.name}` : tr('تقرير النتيجة')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!o?.verifiedAt}
            onClick={() => window.print()}
          >
            {tr('طباعة التقرير')}
          </button>
        </>
      }
    >
      {!o ? (
        <Pending error={order.error} retry={order.reload} />
      ) : (
        <>
          <ResultTable lines={o.lines} />
          {o.result ? <p style={{ whiteSpace: 'pre-wrap' }}>{o.result}</p> : null}
          {o.verifiedAt ? <LabReportPaper order={o} /> : null}
        </>
      )}
    </Dialog>
  );
}
