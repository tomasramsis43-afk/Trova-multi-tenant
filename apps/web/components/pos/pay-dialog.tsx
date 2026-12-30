'use client';

import { compare, isZero, roundToCurrency, sub } from '@trova/money';
import { useState } from 'react';
import { formatAmount } from '../../lib/format';
import { parseAmount } from '../../lib/pos/amount';
import type { PaymentMethod } from '../../lib/pos/config';
import { Dialog } from '../ui';
import { tr } from '../../lib/i18n';
import { messageFor } from '../../lib/errors';

export interface Paid {
  payments: { methodId: string; name: string; amount: string; card?: string }[];
  /** Cash received, and handed back out of it. Zero when no cash was due. */
  tendered: string;
  change: string;
}

/** Takes the money: cash, one other method, or part of each. */
export function PayDialog({
  total,
  currency,
  methods,
  busy,
  onPay,
  onClose,
  cardBalance,
}: {
  total: string;
  currency: string;
  methods: PaymentMethod[];
  busy: boolean;
  onPay: (paid: Paid) => void;
  onClose: () => void;
  /** Asks the server what a card holds; it needs the connection. */
  cardBalance?: (code: string) => Promise<string>;
}) {
  const [methodId, setMethodId] = useState('');
  const [part, setPart] = useState('');
  const [tender, setTender] = useState('');
  const method = methods.find((m) => m.id === methodId);
  const [code, setCode] = useState('');
  const [found, setFound] = useState<{ code: string; balance: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const cardCode = code.replace(/\s+/g, '').toUpperCase();
  const balance = found?.code === cardCode ? found.balance : null;

  async function check() {
    if (cardCode.length < 4 || !cardBalance) return;
    setChecking(true);
    setLookupError(null);
    try {
      setFound({ code: cardCode, balance: await cardBalance(cardCode) });
    } catch (err) {
      setFound(null);
      setLookupError(messageFor(err));
    } finally {
      setChecking(false);
    }
  }

  // Left empty, the method pays for everything.
  const other = !method ? '0' : part.trim() === '' ? total : parseAmount(part);
  const otherOk =
    other !== null &&
    (!method || compare(other, '0') > 0) &&
    compare(other, total) <= 0 &&
    compare(other, roundToCurrency(other, currency)) === 0;
  const due = otherOk ? sub(total, other) : '0';
  const tendered = parseAmount(tender);
  const enough = tendered !== null && compare(tendered, due) >= 0;
  const covered = !method?.isGiftCard || (balance !== null && compare(balance, other ?? '0') >= 0);
  const ready = otherOk && covered && (isZero(due) || enough);

  const quick = [
    ...new Set(
      [due, ...[50, 100, 200].map((n) => String(Math.ceil(Number(due) / n) * n))].filter(
        (v) => compare(v, due) >= 0,
      ),
    ),
  ];
  function pay() {
    if (!ready || busy) return;
    const cash = isZero(due) ? '0' : tendered!;
    onPay({
      payments: method
        ? [
            {
              methodId: method.id,
              name: method.name,
              amount: other,
              ...(method.isGiftCard ? { card: cardCode } : {}),
            },
          ]
        : [],
      tendered: cash,
      change: sub(cash, due),
    });
  }
  const onEnter = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      pay();
    }
  };

  return (
    <Dialog
      title={methods.length ? tr('الدفع') : tr('دفع نقدي')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-secondary" onClick={onClose}>
            {tr('رجوع')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!ready || busy}
            onClick={pay}
          >
            {tr('تأكيد الدفع')}
          </button>
        </>
      }
    >
      <div className="pos-row pos-grand">
        <span>{tr('المطلوب', undefined, 'pay')}</span>
        <span className="t-num">{formatAmount(total)}</span>
      </div>
      {methods.length ? (
        <div className="pos-methods" role="group" aria-label={tr('طريقة الدفع')}>
          {[{ id: '', name: tr('نقدي') }, ...methods].map((m) => (
            <button
              type="button"
              key={m.id}
              className={`t-btn ${m.id === methodId ? 't-btn-primary' : 't-btn-secondary'}`}
              aria-pressed={m.id === methodId}
              onClick={() => {
                setMethodId(m.id);
                setPart('');
                setTender('');
                setCode('');
                setFound(null);
                setLookupError(null);
              }}
            >
              {m.name}
            </button>
          ))}
        </div>
      ) : (
        <p className="t-muted">
          {tr('هل سيدفع العميل بالبطاقة؟ يضيف المدير طريقة الدفع من «إدارة نقاط البيع».')}
        </p>
      )}
      {method ? (
        <>
          <label className="t-label" htmlFor="pay-part">
            {tr('المبلغ المدفوع عبر {name}', { name: method.name })}
          </label>
          <input
            id="pay-part"
            className="t-input t-num"
            inputMode="decimal"
            autoFocus
            key={method.id}
            value={part}
            placeholder={formatAmount(total)}
            aria-invalid={otherOk ? undefined : true}
            onChange={(e) => setPart(e.target.value)}
            onKeyDown={onEnter}
          />
          {method.isGiftCard ? (
            <>
              <label className="t-label" htmlFor="pay-card">
                {tr('رمز البطاقة أو جوال العميل')}
              </label>
              <div className="t-row">
                <input
                  id="pay-card"
                  className="t-input t-num"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (ready) pay();
                      else void check();
                    }
                  }}
                />
                <button
                  type="button"
                  className="t-btn t-btn-secondary"
                  disabled={checking || cardCode.length < 4}
                  onClick={() => void check()}
                >
                  {tr('التحقق من الرصيد')}
                </button>
              </div>
              {balance !== null ? (
                <p className={covered ? 'pos-muted' : 't-error'} role="status">
                  {tr('رصيد البطاقة {amount}', { amount: formatAmount(balance) })}
                  {covered ? '' : ` ${tr('لا يكفي للمبلغ.')}`}
                </p>
              ) : null}
              {lookupError ? (
                <p className="t-error" role="alert">
                  {lookupError}
                </p>
              ) : null}
            </>
          ) : null}
          {method.isGiftCard ? null : otherOk ? (
            <p className="pos-muted" style={{ margin: 0 }}>
              {isZero(due)
                ? tr(
                    'نفّذ العملية على جهاز الدفع أولًا، ثم أكّد هنا. اكتب مبلغًا أقل إذا كان جزء من الفاتورة نقدًا.',
                  )
                : tr('الباقي من الفاتورة يُدفع نقدًا.')}
            </p>
          ) : (
            <p className="t-error" role="alert">
              {tr('اكتب مبلغًا أكبر من صفر ولا يزيد على المطلوب.')}
            </p>
          )}
        </>
      ) : null}
      {otherOk && !isZero(due) ? (
        <>
          {method ? (
            <div className="pos-row pos-strong">
              <span>{tr('المطلوب نقدًا')}</span>
              <span className="t-num" data-testid="cash-due">
                {formatAmount(due)}
              </span>
            </div>
          ) : null}
          <label className="t-label" htmlFor="tender">
            {tr('المبلغ المستلم')}
          </label>
          <input
            id="tender"
            className="t-input t-num"
            inputMode="decimal"
            autoFocus={!method}
            value={tender}
            placeholder={formatAmount(due)}
            onChange={(e) => setTender(e.target.value)}
            onKeyDown={onEnter}
          />
          <div className="pos-quick">
            {quick.map((v) => (
              <button
                type="button"
                className="t-btn t-btn-secondary t-btn-sm t-num"
                key={v}
                onClick={() => setTender(v)}
              >
                {v === due ? tr('المبلغ بالضبط') : formatAmount(v)}
              </button>
            ))}
          </div>
          {tendered !== null ? (
            <div className={`pos-change ${enough ? 'is-ok' : 'is-bad'}`}>
              <span>{enough ? tr('الباقي للعميل') : tr('ناقص')}</span>
              <span className="t-num">
                {formatAmount(enough ? sub(tendered, due) : sub(due, tendered))}
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </Dialog>
  );
}
