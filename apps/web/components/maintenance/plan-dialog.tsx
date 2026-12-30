'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { today } from '../../lib/ledger';
import { MAINTENANCE_ERRORS } from '../../lib/messages/maintenance';
import { latin } from '../inventory/common';
import { DialogButtons, grid, Pending, useLoad } from '../purchases/common';
import { Dialog, Field, SelectField } from '../ui';
import {
  FailureAlert,
  METER_UNIT,
  MNT,
  PeopleOptions,
  TextArea,
  useMntSave,
  type Options,
  type Plan,
  type PlannedPart,
} from './data';
import { isReading } from './meter';
import { PlanParts } from './plan-parts';
import { UNIT_NAME, type Unit } from './format';
import { tr } from '../../lib/i18n';

const whole = (v: string, min: number, max: number) =>
  /^\d{1,3}$/.test(v) && Number(v) >= min && Number(v) <= max;

/** Adds a periodic plan, or edits one; `equipmentId` fixes the equipment of a new plan. */
export function PlanDialog({
  plan,
  equipmentId,
  onClose,
  onSaved,
}: {
  plan?: Plan;
  equipmentId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const options = useLoad(() => api<Options>(`${MNT}/options`), '', MAINTENANCE_ERRORS);
  const [before] = useState(() => ({
    equipmentId: plan?.equipment.id ?? equipmentId ?? '',
    title: plan?.title ?? '',
    instructions: plan?.instructions ?? '',
    every: String(plan?.every ?? 1),
    unit: (plan?.unit ?? 'month') as Unit,
    startsOn: plan?.startsOn.slice(0, 10) ?? today(),
    leadDays: String(plan?.leadDays ?? 0),
    fromCompletion: plan?.fromCompletion ?? true,
    assigneeId: plan?.assignee?.userId ?? '',
  }));
  const [form, setForm] = useState(before);
  const [meterEvery, setMeterEvery] = useState(plan?.meterEvery ?? '');
  const [parts, setParts] = useState<PlannedPart[]>(plan?.parts ?? []);
  const { busy, failure, save } = useMntSave();
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const meterUnit =
    plan?.meterUnit ??
    options.data?.equipment.find((e) => e.id === form.equipmentId)?.meterUnit ??
    null;
  const meterOk = !meterEvery || (isReading(meterEvery) && Number(meterEvery) > 0);
  // What changed of the meter and the parts; nothing on a server that knows neither.
  const extras = () => {
    const sent = parts.map((p) => ({ itemId: p.itemId, qty: p.qty }));
    const was = (plan?.parts ?? []).map((p) => ({ itemId: p.itemId, qty: p.qty }));
    return {
      ...(meterUnit && meterEvery !== (plan?.meterEvery ?? '')
        ? { meterEvery: meterEvery || null }
        : {}),
      ...(JSON.stringify(sent) !== JSON.stringify(was) ? { parts: sent } : {}),
    };
  };
  const valid = Boolean(
    options.data &&
    meterOk &&
    parts.every((p) => /^\d{1,10}(\.\d{1,4})?$/.test(p.qty) && Number(p.qty) > 0) &&
    form.equipmentId &&
    form.title.trim() &&
    whole(form.every, 1, 999) &&
    whole(form.leadDays, 0, 90) &&
    form.startsOn,
  );

  const submit = () =>
    save(async () => {
      const value = (key: keyof typeof form) => {
        if (key === 'every' || key === 'leadDays') return Number(form[key]);
        const v = form[key];
        return typeof v === 'string' ? v.trim() || null : v;
      };
      const keys = Object.keys(form) as (keyof typeof form)[];
      if (!plan) {
        await api(`${MNT}/plans`, {
          method: 'POST',
          body: {
            ...Object.fromEntries(
              keys.map((k) => [k, value(k)] as const).filter(([, v]) => v !== null),
            ),
            ...extras(),
          },
        });
      } else {
        // Only what changed: sending the start date again would move the next due date.
        const body = {
          ...Object.fromEntries(
            keys.filter((k) => form[k] !== before[k]).map((k) => [k, value(k)]),
          ),
          ...extras(),
        };
        if (Object.keys(body).length) {
          await api(`${MNT}/plans/${plan.id}`, { method: 'PATCH', body });
        }
      }
      onSaved();
    });

  return (
    <Dialog
      wide
      title={plan ? tr('تعديل خطة الصيانة') : tr('خطة صيانة دورية')}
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
          {plan || equipmentId ? null : (
            <SelectField
              label={tr('المعدة')}
              value={form.equipmentId}
              onChange={(e) => set({ equipmentId: e.target.value })}
            >
              <option value="">{tr('اختر المعدة')}</option>
              {options.data.equipment.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.code} {e.name}
                </option>
              ))}
            </SelectField>
          )}
          <Field
            label={tr('اسم الصيانة')}
            maxLength={200}
            value={form.title}
            onChange={(e) => set({ title: e.target.value })}
          />
          <Field
            label={tr('تتكرر كل')}
            inputMode="numeric"
            dir="ltr"
            value={form.every}
            error={whole(form.every, 1, 999) ? null : tr('من 1 إلى 999')}
            onChange={(e) => set({ every: latin(e.target.value) })}
          />
          <SelectField
            label={tr('وحدة التكرار')}
            value={form.unit}
            onChange={(e) => set({ unit: e.target.value as Unit })}
          >
            {Object.entries(UNIT_NAME).map(([key, name]) => (
              <option key={key} value={key}>
                {tr(name)}
              </option>
            ))}
          </SelectField>
          <Field
            label={plan ? tr('تاريخ البداية') : tr('تاريخ أول استحقاق')}
            hint={plan ? tr('تغييره يجعله الموعد القادم') : undefined}
            type="date"
            value={form.startsOn}
            onChange={(e) => set({ startsOn: e.target.value })}
          />
          <Field
            label={tr('إنشاء الأمر قبل الموعد بعدد أيام')}
            inputMode="numeric"
            dir="ltr"
            value={form.leadDays}
            error={whole(form.leadDays, 0, 90) ? null : tr('من 0 إلى 90')}
            onChange={(e) => set({ leadDays: latin(e.target.value) })}
          />
          <SelectField
            label={tr('المسؤول عن التنفيذ')}
            value={form.assigneeId}
            onChange={(e) => set({ assigneeId: e.target.value })}
          >
            <PeopleOptions people={options.data.people} current={plan?.assignee} />
          </SelectField>
          <label className="t-check">
            <input
              type="checkbox"
              checked={form.fromCompletion}
              onChange={(e) => set({ fromCompletion: e.target.checked })}
            />
            {tr('يُحسب الموعد التالي من تاريخ التنفيذ الفعلي')}
          </label>
          {meterUnit ? (
            <Field
              label={tr('وأيضًا كل كذا {unit} (اختياري)', { unit: tr(METER_UNIT[meterUnit]) })}
              hint={tr('يُنشأ الأمر عند أقرب الموعدين: التاريخ أو العداد')}
              inputMode="decimal"
              dir="ltr"
              value={meterEvery}
              error={meterOk ? null : tr('رقم أكبر من صفر')}
              onChange={(e) => setMeterEvery(latin(e.target.value))}
            />
          ) : null}
          <PlanParts parts={parts} onChange={setParts} />
          <TextArea
            label={tr('تعليمات التنفيذ (اختياري)')}
            value={form.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
          />
        </div>
      )}
    </Dialog>
  );
}
