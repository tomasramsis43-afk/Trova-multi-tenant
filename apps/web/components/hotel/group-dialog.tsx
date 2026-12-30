'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { HOTEL_ERRORS } from '../../lib/messages/hotel';
import { DialogButtons, useLoad } from '../purchases/common';
import { type Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { HOTEL, SOURCES, type FreeRoom, type Options } from './data';
import { useSave } from './dialogs';
import { GuestPicker } from './guest-picker';

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Several rooms for one company or group, priced from the list and billed together. */
export function GroupDialog({
  today,
  options,
  customers,
  onClose,
  onSaved,
}: {
  today: string;
  options: Options;
  customers: Customer[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [customerId, setCustomer] = useState('');
  const [arrival, setArrival] = useState(today);
  const [departure, setDeparture] = useState(addDays(today, 1));
  const [picked, setPicked] = useState<string[]>([]);
  const [taxCodeId, setTax] = useState(options.saleTaxId ?? options.taxCodes[0]?.id ?? '');
  const [source, setSource] = useState('شركة');
  const { busy, error, save } = useSave(onSaved);
  const period = arrival >= today && departure > arrival;
  const free = useLoad(
    () =>
      period
        ? api<FreeRoom[]>(`${HOTEL}/availability?arrival=${arrival}&departure=${departure}`)
        : Promise.resolve([] as FreeRoom[]),
    `${arrival}:${departure}`,
    HOTEL_ERRORS,
  );
  const rooms = free.data ?? [];
  // Rooms no longer free for the dates asked drop out of the choice.
  const chosen = rooms.filter((r) => picked.includes(r.id));
  const branches = new Set(chosen.map((r) => r.branchId));
  const total = chosen.reduce((sum, r) => sum + Number(r.total), 0);
  const valid =
    period &&
    name.trim() !== '' &&
    customerId !== '' &&
    taxCodeId !== '' &&
    chosen.length >= 2 &&
    branches.size === 1;

  return (
    <Dialog
      title={tr('حجز مجموعة')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('احجز')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/groups`, {
                method: 'POST',
                body: {
                  name: name.trim(),
                  customerId,
                  roomIds: chosen.map((r) => r.id),
                  arrival,
                  departure,
                  taxCodeId,
                  source: source || null,
                },
              }),
            )
          }
        />
      }
    >
      {error || free.error ? <Alert tone="bad" title={error ?? free.error!} /> : null}
      <Field
        label={tr('اسم المجموعة (مثلًا: وفد الشركة)')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <GuestPicker
        customers={customers}
        value={customerId}
        label={tr('من يدفع (شركة أو شخص)')}
        onChange={setCustomer}
      />
      <Field
        label={tr('تاريخ الوصول')}
        type="date"
        min={today}
        value={arrival}
        onChange={(e) => setArrival(e.target.value)}
      />
      <Field
        label={tr('تاريخ المغادرة')}
        type="date"
        min={addDays(arrival || today, 1)}
        value={departure}
        onChange={(e) => setDeparture(e.target.value)}
      />
      <fieldset>
        <legend>{tr('الغرف (غرفتان على الأقل من فرع واحد)')}</legend>
        {rooms.map((r) => (
          <label key={r.id} className="t-row">
            <input
              type="checkbox"
              checked={picked.includes(r.id)}
              onChange={(e) =>
                setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))
              }
            />
            {r.number} · {r.type} · {formatAmount(r.total)}
          </label>
        ))}
      </fieldset>
      {chosen.length ? (
        <p>
          {tr('{n} غرف', { n: chosen.length })} ·{' '}
          {tr('قيمة الإقامة دون الرسوم {amount}', { amount: formatAmount(total.toFixed(2)) })}
        </p>
      ) : null}
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      <SelectField
        label={tr('مصدر الحجز')}
        value={source}
        onChange={(e) => setSource(e.target.value)}
      >
        <option value="">{tr('غير محدد')}</option>
        {SOURCES.map((s) => (
          <option key={s} value={s}>
            {tr(s)}
          </option>
        ))}
      </SelectField>
    </Dialog>
  );
}
