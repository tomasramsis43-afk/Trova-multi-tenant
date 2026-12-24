'use client';

import { compare } from '@trova/money';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import {
  claimedPercent,
  claimTotals,
  claimValue,
  isValueLine,
  lineValue,
  qtyAt,
  trim,
} from '../../lib/claims';
import type { Journey } from '../../lib/invoices';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { ConfirmDialog, latin, salesMessage, useMoney } from '../sales/common';
import type { Invoice } from '../sales/data';
import { ReminderDialog, type Reminder } from '../sales/reminder-dialog';
import { Alert, Field } from '../ui';
import type { Billing, Target } from './billing-data';
import { PROJECTS, type ProjectDetail } from './data';
import { tr } from '../../lib/i18n';

interface Made {
  kind: 'posted' | 'draft' | 'pending' | 'failed';
  invoiceId: string;
  number?: string;
  error?: string;
  mfa?: boolean;
}

const PERCENT = /^\d{1,3}(\.\d{1,4})?$/;
const QTY = /^\d{1,12}(\.\d{1,4})?$/;

/**
 * A new claim: how much of each line is done. It is created and then posted; once the draft
 * exists, nothing here makes a second one.
 */
export function ClaimForm({
  project,
  billing,
  target,
  taxRate,
  ready,
  focus,
  onDone,
}: {
  project: ProjectDetail;
  billing: Billing;
  target: Target;
  taxRate: string;
  ready: boolean;
  /** Opened from «مستخلص جديد»: brought into view. */
  focus: boolean;
  onDone: () => void;
}) {
  const { access } = useSession();
  const { money, currency } = useMoney();
  // Percent done, or the quantity done, as each line is measured.
  const [dones, setDones] = useState<Record<string, string>>({});
  const [advance, setAdvance] = useState('');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; mfa: boolean } | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const top = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) top.current?.scrollIntoView?.();
  }, [focus]);

  const mayPost = can(access, 'sales.invoices.post');
  const rows = billing.contract.map((l) => {
    // A line of so many metres is measured in metres; one of a value, in percent.
    const byQty = !isValueLine(l.qty);
    const min = byQty ? trim(l.claimedQty) : claimedPercent(l);
    const typed = dones[l.id] ?? min;
    const bad =
      typed !== '' &&
      (byQty
        ? !QTY.test(typed) || compare(typed, l.qty) > 0
        : !PERCENT.test(typed) || compare(typed, '100') > 0);
    const cumulativeQty = bad
      ? l.claimedQty
      : byQty
        ? typed === '' || compare(typed, l.claimedQty) < 0
          ? trim(l.claimedQty)
          : typed
        : qtyAt(typed, l);
    return {
      line: l,
      byQty,
      min,
      percent: byQty ? claimedPercent({ qty: l.qty, claimedQty: cumulativeQty }) : typed || min,
      typed,
      bad,
      cumulativeQty,
      more: compare(cumulativeQty, l.claimedQty) > 0,
      value: claimValue(cumulativeQty, l, currency),
    };
  });
  const advanceOk = !advance || /^\d{1,14}(\.\d{1,3})?$/.test(advance);
  const totals = claimTotals(
    rows.map((r) => r.value),
    taxRate,
    billing.retentionPercent,
    advanceOk ? advance : '',
    currency,
  );
  const due = rows.filter((r) => r.more);
  const valid =
    ready &&
    Boolean(project.customer) &&
    due.length > 0 &&
    advanceOk &&
    !rows.some((r) => r.bad) &&
    compare(totals.pays, '0') >= 0;

  const set = (id: string, v: string) => setDones((p) => ({ ...p, [id]: v }));

  async function approve() {
    setBusy(true);
    setError(null);
    let invoiceId: string;
    try {
      const r = await api<{ id: string; invoiceId: string }>(`${PROJECTS}/${project.id}/claims`, {
        method: 'POST',
        body: {
          ...target,
          ...(advance && compare(advance, '0') > 0 ? { advance } : {}),
          lines: due.map((d) => ({ contractLineId: d.line.id, cumulativeQty: d.cumulativeQty })),
        },
      });
      invoiceId = r.invoiceId;
    } catch (err) {
      setError({ text: salesMessage(err), mfa: needsTwoSteps(err) });
      setBusy(false);
      setAsking(false);
      // The answer may be lost and the draft made: what is claimed so far is read again.
      onDone();
      return;
    }
    // The draft exists from here on: whatever happens, this form does not send it again.
    let result: Made = { kind: 'draft', invoiceId };
    if (mayPost) {
      try {
        const p = await api<{ status: string; number?: string }>(
          `/v1/sales/invoices/${invoiceId}/post`,
          { method: 'POST' },
        );
        result =
          p.status === 'posted'
            ? { kind: 'posted', invoiceId, number: p.number }
            : { kind: 'pending', invoiceId };
      } catch (err) {
        result = { kind: 'failed', invoiceId, error: salesMessage(err), mfa: needsTwoSteps(err) };
      }
    }
    setMade(result);
    setDones({});
    setAdvance('');
    setAsking(false);
    setBusy(false);
    onDone();
  }

  async function send(m: Made) {
    setSendError(null);
    try {
      const [invoice, journey] = await Promise.all([
        api<Invoice>(`/v1/sales/invoices/${m.invoiceId}`),
        api<Journey>(`/v1/sales/invoices/${m.invoiceId}/journey`).catch(() => null),
      ]);
      setReminder({
        invoiceId: m.invoiceId,
        customer: project.customer?.nameAr ?? '',
        number: invoice.number ?? m.number ?? '',
        open: journey?.open ?? invoice.total,
        dueDate: invoice.dueDate,
      });
    } catch (err) {
      setSendError(salesMessage(err));
    }
  }

  return (
    <section className="t-panel" aria-labelledby="h-claim" ref={top}>
      <div className="t-panel-b t-stack">
        <h2 id="h-claim">{tr('مستخلص جديد')}</h2>
        {made ? (
          <Result
            made={made}
            customerId={project.customer?.id ?? ''}
            onSend={() => void send(made)}
            sendError={sendError}
            onAgain={() => setMade(null)}
          />
        ) : (
          <>
            <p className="t-muted">{tr('حدّد نسبة ما تم إنجازه من كل بند.')}</p>
            {rows.map((r) => (
              <div className="t-line" key={r.line.id}>
                <div className="t-row">
                  <b className="t-grow">{r.line.description}</b>
                  <span className="t-num">{money(r.value)}</span>
                </div>
                <div className="t-claim-row">
                  <input
                    type="range"
                    className="t-range"
                    min={0}
                    max={100}
                    step={5}
                    aria-label={tr('نسبة إنجاز {line}', { line: r.line.description })}
                    value={r.bad ? claimedPercent(r.line) : r.percent}
                    onChange={(e) =>
                      set(
                        r.line.id,
                        r.byQty
                          ? qtyAt(e.target.value, r.line)
                          : compare(e.target.value, r.min) < 0
                            ? r.min
                            : e.target.value,
                      )
                    }
                  />
                  <input
                    className="t-input t-num"
                    inputMode="decimal"
                    dir="ltr"
                    min={r.min}
                    max={r.byQty ? trim(r.line.qty) : 100}
                    aria-label={
                      r.byQty
                        ? tr('الكمية المنجزة من {line}', { line: r.line.description })
                        : tr('النسبة % لبند {line}', { line: r.line.description })
                    }
                    aria-invalid={r.bad ? true : undefined}
                    value={r.typed}
                    onChange={(e) => set(r.line.id, latin(e.target.value))}
                    onBlur={() => {
                      if (!r.bad && (r.typed === '' || compare(r.typed, r.min) < 0))
                        set(r.line.id, r.min);
                    }}
                  />
                </div>
                <span className="t-muted">
                  {tr('من {total}، وسبق استخلاص {percent}%', {
                    total: money(lineValue(r.line.qty, r.line.unitPrice)),
                    percent: claimedPercent(r.line),
                  })}
                </span>
                {r.byQty ? (
                  <span className="t-muted">
                    {tr('الكمية المنجزة {done} من {qty}', {
                      done: r.cumulativeQty,
                      qty: trim(r.line.qty),
                    })}
                  </span>
                ) : null}
                {r.bad ? (
                  <span className="t-error">
                    {r.byQty
                      ? tr('الكمية من 0 إلى {qty}.', { qty: trim(r.line.qty) })
                      : tr('النسبة من 0 إلى 100.')}
                  </span>
                ) : null}
              </div>
            ))}
            {compare(billing.advanceAvailable, '0') > 0 ? (
              <Field
                label={tr('خصم من الدفعة المقدمة')}
                hint={tr('المتاح: {amount}', { amount: money(billing.advanceAvailable) })}
                inputMode="decimal"
                dir="ltr"
                value={advance}
                error={advanceOk ? null : tr('مبلغ غير صحيح')}
                onChange={(e) => setAdvance(latin(e.target.value))}
              />
            ) : null}
            <dl className="t-sums">
              <div>
                <dt>{tr('قيمة الأعمال')}</dt>
                <dd className="t-num">{money(totals.work)}</dd>
              </div>
              <div>
                <dt>{tr('ضريبة {rate}%', { rate: taxRate })}</dt>
                <dd className="t-num">{money(totals.tax)}</dd>
              </div>
              {compare(totals.retention, '0') > 0 ? (
                <div>
                  <dt>{tr('محتجز {rate}%', { rate: billing.retentionPercent ?? '0' })}</dt>
                  <dd className="t-num">{money(`-${totals.retention}`)}</dd>
                </div>
              ) : null}
              {compare(totals.advance, '0') > 0 ? (
                <div>
                  <dt>{tr('دفعة مقدمة')}</dt>
                  <dd className="t-num">{money(`-${totals.advance}`)}</dd>
                </div>
              ) : null}
              <div className="is-total">
                <dt>{tr('العميل يدفع')}</dt>
                <dd className="t-num">{money(totals.pays)}</dd>
              </div>
            </dl>
            {!project.customer ? (
              <Alert tone="warn" title={tr('اختر عميلًا للمشروع أولًا.')} />
            ) : null}
            {error ? (
              <Alert tone="bad" title={error.text}>
                {error.mfa ? <TwoStepLink /> : null}
              </Alert>
            ) : null}
            <button
              type="button"
              className="t-btn t-btn-primary t-btn-lg"
              disabled={busy || !valid}
              onClick={() => setAsking(true)}
            >
              {mayPost ? tr('اعتمد المستخلص') : tr('احفظ المستخلص')}
            </button>
          </>
        )}
      </div>
      {asking ? (
        <ConfirmDialog
          title={mayPost ? tr('اعتمد المستخلص') : tr('احفظ المستخلص')}
          confirm={mayPost ? tr('نعم، اعتمده') : tr('نعم، احفظه')}
          busy={busy}
          onClose={() => setAsking(false)}
          onConfirm={() => void approve()}
        >
          {mayPost
            ? tr('المبلغ على العميل {amount}. بعد الاعتماد لا يمكن تعديل المستخلص.', {
                amount: money(totals.pays),
              })
            : tr('يُحفظ مسودة، ويعتمده من يملك صلاحية الترحيل.')}
        </ConfirmDialog>
      ) : null}
      {reminder ? <ReminderDialog reminder={reminder} onClose={() => setReminder(null)} /> : null}
    </section>
  );
}

