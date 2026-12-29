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
import { FREQUENCIES, RE, type Options, type Property, type Unit } from './data';
import { money, useSave } from './dialogs';

export function LeaseDialog({
  property,
  unit,
  customers,
  options,
  onClose,
  onSaved,
}: {
  property: Property;
  unit: Unit;
  customers: Customer[];
  options: Options;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { access } = useSession();
  const [added, setAdded] = useState<Customer[]>([]);
  const [quick, setQuick] = useState(false);
  const [customerId, setCustomer] = useState('');
  const [startDate, setStart] = useState(today());
  const [months, setMonths] = useState('12');
  const [frequency, setFrequency] = useState('3');
  const [amount, setAmount] = useState(unit.defaultRent ?? '');
  const [raise, setRaise] = useState('0');
  const [deposit, setDeposit] = useState('');
  const exempt = options.taxCodes.find((t) => Number(t.rate) === 0);
  const taxed = options.taxCodes.find((t) => Number(t.rate) > 0);
  // Homes are usually exempt and commercial units taxed; the user decides.
  const [taxCodeId, setTax] = useState(
    (unit.kind === 'commercial' ? taxed : exempt)?.id ?? options.taxCodes[0]?.id ?? '',
  );
  const [externalNo, setExternal] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const value = latin(amount);
  const held = latin(deposit);
  const length = latin(months);
  const percent = latin(raise);
  const all = [...customers, ...added];
  const valid =
    customerId !== '' &&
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
      api(`${RE}/leases`, {
        method: 'POST',
        body: {
          unitId: unit.id,
          customerId,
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
      title={tr('عقد إيجار {unit}', { unit: `${property.name} - ${unit.code}` })}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} onSave={() => void submit()} disabled={busy || !valid} />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      {quick ? (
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
    </Dialog>
  );
}
