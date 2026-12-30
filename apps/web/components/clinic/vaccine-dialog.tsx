'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { tr } from '../../lib/i18n';
import { CLINIC_ERRORS } from '../../lib/messages/clinic';
import { DialogButtons, errorText, grid, useLoad } from '../purchases/common';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { CLN } from './data';
import type { Vaccine } from './immunization-data';

const blank = { dueAge: '', dueUnit: 'month', interval: '' };

/** A vaccine of the facility's schedule: its doses and, if stocked, the item it comes from. */
export function VaccineDialog({
  vaccine,
  onClose,
  onSaved,
}: {
  vaccine?: Vaccine;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(vaccine?.name ?? '');
  const [active, setActive] = useState(vaccine?.isActive ?? true);
  const [item, setItem] = useState(
    vaccine?.itemId ? { id: vaccine.itemId, nameAr: vaccine.item! } : null,
  );
  const [q, setQ] = useState('');
  const found = useLoad(
    async () =>
      q.trim()
        ? await api<{ id: string; nameAr: string }[]>(
            `${CLN}/vaccine-items?q=${encodeURIComponent(q.trim())}`,
          )
        : [],
    q.trim(),
    CLINIC_ERRORS,
  );
  const [doses, setDoses] = useState(
    () =>
      vaccine?.doses.map((d) => ({
        dueAge: String(d.dueAge),
        dueUnit: d.dueUnit as string,
        interval: d.minIntervalDays === null ? '' : String(d.minIntervalDays),
      })) ?? [blank],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bad = doses.some(
    (d) => !/^\d{1,4}$/.test(d.dueAge) || (d.interval && !/^[1-9]\d{0,3}$/.test(d.interval)),
  );

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(`${CLN}/vaccines${vaccine ? `/${vaccine.id}` : ''}`, {
        method: vaccine ? 'PUT' : 'POST',
        body: {
          name: name.trim(),
          itemId: item?.id ?? null,
          isActive: active,
          doses: doses.map((d, i) => ({
            doseNo: i + 1,
            dueAge: Number(d.dueAge),
            dueUnit: d.dueUnit,
            minIntervalDays: d.interval ? Number(d.interval) : null,
          })),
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
      wide
      title={vaccine ? tr('تعديل لقاح') : tr('إضافة لقاح')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          onSave={() => void save()}
          disabled={busy || !name.trim() || bad}
        />
      }
    >
      {error ? <Alert tone="bad" title={error} /> : null}
      <Field
        label={tr('اسم اللقاح')}
        maxLength={100}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {item ? (
        <p className="t-row">
          <span>
            {tr('صنف المخزون')}: <b>{item.nameAr}</b>
          </span>
          <button type="button" className="t-btn t-btn-ghost" onClick={() => setItem(null)}>
            {tr('إزالة')}
          </button>
        </p>
      ) : (
        <>
          <Field
            label={tr('ربط بصنف مخزون (اختياري)')}
            hint={tr('تُخصم الجرعة المعطاة هنا من المخزون.')}
            maxLength={100}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {(found.data ?? []).map((i) => (
            <button
              key={i.id}
              type="button"
              className="t-btn t-btn-ghost"
              onClick={() => setItem(i)}
            >
              {i.nameAr}
            </button>
          ))}
        </>
      )}
      {doses.map((d, i) => {
        const set = (patch: object) =>
          setDoses((all) => all.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <fieldset key={i} style={{ ...grid, border: 0, padding: 0, margin: 0 }}>
            <legend>
              <b>{tr('الجرعة {n}', { n: i + 1 })}</b>
            </legend>
            <Field
              label={tr('العمر المستحق')}
              inputMode="numeric"
              value={d.dueAge}
              onChange={(e) => set({ dueAge: e.target.value })}
            />
            <SelectField
              label={tr('الوحدة')}
              value={d.dueUnit}
              onChange={(e) => set({ dueUnit: e.target.value })}
            >
              <option value="day">{tr('يوم')}</option>
              <option value="month">{tr('شهر')}</option>
            </SelectField>
            {i ? (
              <Field
                label={tr('أقل فاصل بالأيام')}
                inputMode="numeric"
                value={d.interval}
                onChange={(e) => set({ interval: e.target.value })}
              />
            ) : null}
          </fieldset>
        );
      })}
      <div className="t-row">
        {doses.length < 20 ? (
          <button
            type="button"
            className="t-btn t-btn-secondary"
            onClick={() => setDoses([...doses, blank])}
          >
            {tr('إضافة جرعة')}
          </button>
        ) : null}
        {doses.length > 1 ? (
          <button
            type="button"
            className="t-btn t-btn-ghost"
            onClick={() => setDoses(doses.slice(0, -1))}
          >
            {tr('حذف آخر جرعة')}
          </button>
        ) : null}
      </div>
      <label className="t-row">
        <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
        {tr('لقاح مستخدم')}
      </label>
    </Dialog>
  );
}
