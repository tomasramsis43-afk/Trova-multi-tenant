'use client';

import { useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { currencyLabel, formatAmount, formatDateTime } from '../../lib/format';
import { POS_ERRORS } from '../../lib/messages/pos';
import { checkoutReturn } from '../../lib/pos/checkout';
import type { PosConfig, ReceiptData } from '../../lib/pos/config';
import { findReturnable, priceReturn, unitsLeft, type ReturnableSale } from '../../lib/pos/returns';
import type { Call } from '../../lib/pos/shift';
import type { PosStore } from '../../lib/pos/store';
import { Dialog } from '../ui';

const REASONS = ['عيب في الصنف', 'صنف أو مقاس غير مناسب', 'خطأ في البيع', 'رغبة العميل'];

/** Goods brought back: find the receipt, choose what came back, hand the cash over. */
export function ReturnDialog({
  store,
  call,
  config,
  beforeFind,
  onDone,
  onFail,
  onClose,
}: {
  store: PosStore;
  call: Call;
  config: PosConfig;
  /** Sends what is waiting, so the server can find a sale made a moment ago. */
  beforeFind: () => Promise<void>;
  onDone: (number: string, data: ReceiptData) => void;
  onFail: (err: unknown) => void;
  onClose: () => void;
}) {
  const [number, setNumber] = useState('');
  const [sale, setSale] = useState<ReturnableSale | null>(null);
  const [units, setUnits] = useState<Record<number, number>>({});
  const [reason, setReason] = useState(REASONS[0]!);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const paying = useRef(false);

  const priced = sale ? priceReturn(sale, units, config.currency) : null;
  const nothingLeft = sale !== null && sale.lines.every((l) => unitsLeft(l) === 0);

  async function find() {
    if (busy || !number.trim()) return;
    setBusy(true);
    setError('');
    try {
      await beforeFind();
      setSale(await findReturnable(store, call, config, number));
      setUnits({});
    } catch (err) {
      setError((err instanceof ApiError && POS_ERRORS[err.code]) || messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    // A second press must not pay the same money twice.
    if (!sale || !priced || paying.current) return;
    paying.current = true;
    setBusy(true);
    try {
      const data: ReceiptData = {
        at: new Date().toISOString(),
        lines: priced.lines.map(({ name, qty, net, tax }) => ({ name, qty, net, tax })),
        returnOf: { number: sale.number, reason },
        discountPercent: '0',
        net: priced.net,
        tax: priced.tax,
        total: priced.total,
        tendered: '0',
        change: '0',
        companyName: config.companyName,
        vatNumber: config.vatNumber,
      };
      const saved = await checkoutReturn(store, {
        originalTxnId: sale.txnId,
        reason,
        lines: priced.lines.map((l) => ({ lineNo: l.lineNo, qty: String(l.qty) })),
        total: priced.total,
        receipt: data,
      });
      onDone(`${config.deviceCode}-${saved.seq}`, data);
    } catch (err) {
      onFail(err);
    }
  }

  const back = (
    <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
      رجوع
    </button>
  );

  if (!sale) {
    return (
      <Dialog
        title="مرتجع"
        onClose={onClose}
        footer={
          <>
            {back}
            <button
              type="button"
              className="t-btn t-btn-primary"
              disabled={!number.trim() || busy}
              aria-busy={busy}
              onClick={() => void find()}
            >
              بحث
            </button>
          </>
        }
      >
        <label className="t-label" htmlFor="return-number">
          رقم الفاتورة المطبوع على الإيصال
        </label>
        <input
          id="return-number"
          className="t-input t-num"
          dir="ltr"
          autoFocus
          autoComplete="off"
          placeholder={`${config.deviceCode}-125`}
          value={number}
          onChange={(e) => setNumber(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void find()}
        />
        {error ? (
          <p className="t-error" role="alert">
            {error}
          </p>
        ) : null}
      </Dialog>
    );
  }

  return (
    <Dialog
      wide
      title={`مرتجع من الفاتورة ${sale.number}`}
      onClose={onClose}
      footer={
        <>
          {back}
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!priced || busy}
            onClick={() => void confirm()}
          >
            رد المبلغ نقدًا
          </button>
        </>
      }
    >
      <p className="pos-muted" style={{ margin: 0 }}>
        تاريخ البيع <span className="t-num">{formatDateTime(sale.soldAt)}</span>
      </p>
      {nothingLeft ? (
        <p className="t-error" role="alert">
          كل أصناف هذه الفاتورة أُرجعت من قبل.
        </p>
      ) : null}
      <div className="pos-lines pos-return-lines">
        {sale.lines.map((l) => {
          const left = unitsLeft(l);
          const chosen = units[l.lineNo] ?? 0;
          const set = (n: number) =>
            setUnits((u) => ({ ...u, [l.lineNo]: Math.max(0, Math.min(left, n)) }));
          return (
            <div className="pos-line" key={l.lineNo}>
              <div>
                <b>{l.name}</b>
                <div className="pos-muted">
                  المباع <span className="t-num">{Number(l.qty)}</span>، المتاح للإرجاع{' '}
                  <span className="t-num">{left}</span>
                </div>
              </div>
              <div className="pos-qty">
                <button
                  type="button"
                  aria-label={`إنقاص مرتجع ${l.name}`}
                  disabled={chosen === 0}
                  onClick={() => set(chosen - 1)}
                >
                  −
                </button>
                <input
                  className="t-num"
                  inputMode="numeric"
                  aria-label={`كمية مرتجع ${l.name}`}
                  disabled={left === 0}
                  value={chosen}
                  onChange={(e) => set(Number(e.target.value.replace(/\D/g, '')) || 0)}
                />
                <button
                  type="button"
                  aria-label={`زيادة مرتجع ${l.name}`}
                  disabled={chosen >= left}
                  onClick={() => set(chosen + 1)}
                >
                  +
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <label className="t-label" htmlFor="return-reason">
        سبب الإرجاع
      </label>
      <select
        id="return-reason"
        className="t-select"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      >
        {REASONS.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <div className="pos-row pos-grand">
        <span>المبلغ المسترد</span>
        <span className="t-num" data-testid="refund">
          {formatAmount(priced?.total ?? '0')} <small>{currencyLabel(config.currency)}</small>
        </span>
      </div>
    </Dialog>
  );
}
