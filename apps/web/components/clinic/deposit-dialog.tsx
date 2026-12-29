'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount, formatDate } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { latin } from '../inventory/common';
import { errorText, grid, Pending, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN, useClinicAccess, type Deposits } from './data';

/**
 * Money taken ahead of an inpatient's bill, from the desk's side: no medical word on it. It is
 * set against the invoice when the stay is collected.
 */
export function DepositDialog({
  admissionId,
  patient,
  admitted,
  onClose,
}: {
  admissionId: string;
  patient: string;
  admitted: boolean;
  onClose: () => void;
}) {
  const { may, writable } = useClinicAccess();
  const list = useLoad(
    () => api<Deposits>(`${CLN}/admissions/${admissionId}/deposits`),
    admissionId,
    CLINIC_ERRORS,
  );
  const [amount, setAmount] = useState('');
  const [account, setAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One number for one payment: sending it again after a lost answer books it once.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const accounts = list.data?.accounts ?? [];
  const picked = account || (accounts.find((a) => a.code === '1101') ?? accounts[0])?.id || '';
  const amountOk = /^\d{1,12}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0;

  async function send(path: string, sum: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/admissions/${admissionId}/${path}`, {
        method: 'POST',
        body: { requestId, accountId: picked, amount: sum },
      });
      setAmount('');
      setRequestId(crypto.randomUUID());
    } catch (err) {
      setError(errorText(err, CLINIC_ERRORS));
    }
    list.reload();
    setBusy(false);
  }

  return (
    <Dialog
      title={`${tr('الدفعة المقدمة')} · ${patient}`}
      onClose={onClose}
      footer={
        <button type="button" className="t-btn t-btn-ghost" onClick={onClose}>
          {tr('إغلاق')}
        </button>
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {!list.data ? (
        <Pending error={list.error} retry={list.reload} />
      ) : (
        <>
          {list.data.rows.length ? (
            <ul>
              {list.data.rows.map((d) => (
                <li key={d.receiptId}>
                  <b>{formatAmount(d.amount, 2)}</b>{' '}
                  <span className="t-muted">
                    {d.number} · {formatDate(d.date)}
                    {d.reversed
                      ? ` · ${tr('ملغي')}`
                      : ` · ${tr('المتبقي')}: ${formatAmount(d.left, 2)}`}
                  </span>{' '}
                  {writable && may('billing.adjust') && Number(d.left) > 0 ? (
                    <button
                      type="button"
                      className="t-linkbtn"
                      disabled={busy || !picked}
                      onClick={() => void send(`deposits/${d.receiptId}/refund`, d.left)}
                    >
                      {tr('رد المتبقي')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="t-muted">{tr('لا توجد دفعة مقدمة')}</p>
          )}
          <div style={grid}>
            {admitted && writable ? (
              <Field
                label={tr('مبلغ الدفعة المقدمة')}
                inputMode="decimal"
                dir="ltr"
                value={amount}
                onChange={(e) => setAmount(latin(e.target.value))}
              />
            ) : null}
            <SelectField
              label={tr('الصندوق أو البنك')}
              value={picked}
              onChange={(e) => setAccount(e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.nameAr}
                </option>
              ))}
            </SelectField>
          </div>
          {admitted && writable ? (
            <button
              type="button"
              className="t-btn t-btn-secondary"
              disabled={busy || !picked || !amountOk}
              onClick={() => void send('deposits', amount)}
            >
              {tr('استلام الدفعة المقدمة')}
            </button>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
