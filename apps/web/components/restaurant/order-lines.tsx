'use client';

import { LINE_STATUS, type OrderLine } from './data';
import { Stepper } from './stepper';
import { tr } from '../../lib/i18n';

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
  if (!lines.length) return <p className="rs-empty">{tr('لا توجد أصناف بعد. اختر من القائمة.')}</p>;
  return (
    <ul className="t-list">
      {lines.map((l) => {
        const status = LINE_STATUS[l.status];
        const fresh = l.status === 'new';
        const held = l.held && l.status === 'sent';
        return (
          <li key={l.id} className="t-list-row rs-line" data-status={l.status}>
            <div className="rs-line-main">
              <b>
                {fresh ? null : <span className="t-num">{l.qty}×</span>} {l.name}
              </b>
              {l.options.length ? (
                <span className="t-muted">{l.options.map((o) => o.name).join(tr('، '))}</span>
              ) : null}
              {l.note ? (
                <span className="t-muted">{tr('ملاحظة: {note}', { note: l.note })}</span>
              ) : null}
              {l.cancelReason ? (
                <span className="t-muted">
                  {tr('سبب الإلغاء: {reason}', { reason: l.cancelReason })}
                </span>
              ) : null}
              <span className="t-row">
                <span className={`t-badge ${held ? '' : status.tone}`}>
                  {tr(held ? 'مؤجل' : status.text)}
                </span>
                {l.paidQty > 0 ? (
                  <span className="t-badge is-ok">
                    {l.paidQty >= l.qty ? tr('مدفوع') : tr('مدفوع {n}', { n: l.paidQty })}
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
                  aria-label={tr('ملاحظة {name}', { name: l.name })}
                  onClick={() => onNote(l)}
                >
                  {tr('ملاحظة')}
                </button>
              ) : null}
              {fresh && onRemove ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  aria-label={tr('حذف {name}', { name: l.name })}
                  disabled={busy}
                  onClick={() => onRemove(l)}
                >
                  {tr('حذف')}
                </button>
              ) : null}
              {l.status === 'ready' && onServed ? (
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  aria-label={tr('تم تقديم {name}', { name: l.name })}
                  disabled={busy}
                  onClick={() => onServed(l)}
                >
                  {tr('تم التقديم', undefined, 'do')}
                </button>
              ) : null}
              {!fresh && l.status !== 'cancelled' && l.qty > l.paidQty && onVoid ? (
                <button
                  type="button"
                  className="t-btn t-btn-danger-quiet"
                  aria-label={tr('إلغاء {name}', { name: l.name })}
                  onClick={() => onVoid(l)}
                >
                  {tr('إلغاء')}
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
