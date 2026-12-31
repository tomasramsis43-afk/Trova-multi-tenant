'use client';

import { allocate, compare, currencyDecimals, sub } from '@trova/money';
import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { monthsAfter } from '../../lib/installments';
import { PRICE_RE } from '../inventory/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { latin, salesMessage, useLoad, useMoney } from './common';
import { moneyAccounts, PLANS } from './installment-data';

/** Turns a draft invoice into a sale by instalments: it is posted and the plan is made. */
export function InstallmentDialog({
  invoiceId,
  total,
  date,
  onClose,
  onDone,
}: {
  invoiceId: string;
  total: string;
  date: string;
  onClose: () => void;
  onDone: (planId: string) => void;
}) {
  const { access } = useSession();
  const { currency } = useMoney();
  const receives = can(access, 'sales.receipts.create');
  const accounts = useLoad(
    () => (receives ? moneyAccounts() : Promise.resolve([])),
    String(receives),
  );
  const [form, setForm] = useState({
    down: '',
    accountId: '',
    count: '6',
    every: '1',
    firstDue: monthsAfter(date, 1),
    guarantorName: '',
    guarantorPhone: '',
    guarantorIdNo: '',
    notes: '',
  });
  // The same key on a retry, so a lost answer never sells twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const down = latin(form.down) || '0';
  const count = Number(latin(form.count));
  const every = Number(form.every);
  const downBad = !PRICE_RE.test(down) || compare(down, total) >= 0;
  const countBad = !Number.isInteger(count) || count < 1 || count > 600;
  const accountId = form.accountId || accounts.data?.[0]?.id || '';
  const needsAccount = !downBad && compare(down, '0') > 0;
  let parts: string[] = [];
  if (!downBad && !countBad) {
    parts = allocate(sub(total, down), Array<string>(count).fill('1'), currencyDecimals(currency));
  }
  const ready = !downBad && !countBad && !!form.firstDue && (!needsAccount || !!accountId);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const made = await api<{ id: string }>(PLANS, {
        method: 'POST',
        body: {
          requestId,
          invoiceId,
          downPayment: down,
          ...(needsAccount ? { accountId } : {}),
          count,
          frequencyMonths: every,
          firstDue: form.firstDue,
          guarantorName: form.guarantorName.trim() || null,
          guarantorPhone: form.guarantorPhone.trim() || null,
          guarantorIdNo: form.guarantorIdNo.trim() || null,
          notes: form.notes.trim() || null,
        },
      });
      onDone(made.id);
    } catch (err) {
      setError(salesMessage(err));
      setBusy(false);
    }
  }

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <Dialog
      title={tr('البيع بالتقسيط')}
      onClose={onClose}
      wide
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="submit"
            form="plan-form"
            className="t-btn t-btn-primary"
            disabled={busy || !ready}
          >
            {tr('ترحيل الفاتورة وحفظ الأقساط')}
          </button>
        </>
      }
    >
      <form id="plan-form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        <p>
          {tr('إجمالي الفاتورة')}: <b className="t-num">{formatAmount(total)}</b>
          <span className="t-sub">{tr('لزيادة مقابل التقسيط أضف سطر خدمة في الفاتورة أولًا.')}</span>
        </p>
        <Field
          label={tr('الدفعة المقدمة')}
          hint={tr('اتركها فارغة إن لم تكن هناك دفعة')}
          value={form.down}
          onChange={set('down')}
          inputMode="decimal"
          dir="ltr"
          disabled={!receives}
          error={downBad ? tr('أقل من إجمالي الفاتورة') : null}
        />
        {needsAccount ? (
          <SelectField label={tr('الحساب')} value={accountId} onChange={set('accountId')}>
            {accounts.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.nameAr}
              </option>
            ))}
          </SelectField>
        ) : null}
        <div className="t-row" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 120px' }}>
            <Field
              label={tr('عدد الأقساط')}
              value={form.count}
              onChange={set('count')}
              inputMode="numeric"
              dir="ltr"
              error={countBad ? tr('من 1 إلى 600') : null}
            />
          </div>
          <div style={{ flex: '1 1 120px' }}>
            <SelectField label={tr('كل')} value={form.every} onChange={set('every')}>
              <option value="1">{tr('شهر')}</option>
              <option value="2">{tr('شهرين')}</option>
              <option value="3">{tr('ثلاثة أشهر')}</option>
            </SelectField>
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <Field
              label={tr('أول قسط')}
              type="date"
              value={form.firstDue}
              min={date}
              onChange={set('firstDue')}
              required
            />
          </div>
        </div>
        {parts.length ? (
          <p className="t-muted">
            {tr('{n} قسط، أولها {amount} في {date}', {
              n: parts.length,
              amount: formatAmount(parts[0]!),
              date: formatDate(form.firstDue),
            })}
          </p>
        ) : null}
        <Field
          label={tr('اسم الكفيل')}
          value={form.guarantorName}
          onChange={set('guarantorName')}
        />
        <div className="t-row" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 160px' }}>
            <Field
              label={tr('جوال الكفيل')}
              value={form.guarantorPhone}
              onChange={set('guarantorPhone')}
              inputMode="tel"
              dir="ltr"
            />
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <Field
              label={tr('رقم هوية الكفيل')}
              value={form.guarantorIdNo}
              onChange={set('guarantorIdNo')}
              dir="ltr"
            />
          </div>
        </div>
        <Field label={tr('ملاحظات')} value={form.notes} onChange={set('notes')} maxLength={500} />
      </form>
    </Dialog>
  );
}
