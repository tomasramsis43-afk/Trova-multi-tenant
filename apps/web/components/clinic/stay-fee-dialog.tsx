'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { currencyLabel, formatAmount, formatDate } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, SelectField } from '../ui';
import { CLN, useClinicAccess, type StayFee } from './data';
import { BillBreakdown, blocks, Refused } from './bill-breakdown';
import { InsuranceChoice } from './insurance-choice';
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
  const [insured, setInsured] = useState(true);
  const [approval, setApproval] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked =
    account ||
    (fee.data?.accounts.find((a) => a.code === '1101') ?? fee.data?.accounts[0])?.id ||
    '';

  // Deposits may already cover the whole bill: then no money changes hands.
  const insurance = fee.data?.insurance ?? null;
  const useInsurance = Boolean(insurance && insured);
  const view = useInsurance ? insurance! : fee.data;
  const needsCash = Number(view?.toPay ?? 0) > 0;
  const bill = useInsurance ? insurance!.bill : undefined;

  const money = (v: string) =>
    `${formatAmount(v, 2)} ${currencyLabel(access.company.baseCurrency)}`;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/admissions/${admissionId}/fee`, {
        method: 'POST',
        body: {
          amount: view!.toPay,
          ...(picked && needsCash ? { accountId: picked } : {}),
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
      title={tr('تحصيل رسوم القسم الداخلي')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={
            busy || !fee.data || fee.data.total === '0' || (!picked && needsCash) || blocks(bill)
          }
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
          {fee.data.orders ? (
            <p className="t-muted">
              {tr('تشمل الفاتورة تحاليل وأشعة وخدمات علاجية ({n}) بمبلغ {amount}', {
                n: fee.data.orders.count,
                amount: money(fee.data.orders.total),
              })}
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
          {useInsurance ? (
            <p>
              {tr('على المريض')}: <b>{money(insurance!.share)}</b>
            </p>
          ) : null}
          <BillBreakdown bill={bill} />
          {Number(view!.deposit) > 0 ? (
            <p>
              {tr('من الدفعة المقدمة')}: <b>{money(view!.deposit)}</b> · {tr('المطلوب الآن')}:{' '}
              <b>{money(view!.toPay)}</b>
            </p>
          ) : null}
          {Number(view!.excess) > 0 ? (
            <p className="t-muted">
              {tr('للمريض رصيد متبقٍّ من الدفعة المقدمة')}: {money(view!.excess)}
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
