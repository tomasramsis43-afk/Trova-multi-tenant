'use client';

import { useState } from 'react';
import { Denied, usePanel } from '../../../components/platform/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { formatDateTime } from '../../../lib/format';

interface Queue {
  queue: string;
  dead: number;
  waiting: number;
  late: number;
  oldestLate: string | null;
}

interface DeadJob {
  id: string;
  queue: string;
  companyName: string | null;
  attempts: number;
  failedAt: string;
}

export default function PlatformHealthPage() {
  const health = usePanel<Queue[]>('/v1/platform/health');
  const dead = usePanel<DeadJob[]>('/v1/platform/jobs/dead');
  const [failed, setFailed] = useState<string | null>(null);
  async function retry(id: string) {
    setFailed(null);
    try {
      await api(`/v1/platform/jobs/${id}/retry`, { method: 'POST' });
    } catch (err) {
      setFailed(messageFor(err));
    }
    await Promise.all([health.reload(), dead.reload()]);
  }
  if (health.denied) return <Denied />;
  const rows = health.data;
  const trouble = rows?.some((r) => r.dead > 0 || r.late > 0);
  return (
    <main className="t-page">
      <div className="t-ph">
        <div>
          <h1>صحة النظام</h1>
          <p>
            المهام التي تعمل في الخلفية: البريد والفوترة الإلكترونية وغيرها. تفاصيل الأخطاء في
            Sentry.
          </p>
        </div>
        <div className="t-row t-push">
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => void health.reload()}
          >
            تحديث
          </button>
        </div>
      </div>
      {health.error ? <Alert tone="bad" title={health.error} /> : null}
      {trouble ? <Alert tone="warn" title="توجد مهام فشلت أو تأخرت أكثر من 15 دقيقة." /> : null}
      <section className="t-panel">
        {!rows ? (
          health.error ? null : (
            <Loading />
          )
        ) : rows.length === 0 ? (
          <Empty title="لا توجد مهام معلقة أو فاشلة" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الطابور</th>
                  <th className="n">فشلت نهائيًا</th>
                  <th className="n">منتظرة</th>
                  <th className="n">متأخرة</th>
                  <th>أقدم متأخرة</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.queue}>
                    <td dir="ltr" style={{ textAlign: 'start' }}>
                      {r.queue}
                    </td>
                    <td className="n t-num">{r.dead}</td>
                    <td className="n t-num">{r.waiting}</td>
                    <td className="n t-num">{r.late}</td>
                    <td>{r.oldestLate ? formatDateTime(r.oldestLate) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {failed ? <Alert tone="bad" title={failed} /> : null}
      {dead.data?.length ? (
        <section className="t-panel" aria-label="مهام فشلت">
          <div className="t-panel-h">
            <b>مهام فشلت</b>
          </div>
          <ul className="t-list">
            {dead.data.map((j) => (
              <li key={j.id} className="t-list-row">
                <div style={{ flex: 1 }}>
                  <bdi>{j.queue}</bdi> · {j.companyName ?? 'المنصة'}
                  <span className="t-sub">
                    {j.attempts} محاولات · {formatDateTime(j.failedAt)}
                  </span>
                </div>
                <button
                  type="button"
                  className="t-btn t-btn-secondary t-btn-sm"
                  onClick={() => void retry(j.id)}
                >
                  إعادة المحاولة
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}
