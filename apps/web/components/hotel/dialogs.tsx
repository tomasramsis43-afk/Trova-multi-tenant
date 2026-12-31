'use client';

import { useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { HOTEL_ERRORS } from '../../lib/messages/hotel';
import { latin } from '../inventory/common';
import { DialogButtons, errorText } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { HOTEL, type Options } from './data';

/** Sends one form; the dialog stays open with the reason when the server says no. */
export function useSave(onSaved: () => void, onStale?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onSaved();
    } catch (err) {
      setError(errorText(err, HOTEL_ERRORS));
      // The bill moved under the desk: show the new one.
      if (err instanceof ApiError && err.code === 'STAY_CHANGED') onStale?.();
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

export const isMoney = (v: string) => /^\d{1,12}(\.\d{1,4})?$/.test(v);

/** Money in or out of a cash or bank account of the stay's branch. */
export function MoneyDialog({
  title,
  branchId,
  options,
  initial,
  path,
  extra,
  onClose,
  onSaved,
}: {
  title: string;
  branchId: string;
  options: Options;
  initial: string;
  path: string;
  extra?: Record<string, string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const accounts = options.branches.find((b) => b.id === branchId)?.accounts ?? [];
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const [amount, setAmount] = useState(initial);
  // The same key on a retry, so a lost answer never takes the money twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  const valid = isMoney(value) && Number(value) > 0 && accountId !== '';

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/${path}`, {
                method: 'POST',
                body: { requestId, accountId, amount: value, ...extra },
              }),
            )
          }
          disabled={busy || !valid}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('المبلغ')}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        hint={initial ? tr('المتبقي {amount}', { amount: formatAmount(initial) }) : undefined}
      />
      <SelectField
        label={tr('الحساب')}
        value={accountId}
        onChange={(e) => setAccount(e.target.value)}
      >
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.code} {a.nameAr}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}
