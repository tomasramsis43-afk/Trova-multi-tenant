'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Empty, Loading } from '../../../../components/ui';
import { api } from '../../../../lib/api';
import { messageFor } from '../../../../lib/errors';
import { formatDate } from '../../../../lib/format';
import { ENTRY_STATUS, SOURCE_TYPE } from '../../../../lib/labels';
import { can } from '../../../../lib/nav';
import { useSession } from '../../../../lib/session';
import type { JournalRow } from '../../../../lib/types';
import { MoreRows, useMore } from '../../../../components/paged';
import { tr } from '../../../../lib/i18n';
import { autoText } from '../../../../lib/auto-text';

type Filter = '' | JournalRow['status'];

export default function JournalPage() {
  const { access } = useSession();
  const [status, setStatus] = useState<Filter>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<JournalRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchRows = useCallback(
    (offset = 0) => {
      const q = new URLSearchParams({ limit: '100' });
      if (status) q.set('status', status);
      if (from) q.set('from', from);
      if (to) q.set('to', to);
      if (offset) q.set('offset', String(offset));
      return api<JournalRow[]>(`/v1/accounting/journal?${q}`);
    },
    [status, from, to],
  );
  const older = useMore(rows, fetchRows, 100);
  const latest = useRef(0);

  const load = useCallback(async () => {
    // A slower, older answer must not replace a newer one.
    const mine = ++latest.current;
    try {
      const res = await fetchRows();
      if (mine !== latest.current) return;
      setRows(res);
      setError(null);
    } catch (err) {
      if (mine === latest.current) setError(messageFor(err));
    }
  }, [fetchRows]);

  useEffect(() => {
    void load();
  }, [load, access.companyId]);

  return (
    <>
      <div className="t-ph">
        <div>
          <h1>{tr('قيود اليومية')}</h1>
          <p className="t-muted">
            {older.rows
              ? tr(
                  '{n}{more} قيدًا',
                  { n: older.rows.length, more: older.hasMore ? '+' : '' },
                  older.rows.length === 1 && !older.hasMore ? 'one' : undefined,
                )
              : ' '}
          </p>
        </div>
        {can(access, 'accounting.journal.create') ? (
          <div className="t-row t-push">
            <Link href="/accounting/journal/new" className="t-btn t-btn-primary">
              {tr('قيد جديد')}
            </Link>
          </div>
        ) : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      <section className="t-panel">
        <div className="t-panel-h">
          <div className="t-seg" role="group" aria-label={tr('الحالة')}>
            {(
              [
                ['', tr('الكل')],
                ['draft', tr('مسودات')],
                ['posted', tr('مرحّلة')],
                ['reversed', tr('معكوسة')],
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
              {tr('من تاريخ')}
            </label>
            <input
              id="jf"
              type="date"
              className="t-input"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              aria-label={tr('من تاريخ')}
            />
            <input
              type="date"
              className="t-input"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              aria-label={tr('إلى تاريخ')}
            />
          </div>
        </div>
        {!older.rows ? (
          <Loading />
        ) : older.rows.length === 0 ? (
          <Empty title={tr('لا توجد قيود')} icon="info" />
        ) : (
          <div className="t-tablewrap">
            <table className="t-table">
              <thead>
                <tr>
                  <th>{tr('الرقم')}</th>
                  <th>{tr('التاريخ')}</th>
                  <th>{tr('البيان')}</th>
                  <th>{tr('المصدر')}</th>
                  <th>{tr('الحالة')}</th>
                </tr>
              </thead>
              <tbody>
                {older.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="t-num">
                      <Link href={`/accounting/journal/${r.id}`}>{r.number ?? tr('مسودة')}</Link>
                    </td>
                    <td className="t-num">{formatDate(r.date)}</td>
                    <td>{autoText(r.memo)}</td>
                    <td>
                      {r.sourceType ? tr(SOURCE_TYPE[r.sourceType] ?? r.sourceType) : tr('يدوي')}
                    </td>
                    <td>
                      <span className={`t-badge ${ENTRY_STATUS[r.status].tone}`}>
                        {tr(ENTRY_STATUS[r.status].text)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <MoreRows list={older} />
      </section>
    </>
  );
}
