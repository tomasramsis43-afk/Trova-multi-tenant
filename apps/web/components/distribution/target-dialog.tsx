'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, useLoad } from '../purchases/common';
import { Alert, Dialog, Field } from '../ui';
import { DIST, type PickItem } from './data';

export interface RepTarget {
  id: string;
  name: string;
  visits: { target: number | null; done: number };
  items: { itemId: string; name: string; unit: string; target: string; sold: string }[];
}

/** A rep's monthly visit count and quantities of chosen items. */
export function TargetDialog({
  rep,
  onClose,
  onSaved,
}: {
  rep: RepTarget;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [visits, setVisits] = useState(rep.visits.target ? String(rep.visits.target) : '');
  const [lines, setLines] = useState(
    rep.items.map((i) => ({ itemId: i.itemId, name: i.name, qty: i.target })),
  );
  const [q, setQ] = useState('');
  const search = useLoad(
    () => api<PickItem[]>(`${DIST}/items${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
    q,
    DISTRIBUTION_ERRORS,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid =
    (visits === '' || /^[1-9]\d{0,4}$/.test(visits)) &&
    lines.every((l) => /^\d{1,12}(\.\d{1,4})?$/.test(l.qty) && Number(l.qty) > 0);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${DIST}/reps/${rep.id}/target`, {
        method: 'PUT',
        body: {
          visits: visits ? Number(visits) : null,
          items: lines.map((l) => ({ itemId: l.itemId, qty: l.qty })),
        },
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
      title={rep.name}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('عدد الزيارات في الشهر (اختياري)')}
        inputMode="numeric"
        value={visits}
        onChange={(e) => setVisits(latin(e.target.value))}
      />
      {lines.map((l, n) => (
        <div key={l.itemId} className="t-row">
          <span>{l.name}</span>
          <Field
            label={tr('الكمية')}
            inputMode="decimal"
            dir="ltr"
            value={l.qty}
            onChange={(e) =>
              setLines(lines.map((x, i) => (i === n ? { ...x, qty: latin(e.target.value) } : x)))
            }
          />
          <button
            type="button"
            className="t-btn t-btn-ghost t-push"
            onClick={() => setLines(lines.filter((_, i) => i !== n))}
          >
            {tr('إزالة')}
          </button>
        </div>
      ))}
      <Field label={tr('أضف صنفًا')} value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="t-list">
        {(search.data ?? [])
          .filter((i) => !lines.some((l) => l.itemId === i.id))
          .slice(0, 8)
          .map((i) => (
            <li key={i.id} className="t-list-row t-row">
              <span>{i.nameAr}</span>
              <button
                type="button"
                className="t-btn t-push"
                onClick={() => setLines([...lines, { itemId: i.id, name: i.nameAr, qty: '' }])}
              >
                {tr('إضافة')}
              </button>
            </li>
          ))}
      </ul>
    </Dialog>
  );
}
