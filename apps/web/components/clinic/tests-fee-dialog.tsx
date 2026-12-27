'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel, formatAmount } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, SelectField } from '../ui';
import { CLN, useClinicAccess, type TestsFee } from './data';
import { tr } from '../../lib/i18n';

/** Takes the price of the requested tests. Their names stay off the desk and the invoice. */
export function TestsFeeDialog({
  appointmentId,
  onClose,
  onSaved,
}: {
  appointmentId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useClinicAccess();
  const fee = useLoad(
    () => api<TestsFee>(`${CLN}/appointments/${appointmentId}/tests-fee`),
    appointmentId,
    CLINIC_ERRORS,
  );
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked =
    account ||
    (fee.data?.accounts.find((a) => a.code === '1101') ?? fee.data?.accounts[0])?.id ||
    '';

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointments/${appointmentId}/tests-fee`, {
        method: 'POST',
        body: { accountId: picked, amount: fee.data!.total },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('تحصيل التحاليل')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !picked || !fee.data?.count}
          label={tr('تحصيل')}
          onSave={() => void submit()}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!fee.data ? (
        <Pending error={fee.error} retry={fee.reload} />
      ) : (
        <>
          <p>
            <b>{fee.data.patient}</b> · {tr('عدد الفحوص')}: {fee.data.count}
          </p>
          <p>
            {tr('المبلغ')}:{' '}
            <b>
              {formatAmount(fee.data.total, 2)} {currencyLabel(access.company.baseCurrency)}
            </b>
          </p>
          <SelectField
            label={tr('يدخل في')}
            value={picked}
            onChange={(e) => setAccount(e.target.value)}
          >
            {fee.data.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} {a.nameAr}
              </option>
            ))}
          </SelectField>
        </>
      )}
    </Dialog>
  );
}
