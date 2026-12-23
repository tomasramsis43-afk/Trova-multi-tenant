'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { ConfirmDialog } from '../sales/common';
import { Alert, Dialog, Field } from '../ui';
import { R, useRun, type Named } from './data';
import { tr } from '../../lib/i18n';

/** A short ordered list of names: areas, stations, menu sections. */
export function NameList({
  title,
  noun,
  path,
  items,
  extra,
  onChanged,
}: {
  title: string;
  /** As in «إضافة محطة». */
  noun: string;
  path: 'areas' | 'stations' | 'sections';
  items: Named[];
  /** Sent with a new one. */
  extra?: Record<string, string>;
  onChanged: () => void;
}) {
  const { busy, error, run } = useRun();
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<Named | null>(null);
  const [removing, setRemoving] = useState<Named | null>(null);

  async function act(fn: () => Promise<unknown>) {
    const ok = await run(fn);
    if (ok) {
      setRenaming(null);
      setRemoving(null);
    }
    onChanged();
    return ok;
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const ok = await act(() =>
      api(`${R}/${path}`, { method: 'POST', body: { ...extra, name: name.trim() } }),
    );
    if (ok) setName('');
  }

  function shift(index: number, by: 1 | -1) {
    const ids = items.map((s) => s.id);
    [ids[index], ids[index + by]] = [ids[index + by]!, ids[index]!];
    void act(() => api(`${R}/${path}/order`, { method: 'PUT', body: { ids } }));
  }

  return (
    <section className="t-panel" aria-label={title}>
      <div className="t-panel-h">
        <h2>{title}</h2>
      </div>
      {error && !renaming && !removing ? <Alert tone="bad" title={error} /> : null}
      <ol className="t-list">
        {items.map((s, i) => (
          <li key={s.id} className="t-list-row rs-name-row">
            <span className="rs-grow">{s.name}</span>
            <button
              type="button"
              className="t-btn t-btn-ghost rs-touch"
              aria-label={tr('تقديم {name}', { name: s.name })}
              disabled={busy || i === 0}
              onClick={() => shift(i, -1)}
            >
              ↑
            </button>
            <button
              type="button"
              className="t-btn t-btn-ghost rs-touch"
              aria-label={tr('تأخير {name}', { name: s.name })}
              disabled={busy || i === items.length - 1}
              onClick={() => shift(i, 1)}
            >
              ↓
            </button>
            <button
              type="button"
              className="t-btn t-btn-ghost rs-touch"
              aria-label={tr('تسمية {name}', { name: s.name })}
              onClick={() => setRenaming(s)}
            >
              {tr('تسمية')}
            </button>
            <button
              type="button"
              className="t-btn t-btn-ghost rs-touch"
              aria-label={tr('حذف {name}', { name: s.name })}
              onClick={() => setRemoving(s)}
            >
              {tr('حذف')}
            </button>
          </li>
        ))}
      </ol>
      <form className="t-panel-f rs-add" onSubmit={add}>
        <Field
          label={tr('إضافة {noun}', { noun })}
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="submit"
          className="t-btn t-btn-secondary rs-touch"
          aria-label={tr('حفظ {noun}', { noun })}
          disabled={busy || !name.trim()}
        >
          {tr('إضافة')}
        </button>
      </form>
      {renaming ? (
        <Dialog
          title={tr('تسمية {noun}', { noun })}
          onClose={() => setRenaming(null)}
          footer={
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={busy || !renaming.name.trim()}
              onClick={() =>
                void act(() =>
                  api(`${R}/${path}/${renaming.id}`, {
                    method: 'PATCH',
                    body: { name: renaming.name.trim() },
                  }),
                )
              }
            >
              {tr('حفظ')}
            </button>
          }
        >
          {error ? <Alert tone="bad" title={error} /> : null}
          <Field
            label={tr('الاسم')}
            maxLength={60}
            value={renaming.name}
            onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
          />
        </Dialog>
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={tr('حذف {name}', { name: removing.name })}
          confirm={tr('حذف')}
          danger
          busy={busy}
          onClose={() => setRemoving(null)}
          onConfirm={() => void act(() => api(`${R}/${path}/${removing.id}`, { method: 'DELETE' }))}
        >
          {error ?? tr('سيُحذف «{name}».', { name: removing.name })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
