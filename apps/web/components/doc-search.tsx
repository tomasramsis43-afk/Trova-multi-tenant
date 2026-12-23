'use client';

import { useEffect, useState } from 'react';
import { tr } from '../lib/i18n';

/** Narrows a document list by part of the number and by the days it falls between. */
export function useDocSearch() {
  const [value, setValue] = useState({ number: '', from: '', to: '' });
  const typed = new URLSearchParams(
    Object.entries(value)
      .map(([k, v]) => [k, v.trim()])
      .filter(([, v]) => v),
  ).toString();
  // Ask once the typing pauses, not on every letter.
  const [params, setParams] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setParams(typed), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  return {
    value,
    setValue,
    key: params,
    /** The list's address with the search added; unchanged when nothing is asked. */
    url: (path: string) => (params ? `${path}${path.includes('?') ? '&' : '?'}${params}` : path),
  };
}

export function DocSearch({ search }: { search: ReturnType<typeof useDocSearch> }) {
  const { value, setValue } = search;
  return (
    <div className="t-panel-h t-row">
      <input
        type="search"
        className="t-input"
        style={{ width: 'auto' }}
        aria-label={tr('بحث برقم المستند')}
        placeholder={tr('رقم المستند')}
        maxLength={40}
        value={value.number}
        onChange={(e) => setValue({ ...value, number: e.target.value })}
      />
      <label className="t-row">
        <span className="t-muted">{tr('من')}</span>
        <input
          type="date"
          className="t-input"
          style={{ width: 'auto' }}
          value={value.from}
          onChange={(e) => setValue({ ...value, from: e.target.value })}
        />
      </label>
      <label className="t-row">
        <span className="t-muted">{tr('إلى')}</span>
        <input
          type="date"
          className="t-input"
          style={{ width: 'auto' }}
          value={value.to}
          onChange={(e) => setValue({ ...value, to: e.target.value })}
        />
      </label>
    </div>
  );
}
