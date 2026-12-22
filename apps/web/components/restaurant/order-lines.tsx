'use client';

import { LINE_STATUS, type OrderLine } from './data';
import { Stepper } from './stepper';

export function OrderLines({
  lines,
  busy,
  onQty,
  onNote,
  onRemove,
  onServed,
  onVoid,
}: {
  lines: OrderLine[];
  busy: boolean;
  /** Each is left out when the user, or the order's state, does not allow it. */
  onQty?: (line: OrderLine, qty: number) => void;
  onNote?: (line: OrderLine) => void;
  onRemove?: (line: OrderLine) => void;
  onServed?: (line: OrderLine) => void;
  onVoid?: (line: OrderLine) => void;
}) {
  if (!lines.length) return <p className="rs-empty">لا توجد أصناف بعد. اختر من القائمة.</p>;
  return (
    <ul className="t-list">
      {lines.map((l) => {
        const status = LINE_STATUS[l.status];
        const fresh = l.status === 'new';
        return (
          <li key={l.id} className="t-list-row rs-line" data-status={l.status}>
            <div className="rs-line-main">
              <b>
                {fresh ? null : <span className="t-num">{l.qty} × </span>}
                {l.name}
              </b>
              {l.options.length ? (
                <span className="t-muted">{l.options.map((o) => o.name).join('، ')}</span>
              ) : null}
              {l.note ? <span className="t-muted">ملاحظة: {l.note}</span> : null}
              {l.cancelReason ? (
                <span className="t-muted">سبب الإلغاء: {l.cancelReason}</span>
              ) : null}
              <span className="t-row">
                <span className={`t-badge ${status.tone}`}>{status.text}</span>
                {l.paidQty > 0 ? (
                  <span className="t-badge is-ok">
                    {l.paidQty >= l.qty ? 'مدفوع' : `مدفوع ${l.paidQty}`}
                  </span>
                ) : null}
              </span>
            </div>
            <div className="rs-line-actions">
              {fresh && onQty ? (
                <Stepper
                  label={l.name}
                  value={l.qty}
                  min={1}
                  max={999}
                  disabled={busy}
                  onChange={(n) => n !== l.qty && onQty(l, n)}
                />
              ) : fresh ? (
                <span className="t-num">× {l.qty}</span>
              ) : null}
              {fresh && onNote ? (
                <button
                  type="button"
                  className="t-btn t-btn-ghost"
                  aria-label={`ملاحظة ${l.name}`}
                  onClick={() => onNote(l)}
                >
                  ملاحظة
                </button>
              ) : null}
              {fresh && onRemove ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  aria-label={`حذف ${l.name}`}
                  disabled={busy}
                  onClick={() => onRemove(l)}
                >
                  حذف
                </button>
              ) : null}
              {l.status === 'ready' && onServed ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  aria-label={`تم تقديم ${l.name}`}
                  disabled={busy}
                  onClick={() => onServed(l)}
                >
                  تم التقديم
                </button>
              ) : null}
              {!fresh && l.status !== 'cancelled' && l.qty > l.paidQty && onVoid ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  aria-label={`إلغاء ${l.name}`}
                  onClick={() => onVoid(l)}
                >
                  إلغاء
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
