'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  MNT,
  PeopleOptions,
  TextArea,
  useMntSave,
  type Equipment,
  type EquipmentRef,
  type Options,
  METER_UNIT,
} from './data';
import { tr } from '../../lib/i18n';

/** Adds equipment, or edits it sending only what changed. */
export function EquipmentDialog({
  equipment,
  onClose,
  onSaved,
}: {
  equipment?: Equipment;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const assets = useLoad(
    () => api<EquipmentRef[]>(`${MNT}/assets-options`),
    '',
    MAINTENANCE_ERRORS,
  );
  const [before] = useState(() => ({
    name: equipment?.name ?? '',
    code: equipment?.code ?? '',
    category: equipment?.category ?? '',
    branchId: equipment?.branch.id ?? '',
    location: equipment?.location ?? '',
    manufacturer: equipment?.manufacturer ?? '',
    model: equipment?.model ?? '',
    serialNo: equipment?.serialNo ?? '',
    purchasedOn: equipment?.purchasedOn?.slice(0, 10) ?? '',
    warrantyUntil: equipment?.warrantyUntil?.slice(0, 10) ?? '',
    assetId: equipment?.asset?.id ?? '',
    meterUnit: equipment?.meter?.unit ?? '',
    customerId: equipment?.customer?.id ?? '',
    responsibleId: equipment?.responsible?.userId ?? '',
    notes: equipment?.notes ?? '',
  }));
  const [form, setForm] = useState(before);
  const { busy, failure, save } = useMntSave();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  const branches = options.data?.branches ?? [];
  const branchId = form.branchId || (branches.length === 1 ? branches[0]!.id : '');
  const valid = Boolean(
    options.data && form.name.trim() && branchId && (!equipment || form.code.trim()),
  );
  const choices = assets.data ?? [];
  const current = equipment?.asset;
  const assetList =
    current && !choices.some((a) => a.id === current.id) ? [current, ...choices] : choices;

  const submit = () =>
    save(async () => {
      const values = { ...form, branchId };
      const entries = (Object.keys(values) as (keyof typeof values)[]).map(
        (k) => [k, values[k].trim()] as const,
      );
      if (!equipment) {
        const made = await api<{ id: string }>(`${MNT}/equipment`, {
          method: 'POST',
          body: Object.fromEntries(entries.filter(([, v]) => v)),
        });
        onSaved(made.id);
        return;
      }
      const body = Object.fromEntries(
        entries.filter(([k, v]) => v !== before[k]).map(([k, v]) => [k, v || null]),
      );
      if (Object.keys(body).length) {
        await api(`${MNT}/equipment/${equipment.id}`, { method: 'PATCH', body });
      }
      onSaved(equipment.id);
    });

  const text = (key: keyof typeof form, label: string, type = 'text') => (
    <Field
      label={label}
      type={type}
      maxLength={200}
      value={form[key]}
      onChange={(e) => set({ [key]: e.target.value })}
    />
  );

  return (
    <Dialog
      wide
      title={equipment ? tr('تعديل المعدة') : tr('معدة جديدة')}
      onClose={onClose}
      footer={
        <DialogButtons onClose={onClose} disabled={busy || !valid} onSave={() => void submit()} />
      }
    >
      <FailureAlert failure={failure} />
      {!options.data ? (
        <Pending error={options.error} retry={options.reload} />
      ) : (
        <div style={grid}>
          {text('name', tr('اسم المعدة'))}
          <Field
            label={equipment ? tr('الرمز') : tr('الرمز (اختياري)')}
            hint={equipment ? undefined : tr('يُولَّد تلقائيًا إن تُرك فارغًا')}
            maxLength={40}
            value={form.code}
            onChange={(e) => set({ code: e.target.value })}
          />
          <Field
            label={tr('الفئة')}
            list="mnt-categories"
            maxLength={100}
            value={form.category}
            onChange={(e) => set({ category: e.target.value })}
          />
          <datalist id="mnt-categories">
            {options.data.categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          <SelectField
            label={tr('الفرع')}
            value={branchId}
            onChange={(e) => set({ branchId: e.target.value })}
          >
            <option value="">{tr('اختر الفرع')}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </SelectField>
          {text('location', tr('المكان داخل الفرع'))}
          <SelectField
            label={tr('المسؤول عنها')}
            value={form.responsibleId}
            onChange={(e) => set({ responsibleId: e.target.value })}
          >
            <PeopleOptions people={options.data.people} current={equipment?.responsible} />
          </SelectField>
          <SelectField
            label={tr('العميل صاحب المعدة')}
            value={form.customerId}
            onChange={(e) => set({ customerId: e.target.value })}
          >
            <option value="">{tr('معدة الشركة')}</option>
            {equipment?.customer &&
            !options.data.customers.some((c) => c.id === equipment.customer!.id) ? (
              <option value={equipment.customer.id}>{equipment.customer.nameAr}</option>
            ) : null}
            {options.data.customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nameAr}
              </option>
            ))}
          </SelectField>
          {text('manufacturer', tr('الشركة المصنعة'))}
          {text('model', tr('الطراز'))}
          {text('serialNo', tr('الرقم التسلسلي'))}
          {text('purchasedOn', tr('تاريخ الشراء'), 'date')}
          {text('warrantyUntil', tr('الضمان حتى'), 'date')}
          {/* A server not yet redeployed knows no meters. */}
          {equipment && equipment.meter === undefined ? null : (
            <SelectField
              label={tr('العداد')}
              value={form.meterUnit}
              onChange={(e) => set({ meterUnit: e.target.value })}
            >
              <option value="">{tr('بدون عداد')}</option>
              {Object.entries(METER_UNIT).map(([id, name]) => (
                <option key={id} value={id}>
                  {tr(name)}
                </option>
              ))}
            </SelectField>
          )}
          {assetList.length ? (
            <SelectField
              label={tr('الأصل الثابت المرتبط')}
              value={form.assetId}
              onChange={(e) => set({ assetId: e.target.value })}
            >
              <option value="">{tr('بدون')}</option>
              {assetList.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} {a.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          <TextArea
            label={tr('ملاحظات')}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
          />
        </div>
      )}
    </Dialog>
  );
}
