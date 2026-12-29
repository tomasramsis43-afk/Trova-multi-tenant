'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { PAYOUT_ERRORS } from '../../lib/messages/clinic';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Empty, Field, SelectField } from '../ui';
import { money, PAY, type Preview, type Statement } from './payout-data';
import { ShareLines } from './payout-lines';

/** The next settlement, line by line, and for a manager the button that books it. */
export function PayoutPreview({
  statement: s,
  writable,
  onSettled,
}: {
  statement: Statement;
  writable: boolean;
  onSettled: () => void;
}) {
  const [until, setUntil] = useState(today());
  const [expense, setExpense] = useState(s.accounts?.last.expense ?? '');
  const [payable, setPayable] = useState(s.accounts?.last.payable ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useLoad(
    async () => ({
      until,
      data: await api<Preview>(`${PAY}/${s.doctor.id}/preview?until=${until}`),
    }),
    `${until}:${s.balance}`,
    PAYOUT_ERRORS,
  );
  const data = preview.data?.until === until ? preview.data.data : null;

  async function settle(amount: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`${PAY}/${s.doctor.id}/settlements`, {
        method: 'POST',
        body: { until, amount, expenseAccountId: expense, payableAccountId: payable },
      });
      onSettled();
    } catch (err) {
      setError(errorText(err, PAYOUT_ERRORS));
    }
    preview.reload();
    setBusy(false);
  }

  const account = (
    label: string,
    rows: { id: string; code: string; name: string }[],
    value: string,
    set: (v: string) => void,
  ) => (
    <SelectField label={label} value={value} onChange={(e) => set(e.target.value)}>
      <option value="">{tr('اختر')}</option>
      {rows.map((a) => (
        <option key={a.id} value={a.id}>
          {a.code} · {a.name}
        </option>
      ))}
    </SelectField>
  );

  return (
    <section className="t-panel">
      <div className="t-panel-b" style={grid}>
        <Field
          label={tr('حتى تاريخ')}
          type="date"
          value={until}
          max={today()}
          onChange={(e) => e.target.value && setUntil(e.target.value)}
        />
        {s.accounts && writable
          ? account(tr('حساب المصروف'), s.accounts.expense, expense, setExpense)
          : null}
        {s.accounts && writable
          ? account(tr('حساب المستحقات'), s.accounts.payable, payable, setPayable)
          : null}
      </div>
      {error ? <Alert tone="bad" title={error} /> : null}
      {!data ? (
        <Pending error={preview.error} retry={preview.reload} />
      ) : !data.lines.length ? (
        <Empty title={tr('لا توجد مستحقات جديدة حتى هذا التاريخ')} icon="info" />
      ) : (
        <>
          {data.lines.some((l) => l.over) ? (
            <Alert
              tone="warn"
              title={tr('مجموع نسب الأطباء في عملية جراحية يتجاوز قيمتها. راجع القواعد.')}
            />
          ) : null}
          <ShareLines lines={data.lines} />
          <div className="t-panel-b t-row">
            <span>
              {tr('الإجمالي')}:{' '}
              <b>
                <bdi dir="ltr">{money(data.total)}</bdi>
              </b>
            </span>
            {s.accounts && writable ? (
              <button
                type="button"
                className="t-btn t-btn-primary t-push"
                disabled={busy || !expense || !payable || Number(data.total) === 0}
                onClick={() => void settle(data.total)}
              >
                {tr('اعتماد التسوية وتسجيل القيد')}
              </button>
            ) : null}
          </div>
          {s.settledUntil ? (
            <p className="t-panel-b t-muted">
              {tr('آخر تسوية حتى')} <bdi>{formatDate(s.settledUntil)}</bdi>
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
