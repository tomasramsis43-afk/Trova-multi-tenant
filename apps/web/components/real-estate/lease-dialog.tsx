'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { tr } from '../../lib/i18n';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { QuickCustomer } from '../journey/quick-customer';
import { DialogButtons } from '../purchases/common';
import type { Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { FREQUENCIES, RE, type Lease, type Options, type Property, type Unit } from './data';
import { money, useSave } from './dialogs';

const dayAfter = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export function LeaseDialog({
  property,
  unit,
  renewOf,
  customers,
  options,
  onClose,
  onSaved,
}: {
  /** For a new contract. */
  property?: Property;
  unit?: Unit;
  /** For the next contract of one that is ending: the same unit and tenant. */
  renewOf?: Lease;
  customers: Customer[];
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const [added, setAdded] = useState<Customer[]>([]);
  const [quick, setQuick] = useState(false);
  const [customerId, setCustomer] = useState('');
  const [startDate, setStart] = useState(renewOf ? dayAfter(renewOf.endDate) : today());
  const [months, setMonths] = useState('12');
  const [frequency, setFrequency] = useState(String(renewOf?.frequencyMonths ?? 3));
  const [amount, setAmount] = useState(
    renewOf?.installments.filter((r) => !r.cancelled && r.periodFrom).at(-1)?.amount ??
      unit?.defaultRent ??
      '',
  );
  const [raise, setRaise] = useState(renewOf?.escalationPercent ?? '0');
  const [deposit, setDeposit] = useState(renewOf?.deposit ?? '');
  const exempt = options.taxCodes.find((t) => Number(t.rate) === 0);
  const taxed = options.taxCodes.find((t) => Number(t.rate) > 0);
  // Homes are usually exempt and commercial units taxed; the user decides.
  const [taxCodeId, setTax] = useState(
    options.taxCodes.find((t) => t.id === renewOf?.taxCodeId)?.id ??
      (unit?.kind === 'commercial' ? taxed : exempt)?.id ??
      options.taxCodes[0]?.id ??
      '',
  );
  const [externalNo, setExternal] = useState('');
  const [notes, setNotes] = useState(renewOf?.notes ?? '');
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  const held = latin(deposit);
  const length = latin(months);
  const percent = latin(raise);
  const all = [...customers, ...added];
  const valid =
    (renewOf || customerId !== '') &&
    /^\d{1,3}$/.test(length) &&
    Number(length) > 0 &&
    Number(length) % Number(frequency) === 0 &&
    money(value) &&
    Number(value) > 0 &&
    money(held) &&
    /^\d{1,3}(\.\d{1,2})?$/.test(percent) &&
    taxCodeId !== '';

  const submit = () =>
    save(() =>
      api(renewOf ? `${RE}/leases/${renewOf.id}/renew` : `${RE}/leases`, {
        method: 'POST',
        body: {
          ...(renewOf ? {} : { unitId: unit!.id, customerId }),
          notes: notes.trim() || null,
          startDate,
          months: Number(length),
          frequencyMonths: Number(frequency),
          amount: value,
          escalationPercent: percent,
          deposit: held || '0',
          taxCodeId,
          externalNo: externalNo.trim() || null,
        },
      }),
    );

  return (
    <Dialog
      title={
        renewOf
          ? tr('تجديد عقد {unit}', { unit: `${renewOf.property} - ${renewOf.unit}` })
          : tr('عقد إيجار {unit}', { unit: `${property!.name} - ${unit!.code}` })
      }
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {renewOf ? (
        <p>
          {tr('المستأجر')}: {renewOf.tenant}
        </p>
      ) : quick ? (
        <QuickCustomer
          onCreated={(c) => {
            setAdded((a) => [...a, c]);
            setCustomer(c.id);
            setQuick(false);
          }}
          onCancel={() => setQuick(false)}
        />
      ) : (
        <>
          <SelectField
            label={tr('المستأجر')}
            value={customerId}
            onChange={(e) => setCustomer(e.target.value)}
          >
            <option value="">{tr('اختر')}</option>
            {all.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameAr}
              </option>
            ))}
          </SelectField>
          {can(access, 'sales.customers.manage') ? (
            <button
              type="button"
              className="t-btn t-btn-ghost t-btn-sm"
              onClick={() => setQuick(true)}
            >
              {tr('مستأجر جديد')}
            </button>
          ) : null}
        </>
      )}
      <Field
        label={tr('بداية العقد')}
        type="date"
        value={startDate}
        onChange={(e) => setStart(e.target.value)}
      />
      <Field
        label={tr('مدة العقد بالشهور')}
        inputMode="numeric"
        value={months}
        onChange={(e) => setMonths(e.target.value)}
      />
      <SelectField
        label={tr('طريقة الدفع')}
        value={frequency}
        onChange={(e) => setFrequency(e.target.value)}
      >
        {Object.entries(FREQUENCIES).map(([k, v]) => (
          <option key={k} value={k}>
            {tr(v)}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('قيمة الدفعة شاملة الضريبة')}
        inputMode="decimal"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <Field
        label={tr('الزيادة السنوية %')}
        inputMode="decimal"
        value={raise}
        onChange={(e) => setRaise(e.target.value)}
      />
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('مبلغ الضمان (اختياري)')}
        inputMode="decimal"
        value={deposit}
        onChange={(e) => setDeposit(e.target.value)}
      />
      <Field
        label={tr('رقم العقد في إيجار (اختياري)')}
        value={externalNo}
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
