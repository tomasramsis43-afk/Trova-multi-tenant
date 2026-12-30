'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { HOTEL_ERRORS } from '../../lib/messages/hotel';
import { latin } from '../inventory/common';
import { QuickCustomer } from '../journey/quick-customer';
import { DialogButtons, useLoad } from '../purchases/common';
import { CUSTOMERS, type Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { HOTEL, SOURCES, type FreeRoom, type Options } from './data';
import { isMoney, useSave } from './dialogs';

const matches = (c: Customer, q: string) =>
  `${c.nameAr} ${c.nameEn} ${c.code} ${c.phone ?? ''}`
    .toLowerCase()
    .includes(q.trim().toLowerCase());

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function BookDialog({
  today,
  options,
  customers,
  roomId,
  onClose,
  onSaved,
}: {
  today: string;
  options: Options;
  customers: Customer[];
  roomId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [arrival, setArrival] = useState(today);
  const [departure, setDeparture] = useState(addDays(today, 1));
  const [room, setRoom] = useState(roomId ?? '');
  const [list, setList] = useState(customers);
  const [customerId, setCustomer] = useState('');
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  // The list holds the first page only; an older guest is found by name or mobile.
  const find = (q: string) => {
    setSearch(q);
    if (q.trim().length < 2) return;
    void api<Customer[]>(`${CUSTOMERS}?q=${encodeURIComponent(q.trim())}&limit=50`).then(
      (found) =>
        setList((old) => [...old, ...found.filter((c) => !old.some((o) => o.id === c.id))]),
      () => undefined,
    );
  };
  const [rate, setRate] = useState('');
  const [taxCodeId, setTax] = useState(options.saleTaxId ?? options.taxCodes[0]?.id ?? '');
  const [adults, setAdults] = useState('1');
  const [notes, setNotes] = useState('');
  const [source, setSource] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const valid_period = arrival >= today && departure > arrival;
  const free = useLoad(
    () =>
      valid_period
        ? api<FreeRoom[]>(`${HOTEL}/availability?arrival=${arrival}&departure=${departure}`)
        : Promise.resolve([] as FreeRoom[]),
    `${arrival}:${departure}`,
    HOTEL_ERRORS,
  );
  const chosen = free.data?.find((r) => r.id === room);
  // Empty means the price list: each night at its own weekday or season price.
  const price = latin(rate);
  const valid =
    valid_period &&
    chosen !== undefined &&
    customerId !== '' &&
    taxCodeId !== '' &&
    (rate === '' || (isMoney(price) && Number(price) > 0));

  return (
    <Dialog
      title={tr('حجز جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('احجز')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(`${HOTEL}/reservations`, {
                method: 'POST',
                body: {
                  roomId: room,
                  customerId,
                  arrival,
                  departure,
                  ...(rate === '' ? {} : { nightlyRate: price }),
                  source: source || null,
                  taxCodeId,
                  adults: Math.min(20, Math.max(1, Number(latin(adults)) || 1)),
                  notes: notes.trim() || null,
                },
              }),
            )
          }
        />
      }
    >
      {options.taxCodes.length === 0 ? (
        <Alert tone="bad" title={tr('لا توجد رموز ضريبة. أضفها من إعدادات المبيعات.')} />
      ) : null}
      {error || free.error ? <Alert tone="bad" title={error ?? free.error!} /> : null}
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
      <SelectField label={tr('الغرفة')} value={room} onChange={(e) => setRoom(e.target.value)}>
        <option value="">{tr('اختر غرفة متاحة')}</option>
        {(free.data ?? []).map((r) => (
          <option key={r.id} value={r.id}>
            {r.number} · {r.type} · {formatAmount(r.nightlyPrice)}
          </option>
        ))}
      </SelectField>
      {adding ? (
        <QuickCustomer
          onCancel={() => setAdding(false)}
          onCreated={(c) => {
            setList([...list, c]);
            setCustomer(c.id);
            setAdding(false);
          }}
        />
      ) : (
        <>
          <Field label={tr('بحث عن نزيل')} value={search} onChange={(e) => find(e.target.value)} />
          <SelectField
            label={tr('النزيل')}
            value={customerId}
            onChange={(e) => setCustomer(e.target.value)}
          >
            <option value="">{tr('اختر النزيل')}</option>
            {list
              .filter((c) => c.isActive && (c.id === customerId || matches(c, search)))
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameAr} {c.phone ?? ''}
                </option>
              ))}
          </SelectField>
          <button
            type="button"
            className="t-btn t-btn-ghost t-btn-sm"
            onClick={() => setAdding(true)}
          >
            {tr('نزيل جديد')}
          </button>
        </>
      )}
      <Field
        label={tr('سعر الليلة شامل الضريبة (اختياري)')}
        hint={tr('اتركه فارغًا للتسعير من قائمة الأسعار حسب اليوم والموسم.')}
        inputMode="decimal"
        value={rate}
        onChange={(e) => setRate(e.target.value)}
      />
      {chosen && rate === '' ? (
        <p>
          {tr('قيمة الإقامة دون الرسوم {amount}', { amount: formatAmount(chosen.total) })}
          {chosen.varies ? ` · ${tr('تختلف الأسعار بين الليالي')}` : ''}
        </p>
      ) : null}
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
      <SelectField label={tr('الضريبة')} value={taxCodeId} onChange={(e) => setTax(e.target.value)}>
        {options.taxCodes.map((t) => (
          <option key={t.id} value={t.id}>
            {t.nameAr}
          </option>
        ))}
      </SelectField>
      <Field
        label={tr('عدد الأشخاص')}
        inputMode="numeric"
        value={adults}
        onChange={(e) => setAdults(e.target.value)}
      />
      <Field
        label={tr('ملاحظات (اختياري)')}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
    </Dialog>
  );
}
