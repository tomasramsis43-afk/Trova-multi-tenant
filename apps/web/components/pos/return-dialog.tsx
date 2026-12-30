'use client';

import { useRef, useState } from 'react';
import { ApiError } from '../../lib/api';
import { messageFor } from '../../lib/errors';
import { currencyLabel, formatAmount, formatDateTime } from '../../lib/format';
import { POS_ERRORS } from '../../lib/messages/pos';
import { checkoutReturn } from '../../lib/pos/checkout';
import type { PaymentMethod, PosConfig, ReceiptData } from '../../lib/pos/config';
import { findReturnable, priceReturn, unitsLeft, type ReturnableSale } from '../../lib/pos/returns';
import type { Call } from '../../lib/pos/shift';
import type { PosStore } from '../../lib/pos/store';
import { Dialog } from '../ui';
import { tr, trx } from '../../lib/i18n';

const REASONS = ['عيب في الصنف', 'صنف أو مقاس غير مناسب', 'خطأ في البيع', 'رغبة العميل'];

/** Goods brought back: find the receipt, choose what came back, hand the money back. */
export function ReturnDialog({
  store,
  call,
  config,
  methods,
  beforeFind,
  onDone,
  onFail,
  onClose,
}: {
  store: PosStore;
  call: Call;
  config: PosConfig;
  /** Ways to hand the money back besides cash. */
  methods: PaymentMethod[];
  /** Sends what is waiting, so the server can find a sale made a moment ago. */
  beforeFind: () => Promise<void>;
  onDone: (number: string, data: ReceiptData) => void;
  onFail: (err: unknown) => void;
  onClose: () => void;
}) {
  const [number, setNumber] = useState('');
  const [sale, setSale] = useState<ReturnableSale | null>(null);
  const [units, setUnits] = useState<Record<number, number>>({});
  const [methodId, setMethodId] = useState('');
  const [reason, setReason] = useState(REASONS[0]!);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const paying = useRef(false);

  const priced = sale ? priceReturn(sale, units, config.currency) : null;
  const method = methods.find((m) => m.id === methodId);
  /** Paid in full from a gift card: the money goes back to that card and nowhere else. */
  const [toCard, setToCard] = useState(false);
  const nothingLeft = sale !== null && sale.lines.every((l) => unitsLeft(l) === 0);

  async function find() {
    if (busy || !number.trim()) return;
    setBusy(true);
    setError('');
    try {
      await beforeFind();
      const found = await findReturnable(store, call, config, number);
      setSale(found);
      // Back the way it came, unless the cashier says otherwise.
      setMethodId(found.methodId ?? '');
      setToCard(!!methods.find((m) => m.id === found.methodId)?.isGiftCard);
      setUnits({});
    } catch (err) {
      const own = err instanceof ApiError ? POS_ERRORS[err.code] : undefined;
      setError(own ? tr(own) : messageFor(err));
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
        lines: priced.lines.map(({ lineNo: _, ...l }) => l),
        ...(method ? { payments: [{ name: method.name, amount: priced.total }] } : {}),
        returnOf: { number: sale.number, reason },
        discountPercent: '0',
        net: priced.net,
        tax: priced.tax,
        total: priced.total,
        tendered: '0',
        change: '0',
        companyName: config.companyName,
        vatNumber: config.vatNumber,
        taxQr: config.taxQr,
        legalName: config.legalName,
      };
      const saved = await checkoutReturn(store, {
        originalTxnId: sale.txnId,
        reason,
        ...(method ? { methodId: method.id } : {}),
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
      {tr('رجوع')}
    </button>
  );

  if (!sale) {
    return (
      <Dialog
        title={tr('مرتجع')}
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
              {tr('بحث')}
            </button>
          </>
        }
      >
        <label className="t-label" htmlFor="return-number">
          {tr('رقم الفاتورة المطبوع على الإيصال')}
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
      title={tr('مرتجع من الفاتورة {number}', { number: sale.number })}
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
            {method ? tr('رد المبلغ عبر {name}', { name: method.name }) : tr('رد المبلغ نقدًا')}
          </button>
        </>
      }
    >
      <p className="pos-muted" style={{ margin: 0 }}>
        {tr('تاريخ البيع')} <span className="t-num">{formatDateTime(sale.soldAt)}</span>
      </p>
      {nothingLeft ? (
        <p className="t-error" role="alert">
          {tr('كل أصناف هذه الفاتورة أُرجعت من قبل.')}
        </p>
      ) : null}
      <div className="pos-lines pos-return-lines">
        {sale.lines.map((l) => {
          const left = unitsLeft(l);
          const chosen = units[l.lineNo] ?? 0;
          // A weighed pack comes back whole: one press takes it all, one gives it up. Stepping by
          // one would also leave float noise in the signed quantity, which the server refuses.
          const weighed = !Number.isInteger(Number(l.qty));
          const set = (n: number) =>
            setUnits((u) => ({ ...u, [l.lineNo]: Math.max(0, Math.min(left, n)) }));
          return (
            <div className="pos-line" key={l.lineNo}>
              <div>
                <b>{l.name}</b>
                {l.lotCode ? (
                  <>
                    {' '}
                    <bdi className="pos-muted t-num">{l.lotCode}</bdi>
                  </>
                ) : null}
                <div className="pos-muted">
                  {trx('المباع {sold}، المتاح للإرجاع {left}', {
                    sold: <span className="t-num">{Number(l.qty)}</span>,
                    left: <span className="t-num">{left}</span>,
                  })}
                </div>
              </div>
              <div className="pos-qty">
                <button
                  type="button"
                  aria-label={tr('إنقاص مرتجع {name}', { name: l.name })}
                  disabled={chosen === 0}
                  onClick={() => set(weighed ? 0 : chosen - 1)}
                >
                  −
                </button>
                <input
                  className="t-num"
                  inputMode="numeric"
                  aria-label={tr('كمية مرتجع {name}', { name: l.name })}
                  disabled={left === 0}
                  readOnly={weighed}
                  value={chosen}
                  onChange={(e) => set(Number(e.target.value.replace(/\D/g, '')) || 0)}
                />
                <button
                  type="button"
                  aria-label={tr('زيادة مرتجع {name}', { name: l.name })}
                  disabled={chosen >= left}
                  onClick={() => set(weighed ? left : chosen + 1)}
                >
                  +
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <label className="t-label" htmlFor="return-reason">
        {tr('سبب الإرجاع')}
      </label>
      <select
        id="return-reason"
        className="t-select"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      >
        {REASONS.map((r) => (
          <option key={r} value={r}>
            {tr(r)}
          </option>
        ))}
      </select>
      {methods.length ? (
        <>
          <label className="t-label" htmlFor="return-method">
            {tr('طريقة رد المبلغ')}
          </label>
          <select
            id="return-method"
            disabled={toCard}
            className="t-select"
            value={method ? methodId : ''}
            onChange={(e) => setMethodId(e.target.value)}
          >
            <option value="">{tr('نقدًا')}</option>
            {methods
              .filter((m) => !m.isGiftCard || toCard)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </>
      ) : null}
      <div className="pos-row pos-grand">
        <span>{tr('المبلغ المسترد')}</span>
        <span className="t-num" data-testid="refund">
          {formatAmount(priced?.total ?? '0')} <small>{currencyLabel(config.currency)}</small>
        </span>
      </div>
    </Dialog>
  );
}
