'use client';

import { useState } from 'react';
import { formatDate } from '../../lib/format';
import type { CatalogItem, Lot } from '../../lib/pos/cart';
import { isExpired, unitsOf } from '../../lib/pos/lots';
import { Dialog } from '../ui';

/** Which batch or serial is leaving the shop: scanned, typed or chosen, first expiring first. */
export function LotDialog({
  item,
  lots,
  onPick,
  onRefresh,
  onClose,
}: {
  item: CatalogItem;
  /** What is left to sell, the cart already taken off. */
  lots: Lot[];
  onPick: (code: string) => void;
  /** Asks the server again; false when it could not. */
  onRefresh: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const serial = item.tracking === 'serial';
  const what = serial ? 'الرقم التسلسلي' : 'التشغيلة';
  const q = query.trim().toLowerCase();
  const shown = lots.filter((l) => unitsOf(l) > 0 && l.code.toLowerCase().includes(q));

  function pick(lot: Lot) {
    if (isExpired(lot)) return setError(`انتهت صلاحية ${lot.code}، ولا يمكن بيعه.`);
    onPick(lot.code);
  }
  function onEnter() {
    const exact = shown.find((l) => l.code.toLowerCase() === q);
    const lot = exact ?? (shown.length === 1 ? shown[0] : undefined);
    if (lot) pick(lot);
    else if (q) setError(`${what} غير موجود في مستودع هذا الجهاز.`);
  }
  async function refresh() {
    setBusy(true);
    setError('');
    if (!(await onRefresh())) setError('تعذّر التحديث. اتصل بالإنترنت ثم أعد المحاولة.');
    setBusy(false);
  }

  return (
    <Dialog
      title={`${what}: ${item.nameAr}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
            رجوع
          </button>
          <button
            type="button"
            className="t-btn t-btn-secondary"
            disabled={busy}
            aria-busy={busy}
            onClick={() => void refresh()}
          >
            تحديث القائمة
          </button>
        </>
      }
    >
      <input
        className="t-input t-num"
        dir="ltr"
        autoFocus
        autoComplete="off"
        aria-label={`امسح أو اكتب ${what}`}
        placeholder={serial ? 'Serial' : 'Batch'}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setError('');
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onEnter();
          }
        }}
      />
      {error ? (
        <p className="t-error" role="alert">
          {error}
        </p>
      ) : null}
      {shown.length ? (
        <div className="pos-lines pos-receipt-list">
          {shown.map((l) => (
            <button
              type="button"
              className="pos-receipt-row"
              key={l.code}
              disabled={isExpired(l)}
              onClick={() => pick(l)}
            >
              <b className="t-num" dir="ltr">
                {l.code}
              </b>
              {l.expiryDate ? (
                <span className="pos-muted">
                  ينتهي <span className="t-num">{formatDate(l.expiryDate)}</span>
                </span>
              ) : null}
              {isExpired(l) ? <span className="t-badge is-bad">منتهي الصلاحية</span> : null}
              <span className="pos-spacer" />
              {serial ? null : (
                <span>
                  المتاح <span className="t-num">{unitsOf(l)}</span>
                </span>
              )}
            </button>
          ))}
        </div>
      ) : (
        <p className="pos-empty">
          {q ? 'لا توجد نتيجة بهذا الرقم' : 'لا توجد كمية متاحة في مستودع هذا الجهاز'}
        </p>
      )}
    </Dialog>
  );
}
