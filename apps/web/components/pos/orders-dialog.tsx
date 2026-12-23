'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import {
  lessTaken,
  orderTitle,
  unsettledLinks,
  type OrderLink,
  type TillOrder,
} from '../../lib/pos/orders';
import type { Call } from '../../lib/pos/shift';
import type { PosStore } from '../../lib/pos/store';
import { Dialog, Loading } from '../ui';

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
        else setError('لا يوجد في هذا الطلب ما يُدفع الآن.');
      }
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 0
          ? 'عرض الطلبات يحتاج إنترنت. تأكد من الاتصال ثم أعد المحاولة.'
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
        title={orderTitle(chosen)}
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
              كل الطلبات
            </button>
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={picked === 0 || busy}
              aria-busy={busy}
              onClick={() => void confirm()}
            >
              إضافة للسلة
            </button>
          </>
        }
      >
        {chosen.unsent ? (
          <p className="pos-message">
            في الطلب {chosen.unsent} صنف لم يُرسل للمطبخ، وهو غير محسوب هنا.
          </p>
        ) : null}
        <div className="pos-quick">
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setPick(allOf(chosen))}
          >
            الكل
          </button>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => setPick({})}>
            لا شيء
          </button>
          <span className="pos-muted">اختر جزءًا من الأصناف لتقسيم الحساب.</span>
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
                    <div className="pos-muted">{l.options.map((o) => o.name).join('، ')}</div>
                  ) : null}
                  <div className="pos-muted">
                    المطلوب دفعه <span className="t-num">{l.qty}</span>
                  </div>
                </div>
                <div className="pos-qty">
                  <button
                    type="button"
                    aria-label={`إنقاص ${l.name}`}
                    disabled={n === 0}
                    onClick={() => set(n - 1)}
                  >
                    −
                  </button>
                  <input
                    className="t-num"
                    inputMode="numeric"
                    aria-label={`كمية ${l.name}`}
                    value={n}
                    onChange={(e) => set(Number(e.target.value.replace(/\D/g, '')) || 0)}
                  />
                  <button
                    type="button"
                    aria-label={`زيادة ${l.name}`}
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
      title="طلبات المطعم"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-secondary" onClick={() => void load()}>
            تحديث
          </button>
          <button type="button" className="t-btn t-btn-primary" onClick={onClose}>
            إغلاق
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
              <b>{orderTitle(o)}</b>
              {o.customerName ? <span className="pos-muted">{o.customerName}</span> : null}
              <span className="pos-spacer" />
              <span className="pos-muted">
                <span className="t-num">{o.lines.reduce((a, l) => a + l.qty, 0)}</span> صنف
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="pos-empty">لا توجد طلبات بانتظار الدفع</p>
      )}
      {held ? <p className="pos-muted">أصناف المبيعات المعلّقة لا تظهر هنا.</p> : null}
    </Dialog>
  );
}
