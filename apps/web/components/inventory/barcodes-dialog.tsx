'use client';

import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { Alert, Dialog, Loading } from '../ui';
import { type Item, inventoryMessage } from './common';
import { tr } from '../../lib/i18n';

const MAX = 20;
let nextKey = 1;

/** Further barcodes of an item, beside its main one; the whole list is replaced on save. */
export function BarcodesDialog({ item, onClose }: { item: Item; onClose: () => void }) {
  const [rows, setRows] = useState<{ key: number; code: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stop = false;
    api<string[]>(`/v1/inventory/items/${item.id}/barcodes`)
      .then((codes) => !stop && setRows(codes.map((code) => ({ key: nextKey++, code }))))
      .catch((err) => !stop && setError(inventoryMessage(err)));
    return () => {
      stop = true;
    };
  }, [item.id]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`/v1/inventory/items/${item.id}/barcodes`, {
        method: 'PUT',
        body: { barcodes: rows!.map((r) => r.code.trim()).filter(Boolean) },
      });
      onClose();
    } catch (err) {
      setError(inventoryMessage(err));
      setBusy(false);
    }
  }

  const add = () => setRows([...rows!, { key: nextKey++, code: '' }]);

  return (
    <Dialog
      title={tr('باركود {nameAr}', { nameAr: item.nameAr })}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || !rows}
            onClick={() => void save()}
          >
            {tr('حفظ الباركود')}
          </button>
        </>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p className="t-muted" style={{ margin: 0 }}>
        {item.barcode
          ? tr('الباركود الأساسي: {code}. أضف هنا أي باركود آخر لنفس الصنف.', {
              code: item.barcode,
            })
          : tr('أضف هنا كل باركود يُقرأ لهذا الصنف.')}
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
                className="t-input t-num"
                aria-label={tr('باركود إضافي {n}', { n: i + 1 })}
                maxLength={64}
                dir="ltr"
                autoFocus={r.code === ''}
                value={r.code}
                onChange={(e) =>
                  setRows(rows.map((x) => (x.key === r.key ? { ...x, code: e.target.value } : x)))
                }
                // A scanner ends with Enter: the next one goes into a new line.
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && r.code.trim() && rows.length < MAX) add();
                }}
              />
              <button
                type="button"
                className="t-btn t-btn-icon t-btn-ghost"
                aria-label={tr('حذف الباركود {n}', { n: i + 1 })}
                onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
              >
                ×
              </button>
            </div>
          ))}
          {rows.length < MAX ? (
            <button type="button" className="t-btn t-btn-ghost t-btn-sm" onClick={add}>
              {tr('إضافة باركود')}
            </button>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
