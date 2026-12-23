'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import {
  lessTaken,
  orderTitleText,
  unsettledLinks,
  type OrderLink,
  type TillOrder,
} from '../../lib/pos/orders';
import type { Call } from '../../lib/pos/shift';
import type { PosStore } from '../../lib/pos/store';
import { Dialog, Loading } from '../ui';
import { tr, trx } from '../../lib/i18n';

const allOf = (o: TillOrder) => Object.fromEntries(o.lines.map((l) => [l.id, l.qty]));

/** Open restaurant orders: pick one, then all of it or part of it (a split bill). */
export function OrdersDialog({
  store,
  call,
  orderId,
  beforeFetch,
  onPick,
  onClose,
}: {
  store: PosStore;
  call: Call;
  /** Opens straight on this order. */
  orderId?: string;
  /** Sends what is waiting, so the server knows what is already paid. */
  beforeFetch: () => Promise<void>;
  /** Answers why the order could not become the cart, or null when it did. */
  onPick: (order: TillOrder, pick: Record<string, number>) => Promise<string | null>;
  onClose: () => void;
}) {
  const [orders, setOrders] = useState<TillOrder[] | null>(null);
  const [chosen, setChosen] = useState<TillOrder | null>(null);
  const [pick, setPick] = useState<Record<string, number>>({});
  const [held, setHeld] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const wanted = useRef(orderId);

  const open = useCallback((o: TillOrder) => {
    setChosen(o);
    setPick(allOf(o));
    setError('');
  }, []);

  const load = useCallback(async () => {
    setError('');
    setOrders(null);
    try {
      await beforeFetch();
      const device = await store.loadDevice();
      // Read before asking: a sale that syncs meanwhile is still counted as paid.
      const unsent = unsettledLinks(await store.listSales());
      const aside = ((await store.getMeta<{ order?: OrderLink }[]>('held')) ?? []).flatMap((h) =>
        h.order ? [h.order] : [],
      );
      const list = await call<TillOrder[]>(`/v1/pos/devices/${device!.deviceId}/orders`);
      const left = lessTaken(list, [...unsent, ...aside]);
      setOrders(left);
      setHeld(aside.length > 0);
      if (wanted.current) {
        const found = left.find((o) => o.id === wanted.current);
        wanted.current = undefined;
        if (found) open(found);
        else setError(tr('لا يوجد في هذا الطلب ما يُدفع الآن.'));
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 0
          ? tr('عرض الطلبات يحتاج إنترنت. تأكد من الاتصال ثم أعد المحاولة.')
          : messageFor(err),
      );
    }
  }, [store, call, beforeFetch, open]);

  useEffect(() => {
    void load();
  }, [load]);

  async function confirm() {
    if (!chosen || busy) return;
    setBusy(true);
    try {
      const why = await onPick(chosen, pick);
      if (why) setError(why);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  const problem = error ? (
    <p className="t-error" role="alert">
      {error}
    </p>
  ) : null;

  if (chosen) {
    const picked = chosen.lines.reduce((a, l) => a + (pick[l.id] ?? 0), 0);
    return (
      <Dialog
        wide
        title={orderTitleText(chosen)}
        onClose={onClose}
        footer={
          <>
            <button
              type="button"
              className="t-btn t-btn-secondary"
              onClick={() => {
                setChosen(null);
                setError('');
              }}
            >
              {tr('كل الطلبات')}
            </button>
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={picked === 0 || busy}
              aria-busy={busy}
              onClick={() => void confirm()}
            >
              {tr('إضافة للسلة')}
            </button>
          </>
        }
      >
        {chosen.unsent ? (
          <p className="pos-message">
            {tr(
              'في الطلب {n} صنف لم يُرسل للمطبخ، وهو غير محسوب هنا.',
              { n: chosen.unsent },
              chosen.unsent === 1 ? 'one' : undefined,
            )}
          </p>
        ) : null}
        <div className="pos-quick">
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setPick(allOf(chosen))}
          >
            {tr('الكل')}
          </button>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => setPick({})}>
            {tr('لا شيء')}
          </button>
          <span className="pos-muted">{tr('اختر جزءًا من الأصناف لتقسيم الحساب.')}</span>
        </div>
        <div className="pos-lines pos-return-lines">
          {chosen.lines.map((l) => {
            const n = pick[l.id] ?? 0;
            const set = (v: number) =>
              setPick((p) => ({ ...p, [l.id]: Math.max(0, Math.min(l.qty, v)) }));
            return (
              <div className="pos-line" key={l.id}>
                <div>
                  <b>{l.name}</b>
                  {l.options.length ? (
                    <div className="pos-muted">{l.options.map((o) => o.name).join(tr('، '))}</div>
                  ) : null}
                  <div className="pos-muted">
                    {tr('المطلوب دفعه')} <span className="t-num">{l.qty}</span>
                  </div>
                </div>
                <div className="pos-qty">
                  <button
                    type="button"
                    aria-label={tr('إنقاص {name}', { name: l.name })}
                    disabled={n === 0}
                    onClick={() => set(n - 1)}
                  >
                    −
                  </button>
                  <input
                    className="t-num"
                    inputMode="numeric"
                    aria-label={tr('كمية {name}', { name: l.name })}
                    value={n}
                    onChange={(e) => set(Number(e.target.value.replace(/\D/g, '')) || 0)}
                  />
                  <button
                    type="button"
                    aria-label={tr('زيادة {name}', { name: l.name })}
                    disabled={n >= l.qty}
                    onClick={() => set(n + 1)}
                  >
                    +
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {problem}
      </Dialog>
    );
  }

  return (
    <Dialog
      wide
      title={tr('طلبات المطعم')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => void load()}>
            {tr('تحديث')}
          </button>
          <button type="button" className="t-btn t-btn-primary" onClick={onClose}>
            {tr('إغلاق')}
          </button>
        </>
      }
    >
      {problem}
      {orders === null ? (
        error ? null : (
          <Loading />
        )
      ) : orders.length ? (
        <div className="pos-lines pos-receipt-list">
          {orders.map((o) => (
            <button type="button" className="pos-receipt-row" key={o.id} onClick={() => open(o)}>
              <b>{orderTitleText(o)}</b>
              {o.customerName ? <span className="pos-muted">{o.customerName}</span> : null}
              <span className="pos-spacer" />
              <span className="pos-muted">
                {trx(
                  '{n} صنف',
                  { n: <span className="t-num">{o.lines.reduce((a, l) => a + l.qty, 0)}</span> },
                  o.lines.reduce((a, l) => a + l.qty, 0) === 1 ? 'one' : undefined,
                )}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="pos-empty">{tr('لا توجد طلبات بانتظار الدفع')}</p>
      )}
      {held ? <p className="pos-muted">{tr('أصناف المبيعات المعلّقة لا تظهر هنا.')}</p> : null}
    </Dialog>
  );
}
