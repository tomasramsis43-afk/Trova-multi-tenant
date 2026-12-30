'use client';

import { useRouter } from 'next/navigation';
import { R, useLive, useRun, minutesSince } from './data';
import { Alert } from '../ui';
import { api } from '../../lib/api';
import { tr, trx } from '../../lib/i18n';

interface Request {
  id: string;
  tableName: string;
  createdAt: string;
  note: string | null;
  lines: { name: string; qty: number; note: string | null; options: string[] }[];
}

/** What guests sent from the tables' QR codes and no one has answered yet. */
export function QrRequests({ branchId, manage }: { branchId: string; manage: boolean }) {
  const router = useRouter();
  const requests = useLive(
    () => api<Request[]>(`${R}/qr-requests?branchId=${branchId}`),
    branchId ? `qr:${branchId}` : null,
    10_000,
  );
  const { busy, error, run } = useRun();
  if (!requests.data?.length && !error) return null;

  async function answer(id: string, what: 'accept' | 'reject') {
    await run(async () => {
      const res = await api<{ orderId: string } | undefined>(`${R}/qr-requests/${id}/${what}`, {
        method: 'POST',
        body: {},
      });
      if (what === 'accept' && res) router.push(`/restaurant/orders/${res.orderId}`);
    });
    void requests.reload();
  }

  return (
    <section className="t-panel" aria-label={tr('طلبات من الطاولات')}>
      <div className="t-panel-h">
        <h2>{tr('طلبات من الطاولات')}</h2>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <ul className="t-list">
        {(requests.data ?? []).map((q) => (
          <li key={q.id} className="t-list-row">
            <div className="rs-grow">
              <b>{tr('طاولة {name}', { name: q.tableName })}</b>{' '}
              <span className="t-muted">
                {trx('{age} د', {
                  age: <span className="t-num">{minutesSince(q.createdAt)}</span>,
                })}
              </span>
              {q.lines.map((l, i) => (
                <div key={i}>
                  <span className="t-num">{l.qty}×</span> {l.name}
                  {l.options.length ? ` (${l.options.join(tr('، '))})` : ''}
                </div>
              ))}
              {q.note ? (
                <div className="t-muted">{tr('ملاحظة: {note}', { note: q.note })}</div>
              ) : null}
            </div>
            {manage ? (
              <>
                <button
                  type="button"
                  className="t-btn t-btn-primary"
                  disabled={busy}
                  onClick={() => void answer(q.id, 'accept')}
                >
                  {tr('قبول')}
                </button>
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  disabled={busy}
                  onClick={() => void answer(q.id, 'reject')}
                >
                  {tr('رفض')}
                </button>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
