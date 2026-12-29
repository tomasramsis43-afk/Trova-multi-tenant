'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { PAYOUT_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, grid, Pending, useLoad } from '../purchases/common';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import {
  ENTRY,
  money,
  PAY,
  type Account,
  type Settlement,
  type Statement,
  type StatementItem,
} from './payout-data';
import { ShareLines } from './payout-lines';
import { SettlementPaper } from './payout-paper';

export type EntryKind = 'payment' | 'bonus' | 'deduction' | 'opening';

/** A payment, bonus, deduction or opening balance of one doctor. */
export function EntryDialog({
  statement: s,
  kind,
  onClose,
  onDone,
}: {
  statement: Statement;
  kind: EntryKind;
  onClose: () => void;
  onDone: () => void;
}) {
  const accounts = s.accounts!;
  const [requestId] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [account, setAccount] = useState(
    kind === 'bonus' || kind === 'deduction' ? (accounts.last.expense ?? '') : '',
  );
  const [payable, setPayable] = useState(accounts.last.payable ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsReason = kind === 'bonus' || kind === 'deduction';
  const valid =
    /^\d{1,12}(\.\d{1,2})?$/.test(amount) &&
    Number(amount) > 0 &&
    account !== '' &&
    (kind === 'payment' || payable !== '') &&
    (!needsReason || note.trim() !== '');

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${PAY}/${s.doctor.id}/entries`, {
        method: 'POST',
        body: {
          requestId,
          kind,
          amount,
          date,
          accountId: account,
          ...(kind === 'payment' ? {} : { payableAccountId: payable }),
          ...(note.trim() ? { note: note.trim() } : {}),
        },
      });
      onDone();
    } catch (err) {
      setError(errorText(err, PAYOUT_ERRORS));
      setBusy(false);
    }
  }

  const select = (label: string, rows: Account[], value: string, set: (v: string) => void) => (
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
    <Dialog
      title={`${tr(ENTRY[kind])} · ${s.doctor.name}`}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void save()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div style={grid}>
        <Field
          label={tr('المبلغ')}
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(latin(e.target.value))}
          hint={
            kind === 'payment' ? (
              <>
                {tr('الرصيد المستحق')}: <bdi dir="ltr">{money(s.balance)}</bdi>
              </>
            ) : undefined
          }
        />
        <Field
          label={tr('التاريخ')}
          type="date"
          max={today()}
          value={date}
          onChange={(e) => e.target.value && setDate(e.target.value)}
        />
        {kind === 'payment'
          ? select(tr('من الصندوق أو البنك'), accounts.cash, account, setAccount)
          : kind === 'opening'
            ? select(tr('حساب الأرصدة الافتتاحية'), accounts.equity, account, setAccount)
            : select(tr('حساب المصروف'), accounts.expense, account, setAccount)}
        {kind === 'payment'
          ? null
          : select(tr('حساب المستحقات'), accounts.payable, payable, setPayable)}
        <Field
          label={needsReason ? tr('السبب') : tr('ملاحظة (اختياري)')}
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

/** Cancels a settlement or an entry by a reversing journal entry; the reason is kept. */
export function ReverseDialog({
  item,
  onClose,
  onDone,
}: {
  item: StatementItem;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reverse() {
    setBusy(true);
    setError(null);
    const what = item.type === 'settlement' ? 'settlements' : 'entries';
    try {
      await api(`${PAY}/${what}/${item.id}/reverse`, {
        method: 'POST',
        body: { reason: reason.trim() },
      });
      onDone();
    } catch (err) {
      setError(errorText(err, PAYOUT_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`${tr('إلغاء')}: ${tr(ENTRY[item.type])}`}
      onClose={onClose}
      footer={
        <DialogButtons
          label={tr('إلغاء بقيد عكسي')}
          onClose={onClose}
          onSave={() => void reverse()}
          disabled={busy || !reason.trim()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('السبب')}
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
      />
    </Dialog>
  );
}

export function SettlementDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const loaded = useLoad(() => api<Settlement>(`${PAY}/settlements/${id}`), id, PAYOUT_ERRORS);
  const s = loaded.data;
  return (
    <Dialog
      wide
      title={tr('تسوية مستحقات')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إغلاق')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={!s}
            onClick={() => window.print()}
          >
            {tr('طباعة')}
          </button>
        </>
      }
    >
      {!s ? (
        <Pending error={loaded.error} retry={loaded.reload} />
      ) : (
        <>
          <ShareLines lines={s.lines} />
          <p>
            {tr('الإجمالي')}:{' '}
            <b>
              <bdi dir="ltr">{money(s.total)}</bdi>
            </b>
          </p>
          <SettlementPaper settlement={s} />
        </>
      )}
    </Dialog>
  );
}
