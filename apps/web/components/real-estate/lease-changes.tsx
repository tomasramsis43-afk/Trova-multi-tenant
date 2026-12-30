'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { tr } from '../../lib/i18n';
import { latin } from '../inventory/common';
import { DialogButtons } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { RE, type Lease, type Options } from './data';
import { money, useSave } from './dialogs';

/** The parts of a running contract that may change; its dates are changed by renewing it. */
export function LeaseEditDialog({
  lease,
  options,
  onClose,
  onSaved,
}: {
  lease: Lease;
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [externalNo, setExternal] = useState(lease.externalNo ?? '');
  const [notes, setNotes] = useState(lease.notes ?? '');
  const [deposit, setDeposit] = useState(lease.deposit);
  const [taxCodeId, setTax] = useState(lease.taxCodeId);
  const { busy, error, save } = useSave(onSaved);
  const value = latin(deposit);
  return (
    <Dialog
      title={tr('تعديل العقد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || value === '' || !money(value)}
          onSave={() =>
            void save(() =>
              api(`${RE}/leases/${lease.id}`, {
                method: 'PATCH',
                body: {
                  externalNo: externalNo.trim() || null,
                  notes: notes.trim() || null,
                  deposit: value,
                  ...(taxCodeId === lease.taxCodeId ? {} : { taxCodeId }),
                },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{tr('الضريبة الجديدة تسري على الفواتير التي تصدر من الآن.')}</p>
      <Field
        label={tr('مبلغ الضمان (اختياري)')}
        inputMode="decimal"
        value={deposit}
        onChange={(e) => setDeposit(e.target.value)}
      />
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.some((t) => t.id === lease.taxCodeId) ? null : (
          <option value={lease.taxCodeId}>{tr('الضريبة الحالية')}</option>
        )}
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('رقم العقد في إيجار (اختياري)')}
        value={externalNo}
        maxLength={60}
        onChange={(e) => setExternal(e.target.value)}
      />
      <Field
        label={tr('شروط خاصة بالعقد (اختياري)')}
        value={notes}
        maxLength={500}
        onChange={(e) => setNotes(e.target.value)}
      />
    </Dialog>
  );
}

export function RepriceDialog({
  lease,
  onClose,
  onSaved,
}: {
  lease: Lease;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [from, setFrom] = useState(today());
  const [amount, setAmount] = useState(
    lease.installments.find((r) => !r.cancelled && (r.periodFrom ?? '') >= today())?.amount ??
      lease.amount,
  );
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  return (
    <Dialog
      title={tr('تغيير قيمة الإيجار')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy || !from || value === '' || !money(value) || Number(value) <= 0}
          onSave={() =>
            void save(() =>
              api(`${RE}/leases/${lease.id}/reprice`, {
                method: 'POST',
                body: { from, amount: value },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <p>{tr('تتغير الأقساط التي تبدأ من هذا التاريخ ولم تُفوتر أو يُحصَّل منها شيء.')}</p>
      <Field
        label={tr('من تاريخ')}
        type="date"
        value={from}
        onChange={(e) => setFrom(e.target.value)}
      />
      <Field
        label={tr('قيمة الدفعة شاملة الضريبة')}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
    </Dialog>
  );
}

/** The company's clauses, printed on every contract. */
export function TermsDialog({
  terms,
  onClose,
  onSaved,
}: {
  terms: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [text, setText] = useState(terms ?? '');
  const { busy, error, save } = useSave(onSaved);
  return (
    <Dialog
      title={tr('شروط العقد العامة')}
      wide
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          disabled={busy}
          onSave={() =>
            void save(() =>
              api(`${RE}/contract-terms`, {
                method: 'POST',
                body: { contractTerms: text.trim() || null },
              }),
            )
          }
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <div className="t-field">
        <label className="t-label" htmlFor="re-terms">
          {tr('تُطبع هذه الشروط في كل عقد إيجار')}
        </label>
        <textarea
          id="re-terms"
          className="t-input"
          rows={12}
          maxLength={6000}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
    </Dialog>
  );
}
