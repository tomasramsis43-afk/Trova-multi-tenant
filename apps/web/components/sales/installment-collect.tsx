'use client';

import { compare } from '@trova/money';
import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { PRICE_RE } from '../inventory/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { latin, salesMessage, useLoad } from './common';
import { moneyAccounts, PLANS } from './installment-data';

/** Money on a plan: it goes to the oldest unpaid instalments. */
export function CollectDialog({
  planId,
  open,
  initial,
  onClose,
  onDone,
}: {
  planId: string;
  /** All that is still owed on the plan. */
  open: string;
  initial: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const accounts = useLoad(moneyAccounts, 'accounts');
  const [accountId, setAccount] = useState('');
  const [amount, setAmount] = useState(initial);
  // The same key on a retry, so a lost answer never takes the money twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const account = accountId || accounts.data?.[0]?.id || '';
  const value = latin(amount);
  const bad = !PRICE_RE.test(value) || compare(value, '0') <= 0 || compare(value, open) > 0;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${PLANS}/${planId}/collect`, {
        method: 'POST',
        body: { requestId, accountId: account, amount: value },
      });
      onDone();
    } catch (err) {
      setError(salesMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('تحصيل قسط')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
            {tr('إلغاء')}
          </button>
          <button
            type="button"
            className="t-btn t-btn-primary"
            disabled={busy || bad || !account}
            onClick={() => void save()}
          >
            {tr('تحصيل')}
          </button>
        </>
      }
    >
      {(error ?? accounts.error) ? <Alert tone="bad" title={error ?? accounts.error!} /> : null}
      <Field
        label={tr('المبلغ')}
        hint={tr('المتبقي {amount}', { amount: formatAmount(open) })}
        inputMode="decimal"
        dir="ltr"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        error={amount && bad ? tr('المبلغ أكبر من المتبقي أو غير صحيح') : null}
      />
      <SelectField
        label={tr('الحساب')}
        value={account}
        onChange={(e) => setAccount(e.target.value)}
      >
        {accounts.data?.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {a.nameAr}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}
