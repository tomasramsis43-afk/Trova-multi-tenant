'use client';

import { useRef, useState } from 'react';
import { messageFor } from '../lib/errors';
import { Alert } from './ui';
import { tr } from '../lib/i18n';

/** The most rows the API returns at once. */
export const PAGE = 200;

/**
 * Lets a list go past its first page. `first` is the page the screen already loaded; a reload or
 * a filter change gives a new array, which drops the older pages.
 */
export function useMore<T extends { id: string }>(
  first: T[] | null | undefined,
  fetchPage: (offset: number) => Promise<T[]>,
  size = PAGE,
) {
  const [state, setState] = useState<{
    first: T[];
    extra: T[];
    fetched: number;
    done: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ first: T[]; text: string } | null>(null);
  // The fetcher that goes with `first`. After a filter changes, the old rows stay on screen until
  // the new ones arrive: their older pages must still be asked for with the old filter.
  const loaded = useRef({ first, fetchPage });
  if (loaded.current.first !== first) loaded.current = { first, fetchPage };

  const mine = state && state.first === first ? state : null;
  const rows = first ? [...first, ...(mine?.extra ?? [])] : null;
  const hasMore = !!first && first.length === size && !mine?.done;

  async function more() {
    if (!first) return;
    const fetched = mine?.fetched ?? first.length;
    setBusy(true);
    setError(null);
    try {
      const page = await loaded.current.fetchPage(fetched);
      // The list was reloaded or filtered while this page was on its way.
      if (loaded.current.first !== first) return;
      // A record added since the first page shifts the rest down by one: skip the repeats.
      const seen = new Set([...first, ...(mine?.extra ?? [])].map((r) => r.id));
      setState({
        first,
        extra: [...(mine?.extra ?? []), ...page.filter((r) => !seen.has(r.id))],
        fetched: fetched + page.length,
        done: page.length < size,
      });
    } catch (err) {
      setError({ first, text: messageFor(err) });
    } finally {
      setBusy(false);
    }
  }

  return { rows, hasMore, busy, error: error && error.first === first ? error.text : null, more };
}

export function MoreRows({
  list,
}: {
  list: { hasMore: boolean; busy: boolean; error: string | null; more: () => Promise<void> };
}) {
  if (!list.hasMore) return null;
  return (
    <div className="t-panel-h t-row">
      {list.error ? <Alert tone="bad" title={list.error} /> : null}
      <button type="button" className="t-btn" disabled={list.busy} onClick={() => void list.more()}>
        {list.busy ? tr('جارٍ التحميل…') : tr('عرض الأقدم')}
      </button>
    </div>
  );
}
