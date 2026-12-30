'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { HOTEL, type Group, type Options } from './data';
import { isMoney, useSave } from './dialogs';

/** One invoice for every room still in. */
export function GroupCheckoutDialog({
  group,
  options,
  onClose,
  onSaved,
  onStale,
}: {
  group: Group;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
  onStale: () => void;
}) {
  const [leaveNow, setLeaveNow] = useState(group.leaveNowTotal !== null);
  const total = leaveNow && group.leaveNowTotal ? group.leaveNowTotal : group.total;
  const accounts = options.branches.find((b) => b.id === group.branchId)?.accounts ?? [];
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const [onAccount, setOnAccount] = useState(false);
  const rest = Math.max(0, Number(total) - Number(group.deposits)).toFixed(2);
  const [amount, setAmount] = useState('0');
  const { busy, error, save } = useSave(onSaved, onStale);
  const paying = onAccount ? latin(amount) : rest;
  const valid =
    isMoney(paying) && Number(paying) <= Number(rest) && (Number(paying) === 0 || accountId !== '');

  return (
    <Dialog
      title={tr('مغادرة المجموعة بفاتورة واحدة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('تأكيد الخروج')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/groups/${group.id}/check-out`, {
                method: 'POST',
                body: {
                  total,
                  amount: paying,
                  ...(Number(paying) > 0 ? { accountId } : {}),
                  ...(onAccount ? { onAccount: true } : {}),
                  ...(leaveNow ? { leaveNow: true } : {}),
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {group.leaveNowTotal ? (
        <label className="t-row">
          <input
            type="checkbox"
            checked={leaveNow}
            onChange={(e) => setLeaveNow(e.target.checked)}
          />
          {tr('مغادرة مبكرة: احتساب حتى اليوم فقط')}
        </label>
      ) : null}
      <p>
        {tr('{n} غرف', { n: group.inside })} · {tr('الإجمالي')} {formatAmount(total)}
      </p>
      <p>
        {tr('مدفوع مقدمًا')} {formatAmount(group.deposits)} · {tr('المطلوب الآن')}{' '}
        {formatAmount(rest)}
      </p>
      {Number(rest) > 0 ? (
        <>
          <label className="t-row">
            <input
              type="checkbox"
              checked={onAccount}
              onChange={(e) => setOnAccount(e.target.checked)}
            />
            {tr('ترك المتبقي على حساب العميل')}
          </label>
          {onAccount ? (
            <Field
              label={tr('المدفوع الآن')}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          ) : null}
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
        </>
      ) : null}
    </Dialog>
  );
}
