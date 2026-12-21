'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { ENTRY_STATUS, SOURCE_TYPE } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { JournalRow } from '../../../../lib/types';

type Filter = '' | JournalRow['status'];

export default function JournalPage() {
  const { access } = useSession();
  const [status, setStatus] = useState<Filter>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<JournalRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ limit: '100' });
    if (status) q.set('status', status);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    try {
      setRows(await api<JournalRow[]>(`/v1/accounting/journal?${q}`));
      setError(null);
    } catch (err) {
      setError(messageFor(err));
    }
  }, [status, from, to]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>قيود اليومية</h1>
          <p className="t-muted">{rows ? `${rows.length} قيدًا` : ' '}</p>
        </div>
        {can(access, 'accounting.journal.create') ? (
          <div className="t-row t-push">
            <Link href="/accounting/journal/new" className="t-btn t-btn-primary">
              قيد جديد
            </Link>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label="الحالة">
            {(
              [
                ['', 'الكل'],
                ['draft', 'مسودات'],
                ['posted', 'مرحّلة'],
                ['reversed', 'معكوسة'],
              ] as [Filter, string][]
            ).map(([value, text]) => (
              <button
                key={value || 'all'}
                type="button"
                aria-pressed={status === value}
                onClick={() => setStatus(value)}
              >
                {text}
              </button>
            ))}
          </div>
          <div className="t-row t-push">
            <label className="t-sr" htmlFor="jf">
              من تاريخ
            </label>
            <input
              id="jf"
              type="date"
              className="t-input"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              aria-label="من تاريخ"
            />
            <input
              type="date"
              className="t-input"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              aria-label="إلى تاريخ"
            />
          </div>
        </div>
        {!rows ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty title="لا توجد قيود" icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>الرقم</th>
                  <th>التاريخ</th>
                  <th>البيان</th>
                  <th>المصدر</th>
                  <th>الحالة</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/accounting/journal/${r.id}`}>{r.number ?? 'مسودة'}</Link>
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{r.memo ?? ''}</td>
                    <td>{r.sourceType ? (SOURCE_TYPE[r.sourceType] ?? r.sourceType) : 'يدوي'}</td>
                    <td>
                      <span className={`t-badge ${ENTRY_STATUS[r.status].tone}`}>
                        {ENTRY_STATUS[r.status].text}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
