'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { RE, type Options } from './data';
import { money, useSave } from './dialogs';

/** Money in or out of a cash or bank account of the contract's branch. */
export function MoneyDialog({
  title,
  branchId,
  options,
  initial,
  path,
  extra,
  withAccount = true,
  onClose,
  onSaved,
}: {
  title: string;
  branchId: string;
  options: Options;
  initial: string;
  path: string;
  extra?: Record<string, string>;
  withAccount?: boolean;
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
  const valid = money(value) && Number(value) > 0 && (!withAccount || accountId !== '');

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() =>
            void save(() =>
              api(`${RE}/${path}`, {
                method: 'POST',
                body: {
                  requestId,
                  amount: value,
                  ...(withAccount ? { accountId } : {}),
                  ...extra,
                },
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
      {withAccount ? (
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
      ) : null}
    </Dialog>
  );
}
