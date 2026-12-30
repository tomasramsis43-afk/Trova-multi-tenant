'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { today } from '../../lib/ledger';
import { latin } from '../inventory/common';
import { DialogButtons, grid } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  MNT,
  PeopleOptions,
  TextArea,
  useMntSave,
  type Contract,
  type ContractOptions,
} from './data';

export const BILLING: [number, string][] = [
  [1, 'شهريًا'],
  [3, 'كل ثلاثة أشهر'],
  [6, 'كل ستة أشهر'],
  [12, 'سنويًا'],
];

const nextDay = (d: string) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
};

/** A new contract; `renewing` fills it from one that is running out. */
export function ContractDialog({
  options,
  renewing,
  onClose,
  onSaved,
}: {
  options: ContractOptions;
  renewing?: Contract;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const start = renewing ? nextDay(renewing.endDate) : today();
  const [customerId, setCustomer] = useState(renewing?.customer.id ?? '');
  const [branchId, setBranch] = useState(renewing?.branch.id ?? options.branches[0]?.id ?? '');
  const [title, setTitle] = useState(renewing?.title ?? '');
  const [startDate, setStart] = useState(start);
  const [months, setMonths] = useState('12');
  const [billing, setBilling] = useState(String(renewing?.billingMonths ?? 3));
  const [amount, setAmount] = useState(renewing?.amount ?? '');
  const [visitMonths, setVisits] = useState(String(renewing?.visitMonths ?? 3));
  const [firstVisit, setFirst] = useState(start);
  const [taxCodeId, setTax] = useState(renewing?.taxCode.id ?? options.taxCodes[0]?.id ?? '');
  const [assigneeId, setAssignee] = useState('');
  const [includesParts, setParts] = useState(renewing?.includesParts ?? false);
  const [notes, setNotes] = useState(renewing?.notes ?? '');
  const [chosen, setChosen] = useState<string[]>(renewing?.equipment.map((e) => e.id) ?? []);
  const { busy, failure, save } = useMntSave();

  const devices = options.equipment.filter((e) => e.customerId === customerId);
  const picked = chosen.filter((id) => devices.some((d) => d.id === id));
  const value = latin(amount);
  const valid =
    customerId !== '' &&
    branchId !== '' &&
    taxCodeId !== '' &&
    title.trim() !== '' &&
    picked.length > 0 &&
    /^\d{1,12}(\.\d{1,4})?$/.test(value) &&
    Number(value) > 0 &&
    Number(months) > 0 &&
    Number(months) % Number(billing) === 0;

  const submit = () =>
    save(async () => {
      const made = await api<{ id: string }>(`${MNT}/contracts`, {
        method: 'POST',
        body: {
          customerId,
          branchId,
          title: title.trim(),
          startDate,
          months: Number(months),
          billingMonths: Number(billing),
          amount: value,
          visitMonths: Number(visitMonths),
          firstVisit,
          includesParts,
          taxCodeId,
          assigneeId: assigneeId || null,
          notes: notes.trim() || null,
          equipmentIds: picked,
        },
      });
      onSaved(made.id);
    });

  return (
    <Dialog
      title={renewing ? tr('تجديد العقد') : tr('عقد صيانة جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void submit()}
          disabled={busy || !valid}
          label={tr('حفظ العقد')}
        />
      }
    >
      <FailureAlert failure={failure} />
      <div className="t-grid" style={grid}>
        <SelectField
          label={tr('العميل')}
          value={customerId}
          onChange={(e) => setCustomer(e.target.value)}
        >
          <option value="">{tr('اختر العميل')}</option>
          {options.customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.nameAr}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('عنوان العقد')}
          value={title}
          maxLength={150}
          onChange={(e) => setTitle(e.target.value)}
        />
        <SelectField
          label={tr('الفرع')}
          value={branchId}
          onChange={(e) => setBranch(e.target.value)}
        >
          {options.branches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </SelectField>
      </div>
      <fieldset className="t-field">
        <legend className="t-label">{tr('الأجهزة المشمولة')}</legend>
        {customerId && !devices.length ? (
          <p className="t-muted">
            {tr('لا توجد أجهزة مسجلة لهذا العميل. أضفها من «المعدات» أولًا.')}
          </p>
        ) : null}
        {devices.map((d) => (
          <label key={d.id} className="t-check">
            <input
              type="checkbox"
              checked={chosen.includes(d.id)}
              onChange={(e) =>
                setChosen((v) => (e.target.checked ? [...v, d.id] : v.filter((x) => x !== d.id)))
              }
            />
            {d.name} <span className="t-num t-muted">{d.code}</span>
          </label>
        ))}
      </fieldset>
      <div className="t-grid" style={grid}>
        <Field
          label={tr('بداية العقد')}
          type="date"
          value={startDate}
          onChange={(e) => {
            setStart(e.target.value);
            setFirst(e.target.value);
          }}
        />
        <Field
          label={tr('مدة العقد بالأشهر')}
          inputMode="numeric"
          value={months}
          onChange={(e) => setMonths(latin(e.target.value))}
        />
        <SelectField
          label={tr('السداد')}
          value={billing}
          onChange={(e) => setBilling(e.target.value)}
        >
          {BILLING.map(([n, text]) => (
            <option key={n} value={n}>
              {tr(text)}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('قيمة القسط شاملة الضريبة')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <SelectField
          label={tr('رمز الضريبة')}
          value={taxCodeId}
          onChange={(e) => setTax(e.target.value)}
        >
          {options.taxCodes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.nameAr}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={tr('الزيارات')}
          value={visitMonths}
          onChange={(e) => setVisits(e.target.value)}
        >
          {[1, 2, 3, 4, 6, 12].map((n) => (
            <option key={n} value={n}>
              {tr('زيارة كل {n} شهر', { n })}
            </option>
          ))}
        </SelectField>
        <Field
          label={tr('أول زيارة')}
          type="date"
          value={firstVisit}
          onChange={(e) => setFirst(e.target.value)}
        />
        <SelectField
          label={tr('الفني')}
          value={assigneeId}
          onChange={(e) => setAssignee(e.target.value)}
        >
          <PeopleOptions people={options.people} />
        </SelectField>
      </div>
      <label className="t-check">
        <input
          type="checkbox"
          checked={includesParts}
          onChange={(e) => setParts(e.target.checked)}
        />
        {tr('قطع الغيار مشمولة في قيمة العقد')}
      </label>
      <TextArea
        label={tr('شروط العقد وملاحظاته')}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
    </Dialog>
  );
}