const needsTwoSteps = (err: unknown) =>
  err instanceof ApiError && err.code === 'MFA_SETUP_REQUIRED';

function TwoStepLink() {
  return <Link href="/account/security">{tr('فعّل التحقق بخطوتين')}</Link>;
}

function Result({
  made,
  customerId,
  onSend,
  sendError,
  onAgain,
}: {
  made: Made;
  customerId: string;
  onSend: () => void;
  sendError: string | null;
  onAgain: () => void;
}) {
  const { access } = useSession();
  const href = `/sales/invoices/${made.invoiceId}`;
  return (
    <>
      {made.kind === 'posted' ? (
        <Alert
          tone="info"
          title={tr('اعتُمد المستخلص برقم {number}.', { number: made.number ?? '' })}
        />
      ) : made.kind === 'pending' ? (
        <Alert tone="info" title={tr('أُرسل المستخلص للموافقة، ويُعتمد بعد الموافقة عليه.')} />
      ) : made.kind === 'draft' ? (
        <Alert tone="info" title={tr('حُفظ المستخلص مسودة، ويحتاج إلى من يعتمده.')} />
      ) : (
        <Alert tone="bad" title={made.error}>
          {tr('المستخلص محفوظ مسودة ولم يُعتمد. افتح المسودة لاعتماده، ولا تنشئ غيره.')}{' '}
          {made.mfa ? <TwoStepLink /> : null}
        </Alert>
      )}
      {sendError ? <Alert tone="bad" title={sendError} /> : null}
      <div className="t-money-actions">
        {made.kind === 'posted' ? (
          <>
            <button type="button" className="t-btn t-btn-primary" onClick={onSend}>
              {tr('أرسله بالواتساب')}
            </button>
            <Link className="t-btn t-btn-secondary" href={href}>
              {tr('اطبعه')}
            </Link>
            {can(access, 'sales.receipts.create') ? (
              <Link
                className="t-btn t-btn-secondary"
                href={`/sales/receipts/new?customer=${customerId}&invoice=${made.invoiceId}`}
              >
                {tr('سجّل دفعة')}
              </Link>
            ) : null}
          </>
        ) : (
          <Link className="t-btn t-btn-primary" href={href}>
            {tr('افتح المسودة')}
          </Link>
        )}
        <button type="button" className="t-btn t-btn-ghost" onClick={onAgain}>
          {tr('تم')}
        </button>
      </div>
    </>
  );
}
