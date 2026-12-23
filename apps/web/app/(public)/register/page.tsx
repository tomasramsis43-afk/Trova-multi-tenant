'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { AuthCard } from '../../../components/auth-card';
import { Alert, Field, SubmitButton } from '../../../components/ui';
import { api } from '../../../lib/api';
import { messageFor } from '../../../lib/errors';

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
      await api('/v1/auth/register', { method: 'POST', body: { email, password } });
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
        title="افتح بريدك الإلكتروني"
        subtitle={
          <>
            أرسلنا رابط التأكيد إلى <b dir="ltr">{email}</b>. الرابط صالح لمدة 24 ساعة.
          </>
        }
      >
        <Alert tone="info">
          لم تصلك الرسالة؟ تحقق من مجلد الرسائل غير المرغوب فيها، ثم جرّب الدخول لطلب رسالة جديدة.
        </Alert>
        <Link className="t-btn t-btn-secondary t-btn-lg" href="/login">
          الذهاب إلى تسجيل الدخول
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="إنشاء حساب" subtitle="جرّب Trova مجانًا لمدة 14 يومًا">
      {error ? <Alert tone="bad" title={error} /> : null}
      <form onSubmit={submit} noValidate>
        <Field
          label="البريد الإلكتروني"
          type="email"
          autoComplete="email"
          dir="ltr"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label="كلمة المرور"
          type="password"
          autoComplete="new-password"
          dir="ltr"
          required
          minLength={10}
          hint="10 أحرف على الأقل. جملة طويلة يسهل تذكرها أفضل من كلمة معقدة."
          error={tooShort ? 'كلمة المرور أقصر من 10 أحرف.' : null}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <SubmitButton busy={busy}>إنشاء الحساب</SubmitButton>
      </form>
      <div className="t-auth-foot">
        <span>
          لديك حساب؟ <Link href="/login">تسجيل الدخول</Link>
        </span>
      </div>
    </AuthCard>
  );
}
