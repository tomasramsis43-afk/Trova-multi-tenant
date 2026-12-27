'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, useClinicAccess, type FeePreview } from './data';
import { tr } from '../../lib/i18n';

/** Takes the visit fee: the invoice and its receipt are made together. */
export function CollectDialog({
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
    () => api<FeePreview>(`${CLN}/appointments/${appointmentId}/fee`),
    appointmentId,
    CLINIC_ERRORS,
  );
  const [typed, setTyped] = useState<string | null>(null);
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = typed ?? fee.data?.fee ?? '';
  // The main cash box, unless another is picked.
  const picked =
    account ||
    (fee.data?.accounts.find((a) => a.code === '1101') ?? fee.data?.accounts[0])?.id ||
    '';
  const valid = /^\d{1,12}(\.\d{1,3})?$/.test(amount) && Number(amount) > 0 && Boolean(picked);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointments/${appointmentId}/fee`, {
        method: 'POST',
        body: { accountId: picked, amount },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('تحصيل قيمة الكشف')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !valid}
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
            <b>{fee.data.patient}</b> · {fee.data.doctor}
          </p>
          <Field
            label={`${tr('المبلغ')} (${currencyLabel(access.company.baseCurrency)})`}
            hint={tr('شامل الضريبة')}
            inputMode="decimal"
            dir="ltr"
            value={amount}
            readOnly={fee.data.fixed}
            onChange={(e) => setTyped(latin(e.target.value))}
          />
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
          {error ? <Link href="/clinic/doctors">{tr('إعدادات التحصيل')}</Link> : null}
        </>
      )}
    </Dialog>
  );
}
