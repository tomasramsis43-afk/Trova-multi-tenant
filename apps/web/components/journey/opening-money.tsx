'use client';

// A new company that spent before writing down what it started with shows a balance below zero.
// This books that starting money against capital, without a visit to the journal.
import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { AccountOptions, exact, loadAccounts, positive, useLoad } from '../purchases/common';
import { latin } from '../sales/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { messageFor } from '../../lib/errors';
import { tr } from '../../lib/i18n';

export function OpeningMoney({ onDone }: { onDone: () => void }) {
  const { access } = useSession();
  const [open, setOpen] = useState(false);
  const may =
    access.subscription.writable &&
    access.modules.includes('accounting') &&
    can(access, 'accounting.accounts.view') &&
    can(access, 'accounting.journal.view') &&
    can(access, 'accounting.journal.create') &&
    can(access, 'accounting.journal.post');
  if (!may) return null;
  return (
    <>
      <button type="button" className="t-linkbtn" onClick={() => setOpen(true)}>
        {tr('كان معك فلوس قبل ما تبدأ؟ سجّلها')}
      </button>
      {open ? (
        <OpeningDialog
          // The figures are read again: a try whose answer was lost may have gone through.
          onClose={(tried) => {
            setOpen(false);
            if (tried) onDone();
          }}
        />
      ) : null}
    </>
  );
}

function OpeningDialog({ onClose }: { onClose: (tried: boolean) => void }) {
  const { access } = useSession();
  const currency = access.company.baseCurrency;
  const accounts = useLoad(loadAccounts);
  const [chosen, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [equityId, setEquity] = useState('');
  const tried = useRef(false);
  // The draft of a try whose answer was lost: the next one rewrites it instead of adding one.
  const draft = useRef<string | null>(null);

  const list = accounts.data ?? [];
  const money = list.filter((a) => a.type === 'asset' && /^110[12]/.test(a.code));
  const accountId = chosen || money[0]?.id || '';
  const equity = list.filter((a) => a.type === 'equity');
  // Without the capital account of the chart, the user says which one: never a silent pick.
  const standard = equity.find((a) => a.code === '3101');
  const capitalId = standard?.id ?? equityId;
  const value = amount.trim();
  const valid = Boolean(accountId && capitalId && positive(value) && exact(value, currency));
  const lacking = accounts.data && (money.length === 0 || equity.length === 0);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const body = {
      date: today(),
      memo: tr('الفلوس اللي بدأنا بيها'),
      lines: [
        { accountId, debit: value },
        { accountId: capitalId, credit: value },
      ],
    };
    tried.current = true;
    try {
      if (draft.current) {
        // An earlier try whose answer was lost may have posted it already.
        const was = await api<{ status: string }>(`/v1/accounting/journal/${draft.current}`);
        if (was.status === 'posted') return onClose(true);
        await api(`/v1/accounting/journal/${draft.current}`, { method: 'PUT', body });
      } else {
        draft.current = (
          await api<{ id: string }>('/v1/accounting/journal', { method: 'POST', body })
        ).id;
      }
      const r = await api<{ status: 'posted' | 'pending_approval' }>(
        `/v1/accounting/journal/${draft.current}/post`,
        { method: 'POST', body: {} },
      );
      if (r.status === 'pending_approval') return setWaiting(true);
      onClose(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'AWAITING_APPROVAL') return setWaiting(true);
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('الفلوس اللي بدأت بيها')}
      onClose={() => onClose(tried.current)}
      footer={
        <>
          <button
            type="button"
            className="t-btn t-btn-ghost"
            onClick={() => onClose(tried.current)}
          >
            {waiting ? tr('إغلاق') : tr('إلغاء')}
          </button>
          {waiting ? null : (
            <button
              type="submit"
              form="opening-money"
              className="t-btn t-btn-primary"
              disabled={busy || !valid}
            >
              {tr('سجّلها')}
            </button>
          )}
        </>
      }
    >
      <form id="opening-money" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {error ? <Alert tone="bad" title={error} /> : null}
        {waiting ? (
          <Alert tone="info" title={tr('أُرسل القيد للموافقة. يُرحَّل بعد اعتماده.')} />
        ) : null}
        {lacking ? (
          <Alert tone="warn" title={tr('لا يوجد حساب صندوق أو بنك أو رأس مال في دليل الحسابات.')} />
        ) : null}
        {accounts.error ? <Alert tone="bad" title={accounts.error} /> : null}
        <SelectField
          label={tr('موجودة فين؟')}
          value={accountId}
          onChange={(e) => setAccount(e.target.value)}
        >
          <AccountOptions accounts={money} />
        </SelectField>
        {!standard && equity.length ? (
          <SelectField
            label={tr('تتسجل على أي حساب؟')}
            value={equityId}
            onChange={(e) => setEquity(e.target.value)}
          >
            <AccountOptions accounts={equity} />
          </SelectField>
        ) : null}
        <Field
          label={tr('المبلغ ({currency})', { currency })}
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(latin(e.target.value))}
          autoFocus
        />
        <p className="t-muted" style={{ margin: 0 }}>
          {tr('بتتسجل رأس مال، ومن غيرها «معك اليوم» بيطلع بالسالب.')}
        </p>
      </form>
    </Dialog>
  );
}
