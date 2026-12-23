'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Alert } from '../ui';
import { tr } from '../../lib/i18n';

const SEEN = 'trova-announcements-seen';

function seen(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(SEEN) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Messages from Trova. Closing one hides it on this device. */
export function Announcements({ companyId }: { companyId: string }) {
  const [rows, setRows] = useState<{ id: string; message: string }[]>([]);

  useEffect(() => {
    let stop = false;
    api<unknown>('/v1/announcements')
      .then((r) => {
        if (stop || !Array.isArray(r)) return;
        const closed = new Set(seen());
        setRows((r as { id: string; message: string }[]).filter((a) => !closed.has(a.id)));
      })
      .catch(() => undefined);
    return () => {
      stop = true;
    };
  }, [companyId]);

  function close(id: string) {
    setRows((all) => all.filter((a) => a.id !== id));
    try {
      localStorage.setItem(SEEN, JSON.stringify([...seen(), id].slice(-20)));
    } catch {
      /* storage blocked: it comes back on the next page load */
    }
  }

  return rows.slice(0, 3).map((a) => (
    <Alert key={a.id} tone="info">
      <span style={{ whiteSpace: 'pre-wrap' }}>{a.message}</span>{' '}
      <button
        type="button"
        className="t-btn t-btn-ghost t-btn-sm"
        aria-label={tr('إغلاق الإعلان')}
        onClick={() => close(a.id)}
      >
        {tr('إغلاق')}
      </button>
    </Alert>
  ));
}
