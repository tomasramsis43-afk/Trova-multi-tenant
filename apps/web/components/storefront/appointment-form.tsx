'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { visitorError } from '../../lib/storefront/errors';
import { PHONE, publicPath, westernDigits } from '../../lib/storefront/safe';
import type { AppointmentChoices } from '../../lib/storefront/types';
import { Field, Honeypot } from './field';

const PARTS = [
  ['any', 'أي وقت'],
  ['morning', 'صباحًا'],
  ['afternoon', 'بعد الظهر'],
  ['evening', 'مساءً'],
] as const;

export function AppointmentForm({ slug, choices }: { slug: string; choices: AppointmentChoices }) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? '').trim();
    const name = get('name');
    const phone = westernDigits(get('phone'));
    const date = get('date');
    const note = get('note');
    // «d:» a doctor, «p:» a department.
    const [kind, id] = get('with').split(':');
    const found: Record<string, string> = {};
    if (name.length < 2) found.name = 'اكتب اسمك.';
    if (!PHONE.test(phone) || phone.replace(/\D/g, '').length < 8) {
      found.phone = 'اكتب رقم جوال صحيحًا.';
    }
    if (!date || date < choices.today || date > choices.last) {
      found.date = 'اختر يومًا من اليوم وحتى 60 يومًا.';
    }
    setErrors(found);
    setError('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await api(`${publicPath(slug)}/appointment-requests`, {
        method: 'POST',
        body: {
          name,
          phone,
          ...(kind === 'd' ? { doctorId: id } : kind === 'p' ? { departmentId: id } : {}),
          date,
          part: get('part'),
          note: note || null,
          ...(get('website') ? { website: get('website') } : {}),
        },
      });
      setSent(true);
    } catch (err) {
      setError(visitorError(err));
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <p className="st-done" role="status">
        وصل طلبك. هو ليس موعدًا مؤكدًا بعد، وسنتواصل معك لتأكيده.
      </p>
    );
  }
  return (
    <form className="st-form" onSubmit={send} noValidate>
      <div className="st-two">
        <Field label="الاسم" error={errors.name}>
          {(p) => <input {...p} name="name" autoComplete="name" maxLength={120} />}
        </Field>
        <Field label="رقم الجوال" error={errors.phone}>
          {(p) => <input {...p} name="phone" type="tel" autoComplete="tel" maxLength={20} />}
        </Field>
      </div>
      <Field label="الطبيب أو القسم" optional>
        {(p) => (
          <select {...p} name="with">
            <option value="">بدون تحديد</option>
            <optgroup label="الأقسام">
              {choices.departments.map((d) => (
                <option key={d.id} value={`p:${d.id}`}>
                  {d.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="الأطباء">
              {choices.doctors.map((d) => (
                <option key={d.id} value={`d:${d.id}`}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          </select>
        )}
      </Field>
      <div className="st-two">
        <Field label="اليوم المفضل" error={errors.date}>
          {(p) => <input {...p} name="date" type="date" min={choices.today} max={choices.last} />}
        </Field>
        <Field label="الوقت المفضل">
          {(p) => (
            <select {...p} name="part" defaultValue="any">
              {PARTS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field label="ملاحظة قصيرة" optional>
        {(p) => <textarea {...p} name="note" rows={3} maxLength={300} />}
      </Field>
      <Honeypot />
      <p>لكل رقم جوال 5 طلبات مفتوحة على الأكثر، وما زاد عنها لا يُسجَّل.</p>
      {error && (
        <p className="st-alert" role="alert">
          {error}
        </p>
      )}
      <button className="st-btn st-btn-fill st-btn-big" disabled={busy}>
        {busy ? 'جارٍ الإرسال' : 'إرسال الطلب'}
      </button>
    </form>
  );
}
