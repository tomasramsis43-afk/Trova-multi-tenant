'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../lib/api';
import { tr } from '../lib/i18n';
import { Alert, Field } from './ui';

export interface Named {
  id: string;
  name: string;
  isActive: boolean;
}

/**
 * A short list of names (item categories, salespeople): add one, stop or restart one. `key` is
 * the field the server calls the name.
 */
export function NameList({
  title,
  path,
  field,
  onChange,
}: {
  title: string;
  path: string;
  field: 'name' | 'nameAr';
  onChange?: () => void;
}) {
  const [rows, setRows] = useState<Named[]>([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const found = await api<(Named & { nameAr?: string })[]>(path);
      setRows(found.map((r) => ({ ...r, name: r.name ?? r.nameAr ?? '' })));
    } catch (err) {
      // A server that has not been redeployed yet has no such list.
      if (!(err instanceof ApiError && err.status === 404)) setFailed(true);
    }
  }, [path]);
  useEffect(() => void load(), [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailed(false);
    try {
      await fn();
      await load();
      onChange?.();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  function add(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    void run(async () => {
      await api(path, { method: 'POST', body: { [field]: name.trim() } });
      setName('');
    });
  }

  return (
    <section className="t-panel" aria-label={title}>
      <div className="t-panel-h">
        <h2 style={{ margin: 0, fontSize: 16 }}>{title}</h2>
      </div>
      {failed ? <Alert tone="bad" title={tr('تعذّر الحفظ. تأكد أن الاسم غير مكرر.')} /> : null}
      <div className="t-panel-b">
        <form className="t-row" onSubmit={add}>
          <Field label={tr('اسم جديد')} value={name} onChange={(e) => setName(e.target.value)} />
          <button type="submit" className="t-btn t-btn-secondary" disabled={busy || !name.trim()}>
            {tr('إضافة')}
          </button>
        </form>
        <ul>
          {rows.map((r) => (
            <li key={r.id} className="t-row">
              <span className={r.isActive ? undefined : 't-muted'}>{r.name}</span>
              <button
                type="button"
                className="t-btn t-btn-ghost t-btn-sm"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    api(`${path}/${r.id}`, { method: 'PATCH', body: { isActive: !r.isActive } }),
                  )
                }
              >
                {r.isActive ? tr('إيقاف', undefined, 'action') : tr('تفعيل')}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
