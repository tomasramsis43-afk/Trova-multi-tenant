'use client';

import { compare } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { errorText, useLoad } from '../purchases/common';
import { Alert } from '../ui';
import { DIST, useDistributionAccess } from './data';

interface Refused {
  id: string;
  rep: { name: string };
  kind: 'sale' | 'collect' | 'return' | 'visit';
  errorCode: string | null;
  occurredAt: string;
  customer: string;
  total: string | null;
  paid: string | null;
  lines: {
    name: string;
    qty: string;
    unitPrice: string;
    current: string | null;
    discount: string;
    offered: string;
  }[];
}

const KIND = { sale: 'بيع', collect: 'تحصيل', return: 'مرتجع', visit: 'زيارة' };

/** What reps did on their phones that the server could not accept. */
export function RefusedOps() {
  const { may, writable } = useDistributionAccess();
  const manage = may('setup.manage') && writable;
  const list = useLoad(() => api<Refused[]>(`${DIST}/ops`), '', DISTRIBUTION_ERRORS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(id: string, action: 'retry' | 'void') {
    setBusy(true);
    setError(null);
    try {
      await api(`${DIST}/ops/${id}/${action}`, { method: 'POST' });
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
    }
    setBusy(false);
    list.reload();
  }

  if (!list.data?.length) return null;
  return (
    <section className="t-panel t-panel-b">
      <h2>{tr('عمليات من الجوال تحتاج إلى مراجعة')}</h2>
      {error ? <Alert tone="bad" title={error} /> : null}
      <ul className="t-list">
        {list.data.map((r) => (
          <li key={r.id} className="t-list-row t-row">
            <span>
              <strong>
                {tr(KIND[r.kind])} · {r.customer}
              </strong>
              <span className="t-muted">
                {' '}
                {r.rep.name} · {r.occurredAt.slice(0, 10)}
                {r.total ? ` · ${r.total}` : ''}
                {r.paid && r.paid !== '0' ? ` · ${tr('مدفوع')} ${r.paid}` : ''}
              </span>
              <span className="t-muted">
                {' '}
                {tr(DISTRIBUTION_ERRORS[r.errorCode ?? ''] ?? 'لم تُقبل العملية.')}
              </span>
              {r.lines.map((l, i) => (
                <span key={i} className="t-muted" style={{ display: 'block' }}>
                  {l.name}: {l.qty} × {l.unitPrice}
                  {l.discount !== '0' || l.offered !== '0'
                    ? ` · ${tr('خصم')} ${l.discount}${
                        compare(l.discount, l.offered) === 0
                          ? ''
                          : ` (${tr('العرض وقتها')} ${l.offered})`
                      }`
                    : ''}
                  {l.current !== null && l.current !== l.unitPrice
                    ? ` (${tr('السعر الحالي')} ${l.current})`
                    : ''}
                </span>
              ))}
            </span>
            {manage ? (
              <span className="t-row t-push">
                {r.errorCode !== 'APPROVAL_REQUIRED' ? (
                  <button
                    type="button"
                    className="t-btn"
                    disabled={busy}
                    onClick={() => void decide(r.id, 'retry')}
                  >
                    {tr('تسجيلها كما هي')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  disabled={busy}
                  onClick={() => void decide(r.id, 'void')}
                >
                  {tr('استبعاد', undefined, 'operation')}
                </button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
