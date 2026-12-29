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

export type OwnerAction = 'payout' | 'expense' | 'fee';

const TITLES = {
  payout: 'سداد مستحقات المالك',
  expense: 'مصروف على المالك',
  fee: 'خصم أتعاب الإدارة',
} as const;

/** Money leaving what is held for an owner. */
export function OwnerDialog({
  action,
  ownerId,
  branchId,
  options,
  available,
  feeDue,
  onClose,
  onSaved,
}: {
  action: OwnerAction;
  ownerId: string;
  branchId: string;
  options: Options;
  available: string;
  feeDue: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const accounts = options.branches.find((b) => b.id === branchId)?.accounts ?? [];
  const [accountId, setAccount] = useState(accounts[0]?.id ?? '');
  const [taxCodeId, setTax] = useState(options.taxCodes[0]?.id ?? '');
  // With a fee still to charge, the whole balance is not the owner's to take: nothing is filled in.
  const [amount, setAmount] = useState(
    action === 'payout' && Number(available) > 0 && Number(feeDue) <= 0 ? available : '',
  );
  const [note, setNote] = useState('');
  // The same key on a retry, so a lost answer never moves the money twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  const valid =
    accountId !== '' &&
    (action === 'fee'
      ? taxCodeId !== ''
      : money(value) && Number(value) > 0 && (action === 'payout' || note.trim() !== ''));

  const submit = () =>
    save(() =>
      api(`${RE}/owners/${ownerId}/${action}`, {
        method: 'POST',
        body: {
          requestId,
          branchId,
          accountId,
          ...(action === 'fee'
            ? { taxCodeId, expectedFee: feeDue }
            : { amount: value, note: note.trim() || null }),
        },
      }),
    );

  return (
    <Dialog
      title={tr(TITLES[action])}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {action === 'payout' && Number(feeDue) > 0 ? (
        <Alert
          tone="warn"
          title={tr('توجد أتعاب لم تُخصم: {amount} قبل الضريبة. اخصمها أولًا.', {
            amount: formatAmount(feeDue),
          })}
        />
      ) : null}
      {action === 'fee' ? (
        <>
          <p>{tr('الأتعاب المستحقة قبل الضريبة: {amount}', { amount: formatAmount(feeDue) })}</p>
          <SelectField
            label={tr('ضريبة الأتعاب')}
            value={taxCodeId}
            onChange={(e) => setTax(e.target.value)}
          >
            {options.taxCodes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.nameAr}
              </option>
            ))}
          </SelectField>
        </>
      ) : (
        <Field
          label={tr('المبلغ')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          hint={tr('المتاح للمالك {amount}', { amount: formatAmount(available) })}
        />
      )}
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
      {action !== 'fee' ? (
        <Field
          label={action === 'expense' ? tr('بيان المصروف') : tr('ملاحظة (اختياري)')}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      ) : null}
    </Dialog>
  );
}
