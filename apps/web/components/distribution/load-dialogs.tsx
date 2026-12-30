'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { DISTRIBUTION_ERRORS } from '../../lib/messages/distribution';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, isQty, positive, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { DIST, type Load, type PickItem } from './data';

/** A line to move: the item, how much, and the lot when the item is tracked. */
interface Line {
  itemId: string;
  name: string;
  unit: string;
  tracking: string;
  qty: string;
  lotCode: string;
  /** What the rep asked for, on a request. */
  asked?: string;
}

const useItems = (q: string) =>
  useLoad(
    () => api<PickItem[]>(`${DIST}/items${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    q,
    DISTRIBUTION_ERRORS,
  );

function ItemSearch({ added, onPick }: { added: Set<string>; onPick: (item: PickItem) => void }) {
  const [q, setQ] = useState('');
  const items = useItems(q.trim());
  return (
    <>
      <Field label={tr('ابحث عن صنف')} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="t-row">
        {items.data
          ?.filter((i) => !added.has(i.id))
          .slice(0, 12)
          .map((i) => (
            <button key={i.id} type="button" className="t-btn" onClick={() => onPick(i)}>
              + {i.nameAr}
            </button>
          ))}
      </div>
    </>
  );
}

const line = (i: PickItem): Line => ({
  itemId: i.id,
  name: i.nameAr,
  unit: i.baseUnit,
  tracking: i.tracking,
  qty: '',
  lotCode: '',
});

/** The lot of a tracked item, picked from what the sending warehouse holds. */
function LotField({
  warehouseId,
  itemId,
  value,
  onChange,
}: {
  warehouseId: string;
  itemId: string;
  value: string;
  onChange: (lot: string) => void;
}) {
  const lots = useLoad(
    () =>
      api<{ lotCode: string; qty: string; expiryDate: string | null }[]>(
        `${DIST}/lots?warehouseId=${warehouseId}&itemId=${itemId}`,
      ),
    `${warehouseId}:${itemId}`,
    DISTRIBUTION_ERRORS,
  );
  return (
    <SelectField label={tr('التشغيلة')} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{tr('اختر التشغيلة')}</option>
      {lots.data?.map((l) => (
        <option key={l.lotCode} value={l.lotCode}>
          {l.lotCode} ({l.qty}
          {l.expiryDate ? ` · ${l.expiryDate}` : ''})
        </option>
      ))}
    </SelectField>
  );
}

/** A rep asks for goods. */
export function RequestDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = lines.length > 0 && lines.every((l) => positive(l.qty) && isQty(l.qty));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${DIST}/loads`, {
        method: 'POST',
        body: {
          lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty })),
          ...(note.trim() ? { note: note.trim() } : {}),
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
      title={tr('طلب تحميل')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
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
          <span className="t-muted">{l.unit}</span>
          <button
            type="button"
            className="t-btn t-btn-ghost t-push"
            onClick={() => setLines(lines.filter((_, i) => i !== n))}
          >
            {tr('إزالة')}
          </button>
        </div>
      ))}
      <ItemSearch
        added={new Set(lines.map((l) => l.itemId))}
        onPick={(i) => setLines([...lines, line(i)])}
      />
      <Field
        label={tr('ملاحظة (اختياري)')}
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Dialog>
  );
}

/**
 * Loads a van (from a request or not) or takes goods back from it. What is typed is what moves.
 */
