'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel, formatAmount } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, SelectField } from '../ui';
import { CLN, useClinicAccess, type TestsFee } from './data';
import { BillBreakdown, blocks, Refused } from './bill-breakdown';
import { InsuranceChoice } from './insurance-choice';
import { tr } from '../../lib/i18n';

const TITLE = {
  tests: 'تحصيل التحاليل',
  services: 'تحصيل الخدمات العلاجية',
  both: 'تحصيل التحاليل والخدمات العلاجية',
} as const;
const COUNT = { tests: 'عدد الفحوص', services: 'عدد الخدمات', both: 'عدد البنود' } as const;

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
  const [insured, setInsured] = useState(true);
  const [approval, setApproval] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked =
    account ||
    (fee.data?.accounts.find((a) => a.code === '1101') ?? fee.data?.accounts[0])?.id ||
    '';

  const insurance = fee.data?.insurance ?? null;
  const useInsurance = Boolean(insurance && insured);
  const toPay = (useInsurance ? insurance!.share : fee.data?.total) ?? '0';
  const needsCash = Number(toPay) > 0;
  const bill = useInsurance ? insurance!.bill : undefined;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointments/${appointmentId}/tests-fee`, {
        method: 'POST',
        body: {
          amount: toPay,
          ...(needsCash ? { accountId: picked } : {}),
          ...(useInsurance
            ? {
                insured: true,
                total: fee.data!.total,
                // Sent only when the contract speaks: an older server refuses unknown fields.
                ...(bill?.contract ? { billed: bill.billed } : {}),
                ...(approval.trim() ? { approvalNo: approval.trim() } : {}),
              }
            : {}),
        },
      });
      onSaved();
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={tr(TITLE[fee.data?.content ?? 'tests'])}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || (needsCash && !picked) || !fee.data?.count || blocks(bill)}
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
            <b>{fee.data.patient}</b> · {tr(COUNT[fee.data.content ?? 'tests'])}: {fee.data.count}
          </p>
          <p>
            {tr('المبلغ')}:{' '}
            <b>
              {formatAmount(fee.data.total, 2)} {currencyLabel(access.company.baseCurrency)}
            </b>
          </p>
          {useInsurance ? (
            <p>
              {tr('على المريض')}: <b>{formatAmount(toPay, 2)}</b>
            </p>
          ) : null}
          <Refused why={fee.data.refused} />
          <InsuranceChoice
            insurance={insurance}
            used={useInsurance}
            onUsed={setInsured}
            approval={approval}
            onApproval={setApproval}
          />
          <BillBreakdown bill={bill} />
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
