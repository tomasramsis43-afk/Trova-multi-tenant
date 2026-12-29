'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { Attachments } from '../attachments/attachments';
import { errorText } from '../purchases/common';
import { Alert } from '../ui';
import { CLN, KIND, useClinicAccess, type OrderResult } from './data';
import { ResultBadges, ResultTable } from './result-table';

/** One order and what came back, for whoever reads the medical file. */
export function OrderResultView({
  order: o,
  onChanged,
  onPrint,
}: {
  order: OrderResult;
  onChanged: () => void;
  onPrint: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const [files, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAttach = writable && may('lab.manage');

  async function seen() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/orders/${o.id}/critical-seen`, { method: 'POST' });
      onChanged();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    setBusy(false);
  }

  return (
    <div>
      <p>
        <b>{o.name}</b>{' '}
        <span className="t-muted">
          {tr(KIND[o.kind])} · {formatDate(o.requestedAt)}
        </span>{' '}
        <ResultBadges order={o} />
        {o.status === 'requested' ? (
          <span className="t-badge is-warn">{tr('بانتظار النتيجة')}</span>
        ) : null}
        {o.status === 'requested' && o.sampleNo !== null ? (
          <span className="t-muted"> {tr('عينة رقم {n}', { n: o.sampleNo })}</span>
        ) : null}
      </p>
      {error ? <Alert tone="bad" title={error} /> : null}
      <ResultTable lines={o.lines} />
      {o.result ? <div style={{ whiteSpace: 'pre-wrap' }}>{o.result}</div> : null}
      <div className="t-row" style={{ flexWrap: 'wrap' }}>
        {o.critical && !o.criticalSeenAt && writable ? (
          <button
            type="button"
            className="t-btn t-btn-secondary t-btn-sm"
            disabled={busy}
            onClick={() => void seen()}
          >
            {tr('الإقرار بالاطلاع على القيمة الحرجة')}
          </button>
        ) : null}
        {o.critical && o.criticalSeenAt ? (
          <span className="t-muted">
            {tr('تم الاطلاع على القيمة الحرجة في {date}', { date: formatDate(o.criticalSeenAt) })}
          </span>
        ) : null}
        {o.verifiedAt ? (
          <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={onPrint}>
            {tr('طباعة التقرير')}
          </button>
        ) : null}
        {o.attachments || canAttach ? (
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            aria-expanded={files}
            onClick={() => setFiles(!files)}
          >
            {tr('المرفقات ({n})', { n: o.attachments })}
          </button>
        ) : null}
      </div>
      {files ? (
        <Attachments
          kind="clinic-orders"
          id={o.id}
          canWrite={canAttach}
          canDelete={canAttach && (!o.verifiedAt || may('lab.verify'))}
        />
      ) : null}
    </div>
  );
}
