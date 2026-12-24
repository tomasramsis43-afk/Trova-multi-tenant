'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';
import { isEn, tr } from '../../../lib/i18n';

export default function RegisterPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const tooShort = password.length > 0 && password.length < 10;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password.length < 10) return;
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/register', {
        method: 'POST',
        body: { email, password, locale: isEn() ? 'en' : 'ar' },
      });
      setDone(true);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthCard
        title={tr('افتح بريدك الإلكتروني')}
        subtitle={
          <>
            {tr('أرسلنا رابط التأكيد إلى')} <b dir="ltr">{email}</b>
            {tr('. الرابط صالح لمدة 24 ساعة.')}
          </>
        }
      >
        <Alert tone="info">
          {tr(
            'لم تصلك الرسالة؟ تحقق من مجلد الرسائل غير المرغوب فيها، ثم جرّب الدخول لطلب رسالة جديدة.',
          )}
        </Alert>
        <Link className="t-btn t-btn-secondary t-btn-lg" href="/login">
          {tr('الذهاب إلى تسجيل الدخول')}
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={tr('إنشاء حساب')} subtitle={tr('جرّب Trova مجانًا لمدة 14 يومًا')}>
      {error ? <Alert tone="bad" title={error} /> : null}
      <form onSubmit={submit} noValidate>
        <Field
          label={tr('البريد الإلكتروني')}
          type="email"
          autoComplete="email"
          dir="ltr"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label={tr('كلمة المرور')}
          type="password"
          autoComplete="new-password"
          dir="ltr"
          required
          minLength={10}
          hint={tr('10 أحرف على الأقل. جملة طويلة يسهل تذكرها أفضل من كلمة معقدة.')}
          error={tooShort ? tr('كلمة المرور أقصر من 10 أحرف.') : null}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <SubmitButton busy={busy}>{tr('إنشاء الحساب')}</SubmitButton>
      </form>
      <div className="t-auth-foot">
        <span>
          {tr('لديك حساب؟')} <Link href="/login">{tr('تسجيل الدخول')}</Link>
        </span>
      </div>
    </AuthCard>
  );
}
