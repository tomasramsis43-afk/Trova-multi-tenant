'use client';

import { useState } from 'react';
import { api } from '../../lib/api';
import { formatAmount } from '../../lib/format';
import { tr } from '../../lib/i18n';
import { HOTEL_ERRORS } from '../../lib/messages/hotel';
import { latin } from '../inventory/common';
import { DialogButtons, useLoad } from '../purchases/common';
import { type Customer } from '../sales/data';
import { Alert, Dialog, Field, SelectField } from '../ui';
import { HOTEL, SOURCES, type BookingRequest, type FreeRoom, type Options } from './data';
import { isMoney, useSave } from './dialogs';
import { GuestPicker } from './guest-picker';

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function BookDialog({
  today,
  options,
  customers,
  roomId,
  request,
  onClose,
  onSaved,
}: {
  today: string;
  options: Options;
  customers: Customer[];
  roomId?: string;
  /** A booking asked on the website, to be confirmed as a booking. */
  request?: BookingRequest;
  onClose: () => void;
  onSaved: () => void;
}) {
  // A request asked for a day that has passed is booked from today.
  const [arrival, setArrival] = useState(
    request && request.arrival > today ? request.arrival : today,
  );
  const [departure, setDeparture] = useState(
    request && request.departure > today ? request.departure : addDays(today, 1),
  );
  const [room, setRoom] = useState(roomId ?? '');
  const [customerId, setCustomer] = useState('');
  const [rate, setRate] = useState('');
  const [taxCodeId, setTax] = useState(options.saleTaxId ?? options.taxCodes[0]?.id ?? '');
  const [adults, setAdults] = useState(String(request?.guests ?? 1));
  const [notes, setNotes] = useState(request?.note ?? '');
  const [source, setSource] = useState('');
  const [monthly, setMonthly] = useState(false);
  const [rent, setRent] = useState('');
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
  // Rooms of the type the visitor asked for come first.
  const rooms = [...(free.data ?? [])].sort(
    (a, b) => Number(b.type === request?.type) - Number(a.type === request?.type),
  );
  // Empty means the price list: each night at its own weekday or season price.
  const price = latin(rate);
  // A month's rent starts from the room type's price and may be agreed otherwise.
  const rentText = latin(rent || (chosen?.monthlyPrice ?? ''));
  const valid =
    valid_period &&
    chosen !== undefined &&
    customerId !== '' &&
    taxCodeId !== '' &&
    (monthly
      ? isMoney(rentText) && Number(rentText) > 0
      : rate === '' || (isMoney(price) && Number(price) > 0));

  return (
    <Dialog
      title={request ? tr('تأكيد طلب الحجز') : tr('حجز جديد')}
      onClose={onClose}
      footer={
        <DialogButtons
          onClose={onClose}
          label={tr('احجز')}
          disabled={busy || !valid}
          onSave={() =>
            void save(() =>
              api(
                request
                  ? `${HOTEL}/booking-requests/${request.id}/confirm`
                  : `${HOTEL}/reservations`,
                {
                  method: 'POST',
                  body: {
                    roomId: room,
                    customerId,
                    arrival,
                    departure,
                    ...(monthly
                      ? { monthlyRate: rentText }
                      : rate === ''
                        ? {}
                        : { nightlyRate: price }),
                    source: source || null,
                    taxCodeId,
                    adults: Math.min(20, Math.max(1, Number(latin(adults)) || 1)),
                    notes: notes.trim() || null,
                  },
                },
              ),
            )
          }
        />
      }
    >
      {request ? (
        <p>
          {request.name} · <bdi dir="ltr">{request.phone}</bdi> · {request.type}
        </p>
      ) : null}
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
        {rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.number} · {r.type} · {formatAmount(r.nightlyPrice)}
          </option>
        ))}
      </SelectField>
      <GuestPicker
        customers={customers}
        value={customerId}
        label={tr('النزيل')}
        onChange={setCustomer}
      />
      <SelectField
        label={tr('طريقة التسعير')}
        value={monthly ? 'month' : 'night'}
        onChange={(e) => setMonthly(e.target.value === 'month')}
      >
        <option value="night">{tr('بالليلة')}</option>
        <option value="month">{tr('إيجار شهري')}</option>
      </SelectField>
      {monthly ? (
        <Field
          label={tr('الإيجار الشهري شامل الضريبة')}
          hint={tr('تصدر فاتورة كل شهر من يوم الوصول.')}
          inputMode="decimal"
          value={rent || (chosen?.monthlyPrice ?? '')}
          onChange={(e) => setRent(e.target.value)}
        />
      ) : (
        <>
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
        </>
      )}
      {request ? null : (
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
      )}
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
