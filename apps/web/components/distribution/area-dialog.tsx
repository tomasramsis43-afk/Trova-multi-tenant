'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { DIST, type Shop } from './data';

/** The customers of one area. A customer picked here leaves the area they were in. */
export function AreaDialog({
  area,
  onClose,
  onSaved,
}: {
  area: { id: string; name: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const found = useLoad(
    () => api<Shop[]>(`${DIST}/areas/${area.id}/customers`),
    area.id,
    DISTRIBUTION_ERRORS,
  );
  const [picked, setPicked] = useState<Shop[] | null>(null);
  const [q, setQ] = useState('');
  const search = useLoad(
    () => api<Shop[]>(`${DIST}/customers${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    q,
    DISTRIBUTION_ERRORS,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = picked ?? found.data ?? [];
  const has = new Set(chosen.map((c) => c.id));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${DIST}/areas/${area.id}/customers`, {
        method: 'PUT',
        body: { customerIds: chosen.map((c) => c.id) },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={area.name}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !found.data}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!found.data ? (
        <Pending error={found.error} retry={found.reload} />
      ) : (
        <>
          <ul className="t-list">
            {chosen.map((c) => (
              <li key={c.id} className="t-list-row t-row">
                <span>{c.nameAr}</span>
                <button
                  type="button"
                  className="t-btn t-btn-ghost t-push"
                  onClick={() => setPicked(chosen.filter((x) => x.id !== c.id))}
                >
                  {tr('إزالة')}
                </button>
              </li>
            ))}
          </ul>
          <Field label={tr('ابحث عن عميل')} value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="t-list">
            {(search.data ?? [])
              .filter((c) => !has.has(c.id))
              .map((c) => (
                <li key={c.id} className="t-list-row t-row">
                  <span>{c.nameAr}</span>
                  <button
                    type="button"
                    className="t-btn t-push"
                    onClick={() => setPicked([...chosen, c])}
                  >
                    {tr('إضافة')}
                  </button>
                </li>
              ))}
          </ul>
        </>
      )}
    </Dialog>
  );
}
