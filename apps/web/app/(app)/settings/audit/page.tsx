'use client';

import { Fragment, useCallback, useEffect, useState } from 'react';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDateTime } from '../../../../lib/format';
import { AUDIT_ACTION } from '../../../../lib/labels';
import { useSession } from '../../../../lib/session';
import type { AuditRow } from '../../../../lib/types';
import { tr } from '../../../../lib/i18n';

interface Page {
  items: AuditRow[];
  nextCursor: string | null;
}

export default function AuditPage() {
  const { access } = useSession();
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [action, setAction] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useCallback(
    (after: string | null) => {
      const q = new URLSearchParams({ limit: '50' });
      if (action.trim()) q.set('action', action.trim());
      if (from) q.set('from', new Date(`${from}T00:00:00`).toISOString());
      if (to) q.set('to', new Date(`${to}T23:59:59.999`).toISOString());
      if (after) q.set('cursor', after);
      return api<Page>(`/v1/audit-log?${q}`);
    },
    [action, from, to],
  );

  useEffect(() => {
    let stop = false;
    setRows(null);
    query(null)
      .then((p) => {
        if (stop) return;
        setRows(p.items);
        setCursor(p.nextCursor);
        setError(null);
      })
      .catch((err) => !stop && setError(messageFor(err)));
    return () => {
      stop = true;
    };
  }, [query, access.companyId]);

  async function more() {
    if (!cursor) return;
    setBusy(true);
    try {
      const p = await query(cursor);
      setRows((r) => [...(r ?? []), ...p.items]);
      setCursor(p.nextCursor);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="t-ph">
        <h1>{tr('سجل التدقيق')}</h1>
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <input
            className="t-input"
            style={{ maxWidth: 240 }}
            dir="ltr"
            placeholder={tr('الإجراء، مثل journal.post')}
            aria-label={tr('الإجراء')}
            value={action}
            onChange={(e) => setAction(e.target.value)}
          />
          <div className="t-row t-push">
            <input
              type="date"
              className="t-input"
              aria-label={tr('من تاريخ')}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <input
              type="date"
              className="t-input"
              aria-label={tr('إلى تاريخ')}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        {!rows ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty title={tr('لا توجد سجلات')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الوقت')}</th>
                  <th>{tr('المستخدم')}</th>
                  <th>{tr('الإجراء')}</th>
                  <th>{tr('الكيان')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr>
                      <td className="t-num">{formatDateTime(r.at)}</td>
                      <td dir="ltr" style={{ textAlign: 'start' }}>
                        {r.actorEmail ?? tr('النظام')}
                      </td>
                      <td>
                        {tr(AUDIT_ACTION[r.action] ?? r.action)}
                        {AUDIT_ACTION[r.action] ? (
                          <span className="t-sub" dir="ltr" style={{ textAlign: 'start' }}>
                            {r.action}
                          </span>
                        ) : null}
                      </td>
                      <td dir="ltr" style={{ textAlign: 'start' }}>
                        {r.entity}
                      </td>
                      <td>
                        {r.before || r.after ? (
                          <button
                            type="button"
                            className="t-btn t-btn-ghost t-btn-sm"
                            aria-expanded={open === r.id}
                            onClick={() => setOpen(open === r.id ? null : r.id)}
                          >
                            {tr('التفاصيل')}
                          </button>
                        ) : null}
                      </td>
                    </tr>
                    {open === r.id ? (
                      <tr>
                        <td colSpan={5}>
                          <pre
                            dir="ltr"
                            style={{
                              margin: 0,
                              whiteSpace: 'pre-wrap',
                              fontSize: 12,
                              textAlign: 'start',
                            }}
                          >
                            {JSON.stringify({ before: r.before, after: r.after }, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {cursor ? (
          <div className="t-panel-f">
            <button type="button" className="t-btn t-btn-secondary" onClick={more} disabled={busy}>
              {tr('عرض المزيد')}
            </button>
          </div>
        ) : null}
      </section>
    </>
  );
}
