'use client';

import { useState, type FormEvent } from 'react';
import { api } from '../../lib/api';
import { visitorError } from '../../lib/storefront/errors';
import { PHONE, publicPath, westernDigits } from '../../lib/storefront/safe';
import { Field, Honeypot } from './field';

export function ContactForm({ slug }: { slug: string }) {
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
    const email = get('email');
    const body = get('body');
    const found: Record<string, string> = {};
    if (name.length < 2) found.name = 'اكتب اسمك.';
    if (!phone && !email) found.phone = 'اكتب رقم الجوال أو البريد لنرد عليك.';
    else if (phone && !PHONE.test(phone)) found.phone = 'رقم الجوال غير صحيح.';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) found.email = 'البريد غير صحيح.';
    if (body.length < 5) found.body = 'اكتب رسالتك.';
    setErrors(found);
    setError('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await api(`${publicPath(slug)}/messages`, {
        method: 'POST',
        body: {
          name,
          phone: phone || null,
          email: email || null,
          body,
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
        وصلت رسالتك. سنتواصل معك قريبًا.
      </p>
    );
  }
  return (
    <form className="st-form" onSubmit={send} noValidate>
      <Field label="الاسم" error={errors.name}>
        {(p) => <input {...p} name="name" autoComplete="name" maxLength={120} />}
      </Field>
      <div className="st-two">
        <Field label="رقم الجوال" error={errors.phone}>
          {(p) => <input {...p} name="phone" type="tel" autoComplete="tel" maxLength={20} />}
        </Field>
        <Field label="البريد الإلكتروني" error={errors.email}>
          {(p) => <input {...p} name="email" type="email" autoComplete="email" maxLength={200} />}
        </Field>
      </div>
      <Field label="الرسالة" error={errors.body}>
        {(p) => <textarea {...p} name="body" rows={4} maxLength={2000} />}
      </Field>
      <Honeypot />
      {error && (
        <p className="st-alert" role="alert">
          {error}
        </p>
      )}
      <button className="st-btn st-btn-fill st-btn-big" disabled={busy}>
        {busy ? 'جارٍ الإرسال' : 'إرسال الرسالة'}
      </button>
    </form>
  );
}
