'use client';

import { compare } from '@trova/money';
import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Alert, Dialog, Loading } from '../ui';
import { latin, PRICE_RE, type Item, inventoryMessage } from './common';
import { tr } from '../../lib/i18n';

interface Row {
  key: number;
  unit: string;
  factor: string;
}
let nextKey = 1;

/** Larger or smaller units of an item; the whole list is replaced on save. */
export function UnitsDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stop = false;
    api<{ unit: string; factor: string }[]>(`/v1/inventory/items/${item.id}/units`)
      .then((u) => !stop && setRows(u.map((r) => ({ key: nextKey++, ...r }))))
      .catch((err) => !stop && setError(inventoryMessage(err)));
    return () => {
      stop = true;
    };
  }, [item.id]);

  const filled = (rows ?? []).filter((r) => r.unit.trim() || r.factor.trim());
  const valid = filled.every((r) => {
    const f = latin(r.factor);
    return r.unit.trim() !== '' && PRICE_RE.test(f) && compare(f, '0') > 0;
  });

  const set = (key: number, patch: Partial<Row>) =>
    setRows((rs) => rs!.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/inventory/items/${item.id}/units`, {
        method: 'PUT',
        body: { units: filled.map((r) => ({ unit: r.unit.trim(), factor: latin(r.factor) })) },
      });
      onClose();
    } catch (err) {
      setError(inventoryMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('وحدات {nameAr}', { nameAr: item.nameAr })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !rows || !valid || filled.length > 20}
            onClick={() => void save()}
          >
            {tr('حفظ الوحدات')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p className="t-muted" style={{ margin: 0 }}>
        {tr('وحدة الأساس: {unit}. المعامل هو عدد وحدات الأساس في الوحدة.', {
          unit: item.baseUnit,
        })}
      </p>
      {!rows ? (
        error ? null : (
          <Loading />
        )
      ) : (
        <>
          {rows.map((r, i) => (
            <div key={r.key} className="t-row">
              <input
                className="t-input"
                aria-label={tr('اسم الوحدة {n}', { n: i + 1 })}
                placeholder={tr('كرتون')}
                maxLength={20}
                value={r.unit}
                onChange={(e) => set(r.key, { unit: e.target.value })}
              />
              <input
                className="t-input t-num"
                aria-label={tr('معامل الوحدة {n}', { n: i + 1 })}
                placeholder="12"
                inputMode="decimal"
                dir="ltr"
                value={r.factor}
                onChange={(e) => set(r.key, { factor: e.target.value })}
              />
              <button
                type="button"
                className="t-btn t-btn-icon t-btn-ghost"
                aria-label={tr('حذف الوحدة {n}', { n: i + 1 })}
                onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
              >
                ×
              </button>
            </div>
          ))}
          {rows.length < 20 ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              onClick={() => setRows([...rows, { key: nextKey++, unit: '', factor: '' }])}
            >
              {tr('إضافة وحدة')}
            </button>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
