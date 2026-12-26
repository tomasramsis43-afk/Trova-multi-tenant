'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { formatDate, formatDateTime } from '../../lib/format';
import { SUBSCRIPTION_ACTION, SUBSCRIPTION_STATUS } from '../../lib/labels';
import type { EventRow, HistoryRow } from '../../lib/platform';
import { Empty } from '../ui';

/**
 * The server hides the panel behind a plain 404; its own "not found" answers carry a code.
 * An owner who signed in without the two-step code is sent to give it, then comes back.
 */
export function isDenied(err: unknown): boolean {
  if (err instanceof ApiError && err.code === 'MFA_REQUIRED' && typeof window !== 'undefined') {
    const here = window.location.pathname + window.location.search;
    window.location.replace(`/login/mfa?next=${encodeURIComponent(here)}`);
  }
  return (
    err instanceof ApiError &&
    (err.status === 401 || err.code === 'MFA_REQUIRED' || err.code === 'NOT_FOUND')
  );
}

export function Denied() {
  const path = usePathname();
  return (
    <main className="t-page">
      <Empty title="الصفحة غير متاحة" icon="info">
        <Link href={`/login?next=${encodeURIComponent(path)}`}>
          سجّل الدخول بحساب من فريق Trova مفعّل عليه التحقق بخطوتين
        </Link>
      </Empty>
    </main>
  );
}

/** Loads one panel endpoint. The panel stands outside the company session. */
export function usePanel<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const res = await api<T>(path);
      if (mine !== latest.current) return;
      setData(res);
      setError(null);
    } catch (err) {
      if (mine !== latest.current) return;
      if (isDenied(err)) setDenied(true);
      else setError(messageFor(err));
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, denied, reload };
}

const PAGE = 50;

/** A list read 50 rows at a time. `path` already carries its filters. */
export function usePanelList<T>(path: string) {
  const [rows, setRows] = useState<T[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const latest = useRef(0);

  const read = useCallback(
    async (before: T[]) => {
      const mine = ++latest.current;
      setBusy(true);
      try {
        const sep = path.includes('?') ? '&' : '?';
        const page = await api<T[]>(`${path}${sep}limit=${PAGE}&offset=${before.length}`);
        if (mine !== latest.current) return;
        setRows([...before, ...page]);
        setMore(page.length === PAGE);
        setError(null);
      } catch (err) {
        if (mine !== latest.current) return;
        if (isDenied(err)) setDenied(true);
        else setError(messageFor(err));
      } finally {
        if (mine === latest.current) setBusy(false);
      }
    },
    [path],
  );
  useEffect(() => {
    setRows(null);
    void read([]);
  }, [read]);
  return { rows, more, busy, error, denied, loadMore: () => void read(rows ?? []) };
}

export function LoadMore({
  list,
}: {
  list: { more: boolean; busy: boolean; loadMore: () => void };
}) {
  return list.more ? (
    <div className="t-panel-f">
      <button
        type="button"
        className="t-btn t-btn-secondary"
        disabled={list.busy}
        onClick={list.loadMore}
      >
        عرض المزيد
      </button>
    </div>
  ) : null;
}

export function StatusBadge({ status }: { status: string }) {
  const st = SUBSCRIPTION_STATUS[status] ?? { text: status, tone: '' };
  return <span className={`t-badge ${st.tone}`}>{st.text}</span>;
}

/** Subscription changes: one company's, or everyone's with the company column. */
export function EventsTable({ rows }: { rows: (HistoryRow | EventRow)[] }) {
  const all = rows.some((r) => 'companyId' in r);
  return (
    <div className="t-tablewrap">
      <table className="t-table">
        <thead>
          <tr>
            <th>الوقت</th>
            {all ? <th>الشركة</th> : null}
            <th>الإجراء</th>
            <th>تنتهي في</th>
            <th>السبب</th>
            <th>مرجع الدفع</th>
            <th>بواسطة</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={'id' in r ? r.id : i}>
              <td>{formatDateTime(r.at)}</td>
              {'companyId' in r ? (
                <td>
                  <Link href={`/platform/companies/${r.companyId}`}>{r.companyName}</Link>
                </td>
              ) : null}
              <td>{SUBSCRIPTION_ACTION[r.action] ?? r.action}</td>
              <td>{formatDate(r.periodEnd)}</td>
              <td style={{ minWidth: 160, whiteSpace: 'pre-wrap' }}>{r.reason}</td>
              <td>
                <bdi>{r.paymentRef}</bdi>
              </td>
              <td>
                <bdi>{r.actorEmail ?? 'حساب محذوف'}</bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
