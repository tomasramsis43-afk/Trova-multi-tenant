'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { Messages, useAction } from '../sales/common';
import { Dialog, Field } from '../ui';
import { SHOP, type Category } from './data';
import { tr } from '../../lib/i18n';

const CATEGORIES = `${SHOP}/categories`;

export function CategoriesDialog({
  categories,
  onChanged,
  onClose,
}: {
  categories: Category[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const { busy, error, run } = useAction();
  const list = [...categories].sort((a, b) => a.position - b.position);

  async function act(fn: () => Promise<unknown>) {
    const ok = await run(async () => {
      await fn();
    });
    onChanged();
    return ok;
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    if (await act(() => api(CATEGORIES, { method: 'POST', body: { name: name.trim() } }))) {
      setName('');
    }
  }

  async function rename(e: FormEvent) {
    e.preventDefault();
    if (!renaming?.name.trim()) return;
    const ok = await act(() =>
      api(`${CATEGORIES}/${renaming.id}`, {
        method: 'PATCH',
        body: { name: renaming.name.trim() },
      }),
    );
    if (ok) setRenaming(null);
  }

  function shift(i: number, by: 1 | -1) {
    const a = list[i]!;
    const b = list[i + by]!;
    const [to, from] = a.position === b.position ? [i + by, i] : [b.position, a.position];
    void act(async () => {
      await api(`${CATEGORIES}/${a.id}`, { method: 'PATCH', body: { position: to } });
      await api(`${CATEGORIES}/${b.id}`, { method: 'PATCH', body: { position: from } });
    });
  }

  return (
    <Dialog
      title={tr('تصنيفات المتجر')}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-primary" onClick={onClose}>
          {tr('تم')}
        </button>
      }
    >
      <Messages error={error} />
      <ul className="t-list">
        {list.map((c, i) => (
          <li key={c.id} className="t-list-row web-row">
            {renaming?.id === c.id ? (
              <form className="t-row web-main" onSubmit={rename}>
                <input
                  className="t-input"
                  aria-label={tr('اسم {name}', { name: c.name })}
                  maxLength={80}
                  autoFocus
                  value={renaming.name}
                  onChange={(e) => setRenaming({ id: c.id, name: e.target.value })}
                />
                <button type="submit" className="t-btn t-btn-secondary" disabled={busy}>
                  {tr('حفظ')}
                </button>
              </form>
            ) : (
              <span className="web-main">
                {c.name} <span className="t-muted">({c.products})</span>
              </span>
            )}
            <span className="t-row">
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                aria-label={tr('تقديم {name}', { name: c.name })}
                disabled={busy || i === 0}
                onClick={() => shift(i, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                aria-label={tr('تأخير {name}', { name: c.name })}
                disabled={busy || i === list.length - 1}
                onClick={() => shift(i, 1)}
              >
                ↓
              </button>
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                aria-label={tr('تسمية {name}', { name: c.name })}
                onClick={() => setRenaming({ id: c.id, name: c.name })}
              >
                {tr('تسمية')}
              </button>
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                aria-label={tr('حذف {name}', { name: c.name })}
                disabled={busy}
                onClick={() => void act(() => api(`${CATEGORIES}/${c.id}`, { method: 'DELETE' }))}
              >
                {tr('حذف')}
              </button>
            </span>
          </li>
        ))}
      </ul>
      <form className="t-row" onSubmit={add} style={{ alignItems: 'flex-end' }}>
        <Field
          label={tr('تصنيف جديد')}
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="t-btn t-btn-secondary" disabled={busy || !name.trim()}>
          {tr('إضافة')}
        </button>
      </form>
    </Dialog>
  );
}
