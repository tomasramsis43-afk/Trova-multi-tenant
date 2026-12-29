'use client';

import Link from 'next/link';
import { useState } from 'react';
import { div, mul, compare, roundToCurrency, sub } from '@trova/money';
import { api } from '../../lib/api';
import { currencyLabel } from '../../lib/format';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { DialogButtons, errorText, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { BillBreakdown, blocks, Refused } from './bill-breakdown';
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
  const [insured, setInsured] = useState<boolean | null>(null);
  const [approval, setApproval] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const amount = typed ?? fee.data?.fee ?? '';
  // The main cash box, unless another is picked.
  const picked =
    account ||
    (fee.data?.accounts.find((a) => a.code === '1101') ?? fee.data?.accounts[0])?.id ||
    '';
  const policy = fee.data?.policy ?? null;
  // An insured patient is billed to the insurer unless the desk says otherwise.
  const resend = Boolean(fee.data?.resend);
  const ended = Boolean(policy?.ended);
  const useInsurance = Boolean(
    policy && !policy.expired && !ended && (resend || (insured ?? true)),
  );
  const typedOk = /^\d{1,12}(\.\d{1,3})?$/.test(amount) && Number(amount) > 0;
  const currency = access.company.baseCurrency;
  // A server with contracts prices a typed fee itself; an older one sends no `bill` at all.
  const ask =
    fee.data?.bill !== undefined && policy && !resend && typed !== null && typedOk ? typed : '';
  const priced = useLoad(
    async () =>
      ask ? await api<FeePreview>(`${CLN}/appointments/${appointmentId}/fee?amount=${ask}`) : null,
    `${appointmentId}:${ask}`,
    CLINIC_ERRORS,
  );
  const current = !ask ? fee.data?.bill : priced.data?.bill?.list === ask ? priced.data.bill : null;
  const pricing = Boolean(ask) && !current;
  const bill = useInsurance && !resend && current?.contract ? current : undefined;
  let patientShare = amount;
  if (resend) patientShare = '0';
  else if (bill) patientShare = bill.patient;
  else if (useInsurance && typedOk) {
    patientShare = roundToCurrency(div(mul(amount, String(policy!.percent)), '100', 6), currency);
    if (policy!.max !== null && compare(patientShare, policy!.max) > 0) {
      patientShare = roundToCurrency(policy!.max, currency);
    }
  }
  const cashNeeded = !useInsurance || (typedOk && compare(patientShare, '0') > 0);
  const valid = typedOk && (!cashNeeded || Boolean(picked));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/appointments/${appointmentId}/fee`, {
        method: 'POST',
        body: {
          amount,
          ...(cashNeeded ? { accountId: picked } : {}),
          ...(useInsurance
            ? {
                insured: true,
                patientShare,
                ...(bill ? { billed: bill.billed } : {}),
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
      title={tr('تحصيل رسوم الكشف')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={
            busy ||
            !valid ||
            Boolean(fee.data?.collected) ||
            (resend && !useInsurance) ||
            (useInsurance && (pricing || Boolean(bill?.notCovered) || blocks(bill)))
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
            <b>{fee.data.patient}</b> · {fee.data.doctor}
          </p>
          {fee.data.collected ? <Alert tone="info" title={tr('القيمة محصّلة من قبل')} /> : null}
          {resend ? (
            <Alert
              tone="warn"
              title={tr('أُلغيت مطالبة التأمين. يمكن إرسالها إلى الشركة من جديد.')}
            />
          ) : null}
          {policy ? (
            policy.expired ? (
              <Alert tone="warn" title={tr('وثيقة التأمين منتهية، التحصيل على المريض')} />
            ) : ended ? (
              <Refused why="CONTRACT_ENDED" />
            ) : (
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={useInsurance}
                  disabled={resend}
                  onChange={(e) => setInsured(e.target.checked)}
                />
                {tr('على التأمين')}: {policy.insurer}
              </label>
            )
          ) : null}
          {useInsurance ? (
            <Field
              label={tr('رقم الموافقة (اختياري)')}
              dir="ltr"
              maxLength={50}
              value={approval}
              onChange={(e) => setApproval(latin(e.target.value))}
            />
          ) : null}
          {bill?.notCovered ? <Refused why="NOT_COVERED" /> : null}
          {useInsurance && typedOk && !pricing && !bill?.notCovered ? (
            <p>
              {tr('على المريض')}: <b>{patientShare}</b> · {tr('على التأمين')}:{' '}
              <b>{bill ? bill.billed : sub(roundToCurrency(amount, currency), patientShare)}</b>
            </p>
          ) : null}
          {bill && !bill.notCovered ? <BillBreakdown bill={bill} /> : null}
          <Field
            label={`${tr('المبلغ')} (${currencyLabel(access.company.baseCurrency)})`}
            hint={tr('شامل الضريبة')}
            inputMode="decimal"
            dir="ltr"
            value={amount}
            readOnly={fee.data.fixed}
            onChange={(e) => setTyped(latin(e.target.value))}
          />
          {cashNeeded ? (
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
          {error ? <Link href="/clinic/doctors">{tr('إعدادات التحصيل')}</Link> : null}
        </>
      )}
    </Dialog>
  );
}