export function MoveDialog({
  rep,
  request,
  direction,
  held,
  others,
  vanWarehouseId,
  onClose,
  onSaved,
}: {
  rep: { id: string; name: string };
  request?: Load;
  direction: 'load' | 'unload' | 'swap';
  /** For a transfer between vans: the vans it can go to. */
  others?: { id: string; name: string }[];
  /** On an unload or a transfer, what the van holds now. */
  held?: { itemId: string; name: string; unit: string; tracking: string; qty: string }[];
  /** The lots of a return are picked from the van. */
  vanWarehouseId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const stores = useLoad(
    () => api<{ id: string; code: string; nameAr: string; damaged: boolean }[]>(`${DIST}/stores`),
    '',
    DISTRIBUTION_ERRORS,
  );
  const van = useLoad(
    async () => (await api<{ items: unknown[] }>(`${DIST}/van?repId=${rep.id}`)).items,
    rep.id,
    DISTRIBUTION_ERRORS,
  );
  const [lines, setLines] = useState<Line[]>(() =>
    request
      ? request.lines.map((l) => ({
          itemId: l.itemId,
          name: l.name,
          unit: l.unit,
          tracking: l.tracking,
          qty: l.qty,
          lotCode: '',
          asked: l.qty,
        }))
      : (held ?? []).map((h) => ({
          itemId: h.itemId,
          name: h.name,
          unit: h.unit,
          tracking: h.tracking,
          // A tracked item moves lot by lot, and a transfer to a van is typed item by item.
          qty: h.tracking === 'none' && direction === 'unload' ? h.qty : '',
          lotCode: '',
        })),
  );
  const [storeId, setStoreId] = useState('');
  const [toRepId, setToRepId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Sending the same move twice must not move it twice.
  const [moveId] = useState(() => crypto.randomUUID());
  const offered = stores.data?.filter((s) => direction !== 'load' || !s.damaged);
  const store = storeId || offered?.[0]?.id || '';
  const target = toRepId || others?.[0]?.id || '';
  // The warehouse the goods leave, whose lots are picked from.
  const from = direction === 'load' ? store : (vanWarehouseId ?? '');
  const valid =
    Boolean(direction === 'swap' ? target : store) &&
    lines.every((l) => l.qty === '' || isQty(l.qty)) &&
    lines.some((l) => l.qty !== '' && positive(l.qty)) &&
    lines.every((l) => l.tracking === 'none' || !positive(l.qty || '0') || l.lotCode);

  async function submit() {
    setBusy(true);
    setError(null);
    const moved = lines
      .filter((l) => l.qty !== '' && positive(l.qty))
      .map((l) => ({ itemId: l.itemId, qty: l.qty, ...(l.lotCode ? { lotCode: l.lotCode } : {}) }));
    try {
      if (request) {
        await api(`${DIST}/loads/${request.id}/approve`, {
          method: 'POST',
          body: { fromWarehouseId: store, lines: moved },
        });
      } else if (direction === 'swap') {
        await api(`${DIST}/van-swaps`, {
          method: 'POST',
          body: { id: moveId, repId: rep.id, toRepId: target, lines: moved },
        });
      } else {
        await api(`${DIST}/van-moves`, {
          method: 'POST',
          body: { id: moveId, repId: rep.id, direction, warehouseId: store, lines: moved },
        });
      }
      onSaved();
    } catch (err) {
      setError(errorText(err, DISTRIBUTION_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      title={
        direction === 'load'
          ? tr('تحميل سيارة {name}', { name: rep.name })
          : direction === 'unload'
            ? tr('استرجاع من سيارة {name}', { name: rep.name })
            : tr('تحويل من سيارة {name}', { name: rep.name })
      }
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {request?.note ? <p className="t-muted">{request.note}</p> : null}
      {direction === 'swap' ? (
        <SelectField
          label={tr('إلى سيارة')}
          value={target}
          onChange={(e) => setToRepId(e.target.value)}
        >
          {others?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </SelectField>
      ) : (
        <SelectField
          label={direction === 'load' ? tr('من مستودع') : tr('إلى مستودع')}
          value={store}
          onChange={(e) => {
            setStoreId(e.target.value);
            // A lot picked from the other store is not in this one.
            if (direction === 'load') setLines(lines.map((l) => ({ ...l, lotCode: '' })));
          }}
        >
          {offered?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.nameAr}
            </option>
          ))}
        </SelectField>
      )}
      {van.data && !van.data.length && direction !== 'load' ? (
        <p className="t-muted">{tr('السيارة فارغة.')}</p>
      ) : null}
      {lines.map((l, n) => (
        <div key={`${l.itemId}:${n}`} className="t-row">
          <span>
            {l.name}
            {l.asked ? (
              <span className="t-muted"> {tr('المطلوب {qty}', { qty: l.asked })}</span>
            ) : null}
          </span>
          <Field
            label={tr('الكمية')}
            inputMode="decimal"
            dir="ltr"
            value={l.qty}
            onChange={(e) =>
              setLines(lines.map((x, i) => (i === n ? { ...x, qty: latin(e.target.value) } : x)))
            }
          />
          <span className="t-muted">{l.unit}</span>
          {l.tracking !== 'none' && from ? (
            <LotField
              warehouseId={from}
              itemId={l.itemId}
              value={l.lotCode}
              onChange={(lotCode) =>
                setLines(lines.map((x, i) => (i === n ? { ...x, lotCode } : x)))
              }
            />
          ) : null}
          {l.tracking !== 'none' ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-push"
              onClick={() =>
                setLines(
                  lines.toSpliced(n + 1, 0, { ...l, qty: '', lotCode: '', asked: undefined }),
                )
              }
            >
              {tr('تشغيلة أخرى')}
            </button>
          ) : null}
        </div>
      ))}
      {direction === 'load' && !request ? (
        <ItemSearch
          added={new Set(lines.map((l) => l.itemId))}
          onPick={(i) => setLines([...lines, line(i)])}
        />
      ) : null}
    </Dialog>
  );
}
