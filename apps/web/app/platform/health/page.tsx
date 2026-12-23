'use client';

import { Denied, usePanel } from '../../../components/platform/common';
import { Alert, Empty, Loading } from '../../../components/ui';
import { formatDateTime } from '../../../lib/format';

interface Queue {
  queue: string;
  dead: number;
  waiting: number;
  late: number;
  oldestLate: string | null;
}

export default function PlatformHealthPage() {
  const health = usePanel<Queue[]>('/v1/platform/health');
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
    </main>
  );
}
