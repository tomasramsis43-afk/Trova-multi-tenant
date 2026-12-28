'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel, formatAmount, formatDate } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, SelectField } from '../ui';
import { CLN, useClinicAccess, type StayFee } from './data';
import { tr } from '../../lib/i18n';

/** Takes what a finished stay costs. The reason and the operations stay off the desk. */
export function StayFeeDialog({
  admissionId,
  onClose,
  onSaved,
}: {
  admissionId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useClinicAccess();
  const fee = useLoad(
    () => api<StayFee>(`${CLN}/admissions/${admissionId}/fee`),
    admissionId,
    CLINIC_ERRORS,
  );
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked =
    account ||
    (fee.data?.accounts.find((a) => a.code === '1101') ?? fee.data?.accounts[0])?.id ||
    '';

  // Deposits may already cover the whole bill: then no money changes hands.
  const needsCash = Number(fee.data?.toPay ?? 0) > 0;

  const money = (v: string) =>
    `${formatAmount(v, 2)} ${currencyLabel(access.company.baseCurrency)}`;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/admissions/${admissionId}/fee`, {
        method: 'POST',
        body: { ...(picked ? { accountId: picked } : {}), amount: fee.data!.toPay },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr('تحصيل الإقامة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !fee.data || fee.data.total === '0' || (!picked && needsCash)}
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
            <b>{fee.data.patient}</b> · {formatDate(fee.data.admittedDay)} -{' '}
            {formatDate(fee.data.dischargedDay)}
          </p>
          <p>
            {tr('المبلغ')}: <b>{money(fee.data.total)}</b>
          </p>
          {Number(fee.data.deposit) > 0 ? (
            <p>
              {tr('من العربون')}: <b>{money(fee.data.deposit)}</b> · {tr('المطلوب دلوقتي')}:{' '}
              <b>{money(fee.data.toPay)}</b>
            </p>
          ) : null}
          {Number(fee.data.excess) > 0 ? (
            <p className="t-muted">
              {tr('للمريض باقي من العربون')}: {money(fee.data.excess)}
            </p>
          ) : null}
          {needsCash ? (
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
          ) : null}
        </>
      )}
    </Dialog>
  );
}
