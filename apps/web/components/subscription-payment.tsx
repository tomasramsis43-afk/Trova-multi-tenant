'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { messageFor } from '../lib/errors';
import { formatAmount, formatDateTime } from '../lib/format';
import { BILLING_INTERVAL, PAYMENT_STATUS } from '../lib/labels';
import type { CheckoutOptions, CheckoutPlan } from '../lib/types';
import { Alert, Field, SubmitButton } from './ui';
import { tr } from '../lib/i18n';

/** For display only; the server works out what is charged. */
const price = (p: CheckoutPlan, seats: number): string => {
  const cents = (v: string) => Math.round(Number(v) * 100);
  const extra = Math.max(0, seats - p.includedUsers);
  const full = cents(p.basePrice) + cents(p.perUserPrice) * extra;
  // The special discount, rounded as the server rounds it.
  const due = Math.round((full * (10_000 - cents(p.discountPercent ?? '0'))) / 10_000);
  return formatAmount((due / 100).toFixed(2));
};

/** Card payment on Paymob's page. Shows nothing until payment is set up for the company. */
export function SubscriptionPayment({ onPaid }: { onPaid: () => void }) {
  const [options, setOptions] = useState<CheckoutOptions | null>(null);
  const [planId, setPlanId] = useState('');
  const [seats, setSeats] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [returned, setReturned] = useState(false);

  const load = useCallback(async () => {
    try {
      setOptions(await api<CheckoutOptions>('/v1/subscription/checkout'));
    } catch (err) {
      // The API is deployed after the web app: until then there is nothing to show.
      if (!(err instanceof ApiError && err.status === 404)) setError(messageFor(err));
    }
  }, []);

  useEffect(() => {
    setReturned(new URLSearchParams(window.location.search).get('payment') === 'return');
    void load();
  }, [load]);

  // Back from the payment page: ask about the newest open payment without waiting to be told.
  const asked = useRef(false);
  const open = returned ? options?.payments.find((p) => p.status === 'pending') : undefined;
  useEffect(() => {
    if (!open || asked.current) return;
    asked.current = true;
    void api(`/v1/subscription/payments/${open.id}/check`, { method: 'POST' })
      .then(async () => {
        await load();
        onPaid();
      })
      // The button stays for another try.
      .catch(() => {});
  }, [open, load, onPaid]);

  if (!options) return error ? <Alert tone="bad" title={error} /> : null;
  if (!options.available && options.payments.length === 0) return null;

  const plan = options.plans.find((p) => p.id === planId) ?? options.plans[0];
  const count = plan ? Number(seats || plan.minSeats) : 0;
  const valid = plan && Number.isInteger(count) && count >= plan.minSeats && count <= plan.maxSeats;

  const pay = async (e: FormEvent) => {
    e.preventDefault();
    if (!plan || !valid) return;
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>('/v1/subscription/checkout', {
        method: 'POST',
        body: { planId: plan.id, seats: count },
      });
      window.location.assign(url);
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  };

  const check = async (id: string) => {
    setError(null);
    try {
      await api(`/v1/subscription/payments/${id}/check`, { method: 'POST' });
      await load();
      onPaid();
    } catch (err) {
      setError(messageFor(err));
    }
  };

  return (
    <>
      {returned ? (
        <Alert tone="info" title={tr('رجعت من صفحة الدفع')}>
          {tr(
            'يتفعّل الاشتراك عند وصول تأكيد الدفع. إن لم تتغير الحالة خلال دقيقة اضغط «تحقق من الدفع».',
          )}
        </Alert>
      ) : null}
      {error ? <Alert tone="bad" title={error} /> : null}
      {options.available ? (
        <section className="t-panel" style={{ marginBottom: 16 }}>
          <div className="t-panel-h">
            <b>{tr('الدفع بالبطاقة')}</b>
            {options.test ? (
              <span className="t-badge is-warn t-push">{tr('وضع تجريبي')}</span>
            ) : null}
          </div>
          <div className="t-panel-b">
            {options.blocked ? (
              <p>{tr('لتجديد هذا الاشتراك أو تغييره تواصل معنا من صفحة المساعدة.')}</p>
            ) : !plan ? (
              <p>{tr('لا توجد باقة متاحة للدفع حاليًا.')}</p>
            ) : (
              <form onSubmit={pay}>
                <div className="t-field">
                  <label className="t-label" htmlFor="pay-plan">
                    {tr('الباقة')}
                  </label>
                  <select
                    id="pay-plan"
                    className="t-select"
                    value={plan.id}
                    onChange={(e) => {
                      setPlanId(e.target.value);
                      setSeats('');
                    }}
                  >
                    {options.plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.nameAr} ({tr(BILLING_INTERVAL[p.billingInterval] ?? p.billingInterval)})
                      </option>
                    ))}
                  </select>
                </div>
                <Field
                  label={tr('عدد المستخدمين')}
                  type="number"
                  inputMode="numeric"
                  min={plan.minSeats}
                  max={plan.maxSeats}
                  value={seats || String(plan.minSeats)}
                  readOnly={plan.minSeats === plan.maxSeats}
                  onChange={(e) => setSeats(e.target.value)}
                  error={
                    valid
                      ? null
                      : tr('من {from} إلى {to}', { from: plan.minSeats, to: plan.maxSeats })
                  }
                />
                <p className="t-num">
                  {tr('المبلغ:')}{' '}
                  {valid ? `${price(plan, count)} ${plan.currency}` : tr('غير محدد')}
                  {Number(plan.discountPercent)
                    ? ` ${tr('(بعد خصم خاص {percent}%)', { percent: plan.discountPercent! })}`
                    : ''}
                </p>
                <SubmitButton busy={busy}>{tr('ادفع الآن')}</SubmitButton>
                <span className="t-hint">
                  {tr(
                    'تُدخل بيانات البطاقة في صفحة Paymob، ولا تصل إلى Trova. لا يوجد خصم تلقائي عند التجديد.',
                  )}
                </span>
              </form>
            )}
          </div>
        </section>
      ) : null}
      {options.payments.length > 0 ? (
        <section className="t-panel" style={{ marginBottom: 16 }}>
          <div className="t-panel-h">
            <b>{tr('المدفوعات')}</b>
          </div>
          <ul className="t-list">
            {options.payments.map((p) => {
              const st = PAYMENT_STATUS[p.status] ?? { text: p.status, tone: '' };
              return (
                <li key={p.id} className="t-list-row">
                  <div style={{ flex: 1 }}>
                    <span className="t-num">
                      {formatAmount(p.amount)} {p.currency}
                    </span>{' '}
                    <span className={`t-badge ${st.tone}`}>{tr(st.text)}</span>
                    {p.isTest ? <span className="t-faint"> {tr('تجريبي')}</span> : null}
                    {p.needsReview ? <span className="t-faint"> {tr('قيد المراجعة')}</span> : null}
                  </div>
                  <span className="t-faint t-num" style={{ fontSize: 12 }}>
                    {formatDateTime(p.createdAt)}
                  </span>
                  {p.status === 'pending' || p.status === 'failed' ? (
                    <button
                      type="button"
                      className="t-btn t-btn-secondary"
                      onClick={() => void check(p.id)}
                    >
                      {tr('تحقق من الدفع')}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </>
  );
}
