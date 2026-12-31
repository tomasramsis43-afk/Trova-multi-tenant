'use client';

import { useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../../lib/api';
import { currencyLabel, formatAmount } from '../../lib/format';
import { visitorError } from '../../lib/storefront/errors';
import { PHONE, publicPath, westernDigits } from '../../lib/storefront/safe';
import type { BookingChoices } from '../../lib/storefront/types';
import { Field, Honeypot } from './field';

/** The hotel's own words where the shared ones speak of another activity. */
const errorFor = (e: unknown) => {
  if (e instanceof ApiError && e.code === 'DATE_RANGE') {
    return 'اختر أيامًا خلال سنة من اليوم، ولا تزيد على 60 ليلة.';
  }
  if (e instanceof ApiError && e.code === 'REQUESTS_FULL') {
    return 'تعذر استقبال الطلب الآن. اتصل بالفندق.';
  }
  return visitorError(e);
};

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function BookingForm({ slug, initial }: { slug: string; initial: BookingChoices }) {
  const [choices, setChoices] = useState(initial);
  const [arrival, setArrival] = useState(initial.arrival);
  const [departure, setDeparture] = useState(initial.departure);
  const [typeId, setType] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** The dates asked for last: an older answer arriving late is dropped. */
  const asked = useRef('');
  // Prices and availability are those of the dates on screen.
  const current = choices.arrival === arrival && choices.departure === departure;

  async function period(from: string, to: string) {
    setArrival(from);
    setDeparture(to);
    setError('');
    if (!from || to <= from) return;
    asked.current = `${from}:${to}`;
    try {
      const next = await api<BookingChoices>(
        `${publicPath(slug)}/booking?arrival=${from}&departure=${to}`,
      );
      if (asked.current === `${from}:${to}`) setChoices(next);
    } catch (err) {
      if (asked.current === `${from}:${to}`) setError(errorFor(err));
    }
  }

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? '').trim();
    const name = get('name');
    const phone = westernDigits(get('phone'));
    const guests = Number(westernDigits(get('guests')));
    const note = get('note');
    const type = choices.types.find((t) => t.id === typeId);
    const found: Record<string, string> = {};
    if (name.length < 2) found.name = 'اكتب اسمك.';
    if (!PHONE.test(phone) || phone.replace(/\D/g, '').length < 8) {
      found.phone = 'اكتب رقم جوال صحيحًا.';
    }
    if (!current || arrival < choices.today || departure <= arrival) {
      found.departure = 'اختر يوم وصول ويوم مغادرة بعده.';
    }
    if (!type?.available) found.type = 'اختر نوع غرفة متاحًا.';
    if (!Number.isInteger(guests) || guests < 1) found.guests = 'اكتب عدد الأشخاص.';
    else if (type && guests > type.maxGuests) {
      found.guests = `هذا النوع يتسع لعدد ${type.maxGuests} على الأكثر.`;
    }
    setErrors(found);
    setError('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await api(`${publicPath(slug)}/booking-requests`, {
        method: 'POST',
        body: {
          name,
          phone,
          typeId,
          arrival,
          departure,
          guests,
          note: note || null,
          ...(get('website') ? { website: get('website') } : {}),
        },
      });
      setSent(true);
    } catch (err) {
      setError(errorFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <p className="st-done" role="status">
        وصل طلبك. هو ليس حجزًا مؤكدًا بعد، وسنتواصل معك لتأكيده.
      </p>
    );
  }
  return (
    <form className="st-form" onSubmit={send} noValidate>
      <div className="st-two">
        <Field label="يوم الوصول">
          {(p) => (
            <input
              {...p}
              type="date"
              min={choices.today}
              max={choices.last}
              value={arrival}
              onChange={(e) => {
                const from = e.target.value;
                void period(from, departure > from ? departure : from && addDays(from, 1));
              }}
            />
          )}
        </Field>
        <Field label="يوم المغادرة" error={errors.departure}>
          {(p) => (
            <input
              {...p}
              type="date"
              min={arrival ? addDays(arrival, 1) : choices.today}
              value={departure}
              onChange={(e) => void period(arrival, e.target.value)}
            />
          )}
        </Field>
      </div>
      <Field label="نوع الغرفة" error={errors.type}>
        {(p) => (
          <select {...p} value={typeId} onChange={(e) => setType(e.target.value)}>
            <option value="">اختر</option>
            {choices.types.map((t) => (
              <option key={t.id} value={t.id} disabled={!t.available}>
                {t.name} ·{' '}
                {t.available
                  ? `${formatAmount(t.total)} ${currencyLabel(choices.currency)}`
                  : 'غير متاح في هذه الأيام'}
              </option>
            ))}
          </select>
        )}
      </Field>
      <p>السعر المعروض لمدة الإقامة كلها، ويؤكده لك الفندق عند الاتصال.</p>
      <div className="st-two">
        <Field label="الاسم" error={errors.name}>
          {(p) => <input {...p} name="name" autoComplete="name" maxLength={120} />}
        </Field>
        <Field label="رقم الجوال" error={errors.phone}>
          {(p) => <input {...p} name="phone" type="tel" autoComplete="tel" maxLength={20} />}
        </Field>
      </div>
      <Field label="عدد الأشخاص" error={errors.guests}>
        {(p) => <input {...p} name="guests" inputMode="numeric" defaultValue="1" maxLength={2} />}
      </Field>
      <Field label="ملاحظة قصيرة" optional>
        {(p) => <textarea {...p} name="note" rows={3} maxLength={300} />}
      </Field>
      <Honeypot />
      {error && (
        <p className="st-alert" role="alert">
          {error}
        </p>
      )}
      <button className="st-btn st-btn-fill st-btn-big" disabled={busy || !current}>
        {busy ? 'جارٍ الإرسال' : 'إرسال الطلب'}
      </button>
    </form>
  );
}
