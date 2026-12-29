'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { can } from '../../lib/nav';
import { useSession } from '../../lib/session';
import { latin } from '../inventory/common';
import { QuickCustomer } from '../journey/quick-customer';
import { DialogButtons } from '../purchases/common';
import type { Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { FREQUENCIES, RE, type Options, type Property, type Unit } from './data';
import { money, useSave } from './dialogs';

export function SaleDialog({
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
  const [date, setDate] = useState(today());
  const [price, setPrice] = useState('');
  const [down, setDown] = useState('');
  const [count, setCount] = useState('12');
  const [frequency, setFrequency] = useState('1');
  const [firstDue, setFirst] = useState('');
  const exempt = options.taxCodes.find((t) => Number(t.rate) === 0);
  const [taxCodeId, setTax] = useState(exempt?.id ?? options.taxCodes[0]?.id ?? '');
  const [externalNo, setExternal] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const value = latin(price);
  const paid = latin(down);
  const parts = latin(count);
  const all = [...customers, ...added];
  const valid =
    customerId !== '' &&
    money(value) &&
    Number(value) > 0 &&
    money(paid) &&
    Number(paid || '0') <= Number(value) &&
    /^\d{1,3}$/.test(parts) &&
    (Number(parts) > 0 || Number(paid || '0') === Number(value) || Number(paid || '0') === 0) &&
    taxCodeId !== '';

  const submit = () =>
    save(() =>
      api(`${RE}/sales`, {
        method: 'POST',
        body: {
          unitId: unit.id,
          customerId,
          date,
          price: value,
          downPayment: paid || '0',
          count: Number(parts),
          frequencyMonths: Number(frequency),
          ...(firstDue ? { firstDue } : {}),
          taxCodeId,
          externalNo: externalNo.trim() || null,
        },
      }),
    );

  return (
    <Dialog
      title={tr('بيع وحدة {unit}', { unit: `${property.name} - ${unit.code}` })}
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
            label={tr('المشتري')}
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
              {tr('مشتري جديد')}
            </button>
          ) : null}
        </>
      )}
      <Field
        label={tr('تاريخ البيع')}
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <Field
        label={tr('سعر البيع شامل الضريبة')}
        inputMode="decimal"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
      />
      <Field
        label={tr('الدفعة المقدمة (اختياري)')}
        inputMode="decimal"
        value={down}
        onChange={(e) => setDown(e.target.value)}
      />
      <Field
        label={tr('عدد الأقساط على الباقي')}
        inputMode="numeric"
        value={count}
        onChange={(e) => setCount(e.target.value)}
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
        label={tr('أول قسط (اختياري)')}
        type="date"
        value={firstDue}
        onChange={(e) => setFirst(e.target.value)}
      />
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      <p>
        {tr(
          'في السعودية يخضع بيع العقار لضريبة التصرفات العقارية لا لضريبة القيمة المضافة؛ راجع محاسبك.',
        )}
      </p>
      <Field
        label={tr('رقم الصك أو العقد (اختياري)')}
        value={externalNo}
        onChange={(e) => setExternal(e.target.value)}
      />
    </Dialog>
  );
}
